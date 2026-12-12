import { ProjectionPreview } from "../ProjectionView";
import { useReaderModelSummary, type ModelRef } from "../model";
import { useNotes } from "../notes/notes";
import { noteSource, noteQuote } from "../notes/noteContext";
import { JobProgressPreview } from "../jobs";
import { useGT } from "gt-react";
import { use } from "react";
import { TimelineRowCtx } from "~/components/chat/timelineRowContext";
import { ContentCard } from "../ContentCard";
import { type ReaderContentProps, useReaderLabel } from "./ReaderContentView";
import { expandReaderCard } from "./readerCards";
import type { ReaderCardRow } from "./readerRows";

function ReaderCardPreview({ workspace, content, open }: ReaderContentProps) {
  const gt = useGT();
  const label = useReaderLabel(content);
  if (content.kind === "wiki-page" || content.kind === "diagram" || content.kind === "review")
    return <ModelCard workspace={workspace} open={open} content={content} />;
  if (content.kind === "notes")
    return <NoteCard workspace={workspace} open={open} content={content} />;
  return (
    <ContentCard
      {...label}
      content={content}
      open={open}
      summary={
        content.kind === "pr-report"
          ? gt`Compare ${{ base: content.base }} with ${{ head: content.head }}.`
          : content.kind === "job"
            ? workspace.workspaceRoot.split(/[\\/]/).at(-1) || workspace.workspaceRoot
            : content.kind === "path"
              ? gt`Reading path`
              : gt`Guided tour`
      }
      preview={
        content.kind === "job" ? (
          <JobProgressPreview workspace={workspace} jobId={content.jobId} open={open} />
        ) : content.kind === "pr-report" ? (
          <ProjectionPreview workspace={workspace} content={content} />
        ) : (
          workspace.workspaceRoot
        )
      }
    />
  );
}
function ModelCard({ workspace, content, open }: ReaderContentProps & { content: ModelRef }) {
  const label = useReaderLabel(content);
  const model = useReaderModelSummary(workspace, content);
  return (
    <ContentCard
      {...label}
      content={content}
      open={open}
      summary={label.typeLabel}
      preview={workspace.workspaceRoot}
      {...model}
    />
  );
}
function NoteCard({
  workspace,
  content,
  open,
}: ReaderContentProps & { content: Extract<ReaderContentProps["content"], { kind: "notes" }> }) {
  const gt = useGT();
  const { notes } = useNotes(workspace);
  const note = content.noteId ? notes.find((n) => n.id === content.noteId) : notes[0];
  return (
    <ContentCard
      typeLabel={gt`Notes`}
      title={content.noteId && note ? noteSource(note.anchor) : gt`All notes`}
      content={content}
      open={open}
      summary={note?.body ?? gt`Notes`}
      preview={note ? noteQuote(note.anchor) : workspace.workspaceRoot}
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
