import "~/index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { RightPanelTabs } from "~/components/RightPanelTabs";
import { RightPanelMaximizeControl } from "~/components/chat/PanelLayoutControls";
import type { RightPanelSurface } from "~/rightPanelStore";
import { act, render } from "../../test/render";
import { CodeRefPanel, type CodeRefResolution } from "./CodeRefPanel";
import type { ReaderSurface } from "./readerSurface";
import { registerCodeRefAskHandler } from "./codeRefAskHandler";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const surface: ReaderSurface = {
  kind: "reader",
  subkind: "coderef",
  id: "reader:example",
  path: "src/create.ts",
  startLine: 2,
  endLine: 4,
  rev: { commit: "abcdef123456", dirtyHash: "dirty" },
  sym: "create",
  nodeId: "create-node",
  snippet: "old source",
};
const contents = "const a = 0;\nconst b = 1;\nconst c = 2;\nconst d = 3;\nconst e = 4;";
function panel(result: CodeRefResolution) {
  return (
    <div className="flex h-96 flex-col">
      <CodeRefPanel surface={surface} threadRef={threadRef} loadCodeRef={async () => result} />
    </div>
  );
}

describe("CodeRefPanel", () => {
  it("highlights the full range and passes selected code to the registered composer action in one click", async () => {
    const ask = vi.fn();
    const unregister = registerCodeRefAskHandler(ask);
    try {
      await getSyntaxHighlighterPromise("typescript");
      await using screen = await render(panel({ contents, status: "exact" }));
      await expect.element(screen.getByText("Exact")).toBeVisible();
      await expect.element(screen.getByText("abcdef12+dirty")).toBeVisible();
      const code = () => screen.container.querySelector("diffs-container")?.shadowRoot;
      await vi.waitFor(() =>
        expect(
          Array.from(code()?.querySelectorAll("[data-line][data-reader-range]") ?? [], (row) =>
            row.getAttribute("data-line"),
          ),
        ).toEqual(["2", "3", "4"]),
      );
      const outside = code()!.querySelector<HTMLElement>('[data-line="5"]')!;
      expect(Number(getComputedStyle(outside).opacity)).toBeLessThan(1);
      await userEvent.click(code()!.querySelector('[data-column-number="2"]')!);
      await userEvent.click(code()!.querySelector('[data-column-number="4"]')!, {
        modifiers: ["Shift"],
      });
      await screen.getByRole("button", { name: "Ask AI" }).click();
      expect(ask).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "reader-code-ref",
          payload: {
            path: surface.path,
            startLine: 2,
            endLine: 4,
            rev: surface.rev,
            symbol: "create",
            nodeId: "create-node",
            code: contents.split("\n").slice(1, 4).join("\n"),
          },
        }),
        threadRef,
      );
    } finally {
      unregister();
    }
  });
  it("centers a distant anchor again when the reference is reopened", async () => {
    const loadCodeRef = async () => ({
      contents: Array.from({ length: 400 }, (_, i) => `export const v${i} = ${i};`).join("\n"),
    });
    const renderRequest = (revealRequestId: number) => (
      <div className="flex h-96 flex-col">
        <CodeRefPanel
          surface={{ ...surface, startLine: 320, endLine: 322, revealRequestId }}
          threadRef={threadRef}
          loadCodeRef={loadCodeRef}
        />
      </div>
    );
    await using screen = await render(renderRequest(1));
    const scroller = () =>
      screen.container.querySelector<HTMLElement>(".file-preview-virtualizer")!;
    const anchor = () =>
      screen.container
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelector('[data-line="320"]');
    const expectCentered = () => {
      const row = anchor()?.getBoundingClientRect();
      expect(row).toBeDefined();
      const viewport = scroller().getBoundingClientRect();
      expect(
        Math.abs(row!.top + row!.height / 2 - viewport.top - viewport.height / 2),
      ).toBeLessThan(30);
    };
    await vi.waitFor(expectCentered, { timeout: 5000 });
    scroller().scrollTo({ top: 0, behavior: "instant" });
    await screen.rerender(renderRequest(2));
    await vi.waitFor(expectCentered, { timeout: 5000 });
  });
  it("reports a remote read failure and retains the saved snippet", async () => {
    let rejectRead!: (reason: Error) => void;
    const loadCodeRef = () =>
      new Promise<CodeRefResolution>((_, reject) => {
        rejectRead = reject;
      });
    await using screen = await render(
      <CodeRefPanel surface={surface} threadRef={threadRef} loadCodeRef={loadCodeRef} />,
    );
    await expect.element(screen.getByRole("status")).toHaveTextContent("Loading code reference…");
    rejectRead(new Error("Remote workspace disconnected"));
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Remote workspace disconnected");
    await expect.element(screen.getByText("old source")).toBeVisible();
  });
  it("explains relocation and compares saved and current lines", async () => {
    await using screen = await render(
      panel({ contents, status: "moved", relocationReason: "Same symbol" }),
    );
    await expect.element(screen.getByText("Moved")).toBeVisible();
    await expect.element(screen.getByText("Same symbol")).toBeVisible();
    await screen.rerender(panel({ contents, status: "changed" }));
    await screen.getByRole("button", { name: "Compare snippets" }).click();
    await expect.element(screen.getByText("Needs review")).toBeVisible();
    await expect.element(screen.getByText("old source")).toBeVisible();
    await expect.element(screen.getByText("Current lines")).toBeVisible();
  });
  it("shows the saved snippet for lost and out-of-bounds anchors", async () => {
    await using screen = await render(panel({ status: "lost", commitUnreachable: true }));
    await expect.element(screen.getByText("Original commit unreachable")).toBeVisible();
    await screen.rerender(panel({ contents: "short", status: "exact" }));
    await expect.element(screen.getByText("Original commit unreachable")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Stale / Lost")).toBeVisible();
    await expect.element(screen.getByText("old source")).toBeVisible();
  });
});

