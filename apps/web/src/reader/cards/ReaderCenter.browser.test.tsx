import "~/index.css";
import type { LegendListRef } from "@legendapp/list/react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import { createRef, type RefObject } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { MessagesTimeline } from "~/components/chat/MessagesTimeline";
import type { TimelineEntry } from "~/session-logic";
import { useRightPanelStore } from "~/rightPanelStore";
import { insertReaderCard, openReaderContent, ReaderCenter, useReaderChat } from "./index";

const threadRef = {
  environmentId: EnvironmentId.make("synthetic"),
  threadId: ThreadId.make("reading"),
};
const workspace = {
  threadRef,
  projectId: ProjectId.make("fixture"),
  workspaceRoot: "/fixture",
  draftTarget: threadRef,
};
const createdAt = "2026-01-01T00:00:00.000Z";

function message(i: number): TimelineEntry {
  const text = i === 35 ? "See [[flow.checkout]] twice [[flow.checkout]]." : `Message ${i}`;
  return {
    kind: "message",
    id: `entry-${i}`,
    createdAt,
    message: {
      id: MessageId.make(`message-${i}`),
      role: i % 2 ? "assistant" : "user",
      text,
      createdAt,
      updatedAt: createdAt,
      streaming: false,
      runId: null,
    },
  };
}

function Chat({
  entries,
  listRef,
  active = threadRef,
}: {
  entries: TimelineEntry[];
  listRef: RefObject<LegendListRef | null>;
  active?: typeof threadRef;
}) {
  const reader = useReaderChat(active, workspace.projectId, workspace.workspaceRoot, active);
  return (
    <div className="relative flex flex-col" style={{ height: 560, width: 720 }}>
      <ReaderCenter reader={reader} listRef={listRef} composerRef={{ current: null }} inset={64} />
      <div data-workspace-area="conversation" className="relative flex min-h-0 flex-1 flex-col">
        <MessagesTimeline
          reader={reader}
          listRef={listRef}
          timelineEntries={entries}
          isWorking={false}
          latestRun={null}
          turnDiffSummaries={[]}
          runs={[]}
          routeThreadKey={scopedThreadKey(active)}
          onOpenThread={() => {}}
          supportsConversationRollback={false}
          onRevertToTurnCount={() => {}}
          isRevertingCheckpoint={false}
          onImageExpand={() => {}}
          activeThreadEnvironmentId={active.environmentId}
          markdownCwd={undefined}
          resolvedTheme="light"
          timestampFormat="locale"
          workspaceRoot={workspace.workspaceRoot}
          anchorMessageId={null}
          onAnchorReady={() => {}}
          onAnchorSizeChanged={() => {}}
          contentInsetEndAdjustment={64}
          emptyPlaceholderInset={64}
          liveFollowEnabled
          onIsAtEndChange={() => {}}
        />
      </div>
      <input
        data-chat-composer-overlay="true"
        className="absolute bottom-0"
        defaultValue="Unsent"
      />
    </div>
  );
}

it("keeps a blank draft and isolates reading across thread switches and card delivery", async () => {
  const listRef = createRef<LegendListRef>();
  const active = { ...threadRef, threadId: ThreadId.make("draft") };
  const other = { ...active, environmentId: EnvironmentId.make("remote") };
  await using screen = await render(<Chat entries={[]} listRef={listRef} active={active} />);
  const draft = screen.getByRole("textbox").element() as HTMLInputElement;
  draft.focus();
  const content = { kind: "wiki-page", nodeId: "flow.synthetic" } as const;
  await act(() =>
    openReaderContent({ ...workspace, threadRef: active, draftTarget: active }, content),
  );
  const region = screen.getByRole("region", { name: "Reading view" });
  await expect.element(region).toBeVisible();
  expect(region.element().clientHeight).toBe(560);
  expect(getComputedStyle(draft).visibility).toBe("hidden");
  await screen.getByRole("button", { name: "Ask about this content" }).click();
  await expect.element(screen.getByRole("button", { name: "Minimize chat" })).toBeVisible();
  expect(getComputedStyle(draft).visibility).toBe("visible");
  expect(region.element().clientHeight).toBe(560);
  await userEvent.keyboard("{Escape}");
  await expect.element(region).toBeVisible();
  expect(getComputedStyle(draft).visibility).toBe("hidden");
  const card = { cardId: "remote", content: { kind: "review" } as const, createdAt };
  await act(() => insertReaderCard(other, card, true));
  await act(() => insertReaderCard(other, card, false));
  await expect.element(region.getByRole("heading", { name: content.nodeId })).toBeVisible();
  await screen.getByRole("button", { name: "Open in right panel" }).click();
  const right = useRightPanelStore.getState().byThreadKey[scopedThreadKey(active)];
  expect(right?.surfaces).toMatchObject([{ subkind: "page", tabMode: "preview", content }]);
  await screen.rerender(<Chat entries={[]} listRef={listRef} active={other} />);
  await expect.element(region.getByRole("heading", { name: "Review queue" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(region).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /Review queue/ })).toBeVisible();
  await screen.rerender(<Chat entries={[]} listRef={listRef} active={active} />);
  await expect.element(region.getByRole("heading", { name: content.nodeId })).toBeVisible();

  await screen.getByRole("button", { name: "Collapse reading view" }).click();
  expect(screen.getByRole("textbox").element()).toBe(draft);
  expect(draft.value).toBe("Unsent");
  await expect.element(region).not.toBeInTheDocument();
});

it("returns to the same card after a follow-up scroll recycles its timeline row", async () => {
  const listRef = createRef<LegendListRef>();
  const entries = Array.from({ length: 80 }, (_, i) => message(i));
  await using screen = await render(<Chat entries={entries} listRef={listRef} />);
  const list = listRef.current!;
  const node = list.getScrollableNode()!;
  await list.scrollToIndex({ index: 36, animated: false, viewPosition: 0.5 });
  const card = screen.getByRole("button", { name: /flow.checkout.*Expand to read/ });
  await expect.element(card).toBeVisible();
  const startingY = card.element().getBoundingClientRect().top;
  const start = node.scrollTop;
  await card.click();
  const reading = screen.getByRole("region", { name: "Reading view" });
  await expect.element(reading).toBeVisible();
  expect(reading.element().clientWidth).toBe(node.parentElement!.clientWidth);
  await screen.rerender(<Chat entries={[...entries, message(80)]} listRef={listRef} />);
  await list.scrollToEnd({ animated: false });
  await vi.waitFor(() => expect(node.scrollTop).toBeGreaterThan(start + 500));
  await userEvent.keyboard("{Escape}");
  await expect.element(reading).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(Math.abs(card.element().getBoundingClientRect().top - startingY)).toBeLessThanOrEqual(5),
  );
});
