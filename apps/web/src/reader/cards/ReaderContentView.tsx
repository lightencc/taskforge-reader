import { SymbolWikiPanel } from "../SymbolWikiPanel";
import { AtlasView, useAtlasLabels } from "../atlas/AtlasView";
import { CodeIndex } from "../atlas/CodeIndex";
import { displayName } from "./readerText";
import { ReaderModelView } from "../model";
import { ReaderNoteView } from "../notes";
import { openNoteTab } from "../openNoteTab";
import { ReaderPathView, ReaderNodeActions } from "../paths";
import { JobProgressView } from "../jobs";
import { ProjectionView } from "../ProjectionView";
import type { ReaderContentRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import type { ReaderWorkspace } from "../readerContent";

export interface ReaderContentProps {
  workspace: ReaderWorkspace;
  content: ReaderContentRef;
  open: (content: ReaderContentRef) => void;
}

export function useReaderLabel(content: ReaderContentRef) {
  const gt = useGT();
  const labels = useAtlasLabels();
  switch (content.kind) {
    case "atlas":
      return { typeLabel: gt`System map`, title: labels[content.view] };
    case "wiki-page":
      return { typeLabel: gt`Wiki page`, title: displayName(content.nodeId, gt`Wiki page`) };
    case "diagram": {
      const typeLabel =
        content.diagram === "architecture"
          ? gt`Architecture diagram`
          : content.diagram === "flow"
            ? gt`Sequence diagram`
            : gt`Hotspots`;
      return { typeLabel, title: displayName(content.nodeId ?? "", typeLabel) };
    }
    case "pr-report":
      return {
        typeLabel: gt`Architecture review`,
        title: content.pr
          ? `#${content.pr} · ${content.head}`
          : `${content.base} … ${content.head}`,
      };
    case "job":
      return { typeLabel: gt`Generation progress`, title: gt`Wiki generation` };
    case "review":
      return { typeLabel: gt`Wiki`, title: gt`Review queue` };
    case "notes":
      return { typeLabel: gt`Notes`, title: content.noteId ? gt`Note` : gt`All notes` };
    case "tour":
      return { typeLabel: gt`Guided tour`, title: gt`Guided tour` };
    case "path":
      return { typeLabel: gt`History`, title: gt`Reading path` };
    case "codemaps":
      return {
        typeLabel: gt`Code map`,
        title: content.target?.name || content.location || content.question || gt`Code map`,
      };
  }
}

export function ReaderContentView({
  workspace,
  content,
  open,
  onAsk,
  onBackground,
}: ReaderContentProps & {
  onAsk?: ((text: string) => void) | undefined;
  onBackground?: () => void;
}) {
  switch (content.kind) {
    case "atlas":
      return <AtlasView workspace={workspace} content={content} open={open} onAsk={onAsk} />;
    case "wiki-page":
    case "review":
    case "diagram":
      return (
        <div
          className={
            content.kind === "wiki-page"
              ? "mx-auto max-w-4xl space-y-5 px-5 py-6"
              : "mx-auto max-w-6xl space-y-5 px-5 py-6"
          }
        >
          <ReaderModelView workspace={workspace} content={content} open={open} />
          {content.kind !== "review" &&
            content.nodeId &&
            typeof workspace.draftTarget !== "string" && (
              <ReaderNodeActions workspace={workspace} nodeId={content.nodeId} open={open} />
            )}
        </div>
      );
    case "job":
      return (
        <JobProgressView
          workspace={workspace}
          jobId={content.jobId}
          open={open}
          onBackground={onBackground}
        />
      );
    case "notes":
      return (
        <ReaderNoteView
          workspace={workspace}
          noteId={content.noteId}
          open={open}
          openNoteTab={(id, title) => openNoteTab(workspace.threadRef, id, title)}
        />
      );
    case "path":
    case "tour":
      return <ReaderPathView workspace={workspace} content={content} open={open} />;
    case "pr-report":
      return <ProjectionView workspace={workspace} content={content} open={open} />;
    case "codemaps":
      return content.target ? (
        <SymbolWikiPanel workspace={workspace} target={content.target} map />
      ) : (
        <CodeMapExplorer workspace={workspace} open={open} />
      );
  }
}

function CodeMapExplorer({
  workspace,
  open,
}: {
  workspace: ReaderWorkspace;
  open: (content: ReaderContentRef) => void;
}) {
  const gt = useGT();
  return (
    <div className="mx-auto max-w-4xl space-y-4 px-5 py-6">
      <header className="space-y-1.5">
        <h1 className="text-xl font-semibold">{gt`Code map`}</h1>
        <p className="text-sm text-muted-foreground">
          {gt`Search a symbol below to inspect its call graph and references, or double-click any symbol inside a source file.`}
        </p>
      </header>
      <CodeIndex workspace={workspace} search open={open} defaultOperation="definition" />
    </div>
  );
}
