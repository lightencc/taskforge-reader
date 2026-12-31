import { displayName, pageText } from "./readerText";
import { findNode, useModel } from "../model/model";
import { useEnvironmentQuery } from "~/state/query";
import { readingPath, readingTour } from "../paths/commands";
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
  if (content.kind === "atlas")
    return (
      <ContentCard
        {...label}
        content={content}
        open={open}
        summary={workspace.workspaceRoot.split(/[\\/]/).at(-1) ?? ""}
        preview={content.focus || gt`Explore layers, decisions, history and verification evidence.`}
      />
    );
  if (content.kind === "codemaps")
    return (
      <ContentCard
        {...label}
        content={content}
        open={open}
        summary={workspace.workspaceRoot.split(/[\\/]/).at(-1) ?? ""}
        preview={
          content.question ||
          content.location ||
          gt`Explore layers, decisions, history and verification evidence.`
        }
      />
    );
  if (content.kind === "wiki-page" || content.kind === "diagram" || content.kind === "review")
    return <ModelCard workspace={workspace} open={open} content={content} />;
  if (content.kind === "notes")
    return <NoteCard workspace={workspace} open={open} content={content} />;
  if (content.kind === "tour" || content.kind === "path")
    return <PathCard workspace={workspace} content={content} open={open} />;
  return (
    <ContentCard
      {...label}
      content={content}
      open={open}
      summary={
        content.kind === "pr-report"
          ? gt`Compare ${{ base: content.base }} with ${{ head: content.head }}.`
          : workspace.workspaceRoot.split(/[\\/]/).at(-1) || workspace.workspaceRoot
      }
      preview={
        content.kind === "job" ? (
          <JobProgressPreview workspace={workspace} jobId={content.jobId} open={open} />
        ) : (
          <ProjectionPreview workspace={workspace} content={content} />
        )
      }
    />
  );
}

function PathCard({
  workspace,
  content,
  open,
}: ReaderContentProps & {
  content: Extract<ReaderContentProps["content"], { kind: "tour" | "path" }>;
}) {
  const gt = useGT();
  const label = useReaderLabel(content);
  const { environmentId, threadId } = workspace.threadRef;
  const tour = useEnvironmentQuery(
    content.kind === "tour"
      ? readingTour({
          environmentId,
          input: { threadId, projectId: workspace.projectId, tourId: content.tourId },
        })
      : null,
  );
  const path = useEnvironmentQuery(
    content.kind === "path" ? readingPath({ environmentId, input: { threadId } }) : null,
  );
  const labels = { add: gt`Added to path`, ask: gt`Follow-up question`, note: gt`Notes` };
  const { data: model } = useModel(workspace);
  const steps =
    tour.data?.steps.slice(0, 3).map((step) => displayName(step.title, step.summary)) ??
    path.data?.slice(-3).map((entry) => {
      const page = model && findNode(model, entry.nodeId);
      return [displayName(page?.title ?? "", entry.anchors?.[0]?.path ?? ""), labels[entry.kind]]
        .filter(Boolean)
        .join(" · ");
    });
  return (
    <ContentCard
      {...label}
      title={displayName(tour.data?.title ?? "", label.title)}
      content={content}
      open={open}
      summary={
        tour.data
          ? displayName(tour.data.goal, "")
          : path.data?.length
            ? gt`Recorded actions · ${{ count: path.data.length }}`
            : ""
      }
      preview={
        steps?.length
          ? steps.join(" → ")
          : (tour.error ??
            path.error ??
            (path.data
              ? gt`Add a page, ask a follow-up question or write a note to start your path.`
              : gt`Loading…`))
      }
    />
  );
}
function ModelCard({ workspace, content, open }: ReaderContentProps & { content: ModelRef }) {
  const label = useReaderLabel(content);
  const gt = useGT();
  const model = useReaderModelSummary(workspace, content);
  const { data } = useModel(workspace);
  const inferred =
    content.kind === "diagram" && content.diagram === "architecture" && data?.inferred;
  const preview = model
    ? pageText(model.preview, model.title, model.summary)
        .replace(/\[\^\d+\]/g, "")
        .replace(/\[\[[^\]\n]+\]\]/g, "")
    : "";
  return (
    <ContentCard
      {...label}
      content={content}
      open={open}
      title={displayName(model?.title ?? "", label.title)}
      summary={inferred ? gt`Dependencies inferred from code` : (model?.summary ?? "")}
      status={model?.status}
      preview={displayName(preview, "")}
    />
  );
}
function NoteCard({
  workspace,
  content,
  open,
}: ReaderContentProps & { content: Extract<ReaderContentProps["content"], { kind: "notes" }> }) {
  const gt = useGT();
  const { notes, loading } = useNotes(workspace);
  const { data: model } = useModel(workspace);
  const note = content.noteId ? notes.find((n) => n.id === content.noteId) : notes[0];
  return (
    <ContentCard
      typeLabel={gt`Notes`}
      title={
        !content.noteId
          ? gt`All notes`
          : note?.anchor.kind === "code"
            ? noteSource(note.anchor)
            : note?.anchor.messageThread
              ? gt`Note on a reply`
              : (model && findNode(model, note?.anchor.nodeId)?.title) || gt`Note`
      }
      content={content}
      open={open}
      summary={
        note?.body ??
        (loading
          ? gt`Loading…`
          : content.noteId
            ? gt`Note unavailable.`
            : gt`Select text to add a note.`)
      }
      preview={note ? noteQuote(note.anchor) : ""}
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
