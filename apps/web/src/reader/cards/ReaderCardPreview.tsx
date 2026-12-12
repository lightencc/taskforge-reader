import { useGT } from "gt-react";
import { use } from "react";
import { TimelineRowCtx } from "~/components/chat/timelineRowContext";
import { ContentCard } from "../ContentCard";
import { type ReaderContentProps, useReaderLabel } from "./ReaderContentView";
import { expandReaderCard } from "./readerCards";
import type { ReaderCardRow } from "./readerRows";

export function ReaderCardPreview({ workspace, content, open }: ReaderContentProps) {
  const gt = useGT();
  const label = useReaderLabel(content);
  const summary =
    content.kind === "pr-report"
      ? gt`Compare ${{ base: content.base }} with ${{ head: content.head }}.`
      : gt`Read this item and ask questions in this conversation.`;
  return (
    <ContentCard
      {...label}
      content={content}
      open={open}
      summary={summary}
      preview={workspace.workspaceRoot}
    />
  );
}

export function ReaderTimelineCard({ row }: { row: ReaderCardRow }) {
  const { listRef } = use(TimelineRowCtx);
  const { workspace, card } = row;
  const expand = () => {
    const list = listRef.current;
    const viewport = list?.getScrollableNode();
    const state = list?.getState();
    const index = state?.indexByKey(row.id);
    if (!viewport || !state || index === undefined) return;
    const element = state.elementAtIndex(index);
    const offset = element
      ? viewport.getBoundingClientRect().top - element.getBoundingClientRect().top
      : undefined;
    expandReaderCard(workspace.threadRef, card, offset);
  };
  return <ReaderCardPreview workspace={workspace} content={card.content} open={expand} />;
}
