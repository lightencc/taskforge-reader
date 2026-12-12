import "~/index.css";
import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type ReaderAnchorStatus,
  type ReaderCodeRef,
  type ReaderResolveCodeRefResult,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import ChatMarkdown from "../components/ChatMarkdown";
import { useComposerDraftStore } from "../composerDraftStore";
import { getSyntaxHighlighterPromise } from "../lib/syntaxHighlighting";
import { useRightPanelStore } from "../rightPanelStore";
import { CodeRefChip } from "./CodeRefChip";
import { CodeRefPanel, resolveReaderCodeRef } from "./CodeRefPanel";
import {
  setReaderCodeRefTransportForTests,
  useReaderCodeRefStore,
  type ReaderCodeRefTransport,
} from "./readerCodeRefStore";
import { READER_CODE_REF_KIND } from "./readerDraftRecords";
import type { ReaderSurface } from "./readerSurface";

const threadRef = {
  environmentId: EnvironmentId.make("env-coderef-chip"),
  threadId: ThreadId.make("thread-coderef-chip"),
};
const messageId = MessageId.make("msg-coderef-1");

function makeCodeRef(overrides: Partial<ReaderCodeRef> = {}): ReaderCodeRef {
  return {
    threadId: threadRef.threadId,
    messageId,
    linkIndex: 0,
    path: "src/create.ts",
    startLine: 42,
    endLine: 60,
    rev: { commit: "abcdef1234567890", dirtyHash: "dirty99" },
    snippetHash: "hash-abc",
    snippet: "export function createTask() {\n  return 42;\n}",
    sym: "createTask",
    nodeId: "create-node",
    status: "exact",
    resolvedPath: "src/create.ts",
    resolvedRange: [42, 60],
    reason: "exact-match",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function installTestTransport(overrides: Partial<ReaderCodeRefTransport> = {}) {
  const transport: ReaderCodeRefTransport = {
    getCodeRefs: vi.fn(async () => ({ threadId: threadRef.threadId, codeRefs: [] })),
    resolveCodeRef: vi.fn(async () => ({
      codeRef: makeCodeRef(),
      fileContent: "const a = 0;\nconst b = 1;\nconst c = 2;\nconst d = 3;\nconst e = 4;",
      totalLines: 5,
      oldSnippet: null,
      language: "typescript",
    })),
    subscribeCodeRefs: vi.fn(() => () => {}),
    ...overrides,
  };
  setReaderCodeRefTransportForTests(transport);
  return {
    transport,
    [Symbol.dispose]() {
      setReaderCodeRefTransportForTests();
      useReaderCodeRefStore.getState().reset();
      useRightPanelStore.getState().removeThread(threadRef);
      useComposerDraftStore.getState().clearComposerContent(threadRef);
    },
  };
}

describe("CodeRefChip", () => {
  it.each<[ReaderAnchorStatus, string, string]>([
    ["exact", "Exact", "Matches the referenced lines exactly."],
    ["moved", "Moved", "Lines moved in the current workspace."],
    ["changed", "Needs review", "Referenced lines changed since capture."],
    ["lost", "Stale / Lost", "Referenced lines could not be found."],
  ])(
    "renders %s status badge and hover preview with snippet lines and short commit SHA",
    async (status, badgeLabel, description) => {
      using _env = installTestTransport();
      const codeRef = makeCodeRef({
        status,
        reason: status === "moved" ? "shifted-lines" : "status-check",
      });
      await using screen = await render(
        <div className="p-8">
          <CodeRefChip
            threadRef={threadRef}
            codeRef={codeRef}
            path="src/create.ts"
            panelPath="src/create.ts"
            href="src/create.ts:42-60"
            startLine={42}
            endLine={60}
            copyMarkdown="[create.ts:42-60](src/create.ts:42-60)"
            spoken
          />
        </div>,
      );

      await expect.element(screen.getByText("create.ts:L42–60")).toBeVisible();
      await expect.element(screen.getByText(badgeLabel)).toBeVisible();

      const chip = screen.getByRole("link");
      await userEvent.hover(chip);

      await expect
        .element(page.getByText("export function createTask()", { exact: false }))
        .toBeVisible();
      await expect.element(page.getByText("abcdef1+dirty")).toBeVisible();
      await expect.element(page.getByText("createTask", { exact: true })).toBeVisible();
      await expect.element(page.getByText(description, { exact: false })).toBeVisible();
    },
  );

  it("falls back cleanly to upstream MarkdownFileLink when no CodeRef exists for a plain file link", async () => {
    using _env = installTestTransport();
    await using screen = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        threadRef={threadRef}
        messageId={messageId}
        text="Inspect [plain.ts](src/plain.ts) for details."
      />,
    );

    await expect.element(screen.getByText("plain.ts")).toBeVisible();
    expect(screen.container.querySelector("[data-reader-coderef]")).toBeNull();
    expect(screen.container.querySelector(".chat-markdown-file-link")).not.toBeNull();

    await screen.getByRole("link").click();
    await vi.waitFor(() => {
      const panel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
      expect(panel?.isOpen).toBe(true);
      expect(panel?.surfaces[0]?.kind).toBe("file");
    });
  });

  it("opens right panel coderef surface with full startLine..endLine on click and kept mode on Ctrl-click", async () => {
    using _env = installTestTransport();
    const storedRef = makeCodeRef({
      linkIndex: 0,
      path: "src/create.ts",
      startLine: 42,
      endLine: 60,
      status: "exact",
    });
    useReaderCodeRefStore.getState().applySnapshot(threadRef, {
      threadId: threadRef.threadId,
      sequence: 1,
      codeRefs: [storedRef],
    });

    await using screen = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        threadRef={threadRef}
        messageId={messageId}
        text="See [create.ts:42-60](src/create.ts:42-60) and `src/ranged.ts:10-25`."
      />,
    );

    const storedChip = screen.getByText("create.ts:L42–60");
    await expect.element(storedChip).toBeVisible();
    await storedChip.click();

    const afterFirstClick = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    expect(afterFirstClick?.isOpen).toBe(true);
    const activeFirst = afterFirstClick?.surfaces.find(
      (surface) => surface.id === afterFirstClick.activeSurfaceId,
    );
    expect(activeFirst).toMatchObject({
      kind: "reader",
      subkind: "coderef",
      path: "src/create.ts",
      startLine: 42,
      endLine: 60,
      tabMode: "preview",
      status: "exact",
    });

    const rangedChip = screen.getByText("ranged.ts:L10–25");
    await expect.element(rangedChip).toBeVisible();
    await rangedChip.click();

    const afterSecondClick = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    const activeSecond = afterSecondClick?.surfaces.find(
      (surface) => surface.id === afterSecondClick.activeSurfaceId,
    );
    expect(activeSecond).toMatchObject({
      kind: "reader",
      subkind: "coderef",
      path: "src/ranged.ts",
      startLine: 10,
      endLine: 25,
      tabMode: "preview",
    });

    await userEvent.click(storedChip, { modifiers: ["Meta"] });
    const afterMetaClick = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    const activeThird = afterMetaClick?.surfaces.find(
      (surface) => surface.id === afterMetaClick.activeSurfaceId,
    );
    expect(activeThird).toMatchObject({
      kind: "reader",
      subkind: "coderef",
      path: "src/create.ts",
      startLine: 42,
      endLine: 60,
      tabMode: "kept",
    });

    // Also verify Ctrl-click (Linux/Windows shortcut) opens in kept mode.
    await act(() => {
      rangedChip
        .element()
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    });
    const afterCtrlClick = useRightPanelStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    const activeFourth = afterCtrlClick?.surfaces.find(
      (surface) => surface.id === afterCtrlClick.activeSurfaceId,
    );
    expect(activeFourth).toMatchObject({
      kind: "reader",
      subkind: "coderef",
      path: "src/ranged.ts",
      startLine: 10,
      endLine: 25,
      tabMode: "kept",
    });
  });

  it("wires CodeRefPanel end-to-end: resolves via RPC, attaches reader-code-ref to composerDraftStore and focuses composer on Ask AI", async () => {
    const fileContent = "const a = 0;\nconst b = 1;\nconst c = 2;\nconst d = 3;\nconst e = 4;";
    const rpcResult: ReaderResolveCodeRefResult = {
      codeRef: makeCodeRef({
        path: "src/create.ts",
        startLine: 2,
        endLine: 4,
        resolvedPath: "src/create.ts",
        resolvedRange: [2, 4],
        status: "exact",
        sym: "create",
        snippet: "const b = 1;\nconst c = 2;\nconst d = 3;",
      }),
      fileContent,
      totalLines: 5,
      oldSnippet: null,
      language: "typescript",
    };
    using env = installTestTransport({
      resolveCodeRef: vi.fn(async () => rpcResult),
    });
    const { transport } = env;

    const surface: ReaderSurface = {
      kind: "reader",
      subkind: "coderef",
      id: "reader:e2e-ask",
      path: "src/create.ts",
      startLine: 2,
      endLine: 4,
      rev: { commit: "abcdef1234567890", dirtyHash: "dirty99" },
      contextBefore: "const a = 0;",
      contextAfter: "const e = 4;",
      sym: "create",
      nodeId: "create-node",
    };

    await getSyntaxHighlighterPromise("typescript");
    await using screen = await render(
      <div className="flex h-96 flex-col">
        <CodeRefPanel
          surface={surface}
          threadRef={threadRef}
          workspaceRoot="/tmp/project"
          loadCodeRef={resolveReaderCodeRef}
        />
        <div data-workspace-area="composer">
          <div
            contentEditable
            suppressContentEditableWarning
            className="min-h-6"
            data-testid="composer-editor"
          />
        </div>
      </div>,
    );

    expect(transport.resolveCodeRef).toHaveBeenCalledWith(
      threadRef.environmentId,
      expect.objectContaining({
        threadId: threadRef.threadId,
        cwd: "/tmp/project",
        path: "src/create.ts",
        startLine: 2,
        endLine: 4,
        contextBefore: "const a = 0;",
        contextAfter: "const e = 4;",
      }),
    );

    const code = () => screen.container.querySelector("diffs-container")?.shadowRoot;
    await vi.waitFor(() =>
      expect(
        Array.from(code()?.querySelectorAll("[data-line][data-reader-range]") ?? [], (row) =>
          row.getAttribute("data-line"),
        ),
      ).toEqual(["2", "3", "4"]),
    );

    await userEvent.click(code()!.querySelector('[data-column-number="2"]')!);
    await userEvent.click(code()!.querySelector('[data-column-number="4"]')!, {
      modifiers: ["Shift"],
    });
    await screen.getByRole("button", { name: "Ask AI" }).click();

    const draft = useComposerDraftStore.getState().getComposerDraft(threadRef);
    expect(draft?.readerRecords).toHaveLength(1);
    const attached = draft?.readerRecords?.[0];
    expect(attached).toMatchObject({
      kind: READER_CODE_REF_KIND,
      label: "create.ts:L2-4",
      payload: {
        path: "src/create.ts",
        startLine: 2,
        endLine: 4,
        rev: surface.rev,
        symbol: "create",
        nodeId: "create-node",
        code: "const b = 1;\nconst c = 2;\nconst d = 3;",
      },
    });
    expect(draft?.prompt).toContain(attached!.contextId);
    const editor = screen.container.querySelector<HTMLElement>('[data-testid="composer-editor"]');
    expect(document.activeElement).toBe(editor);
  });
});