it("keeps Reader pin, close, drag and maximize controls available in the same tab strip", async () => {
  const reader: RightPanelSurface = {
    kind: "reader",
    subkind: "coderef",
    id: "reader:selection",
    tabMode: "preview",
    path: "src/create.ts",
    startLine: 2,
    endLine: 4,
  };
  const diff: RightPanelSurface = { kind: "diff", id: "diff" };
  const noop = () => {};
  const keep = vi.fn(),
    close = vi.fn(),
    move = vi.fn(),
    maximize = vi.fn();
  await using screen = await render(
    <RightPanelTabs
      mode="inline"
      keybindings={[]}
      getShortcutContext={() => ({
        terminalFocus: false,
        terminalOpen: false,
        previewFocus: false,
        previewOpen: false,
        isWeb: true,
        isDesktop: false,
      })}
      activeSurfaceId={reader.id}
      environmentId={threadRef.environmentId}
      pendingSurfaceIds={new Set()}
      previewSessions={{}}
      desktopByTabId={{}}
      terminalLabelsById={new Map()}
      onActivate={noop}
      onCloseSelectedSurfaces={noop}
      onCloseOtherSurfaces={noop}
      onCloseSurfacesToRight={noop}
      onCloseAllSurfaces={noop}
      onCopyFilePath={noop}
      onAddBrowser={noop}
      onAddBrowserInProfile={noop}
      onAddTerminal={noop}
      onAddDiff={noop}
      onAddFiles={noop}
      onAddPullRequest={noop}
      onAddPullRequests={noop}
      onAddDevice={noop}
      browserAvailable={false}
      terminalAvailable={false}
      diffAvailable
      filesAvailable
      pullRequestAvailable={false}
      pullRequestsAvailable={false}
      deviceAvailable={false}
      surfaces={[reader, diff]}
      onKeepSurface={keep}
      onMoveSurfaces={move}
      onCloseSurface={close}
      layoutControls={
        <RightPanelMaximizeControl maximized={false} shortcutLabel={null} onToggle={maximize} />
      }
    >
      {null}
    </RightPanelTabs>,
  );
  const tab = screen.getByRole("button", { name: "create.ts:2-4", exact: true });
  await tab.dblClick();
  expect(keep).toHaveBeenCalledWith(reader.id);
  await screen.getByRole("button", { name: "Maximize panel" }).click();
  expect(maximize).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Close create.ts:2-4" }).click();
  expect(close).toHaveBeenCalledWith(reader);
  const from = tab.element().getBoundingClientRect();
  const to = screen
    .getByRole("button", { name: "Diff", exact: true })
    .element()
    .getBoundingClientRect();
  const pointer = (type: string, x: number) =>
    new PointerEvent(type, {
      bubbles: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      pointerType: "mouse",
      isPrimary: true,
      pointerId: 1,
      clientX: x,
      clientY: from.y + from.height / 2,
    });
  await act(() => {
    tab.element().dispatchEvent(pointer("pointerdown", from.x));
  });
  await act(() => {
    document.dispatchEvent(pointer("pointermove", from.x + 8));
  });
  await act(() => {
    document.dispatchEvent(pointer("pointermove", to.x + to.width / 2));
  });
  await act(() => {
    document.dispatchEvent(pointer("pointerup", to.x + to.width / 2));
  });
  expect(move).toHaveBeenCalledWith([reader.id], diff.id);
});
