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
  switch (content.kind) {
    case "wiki-page":
      return { typeLabel: gt`Wiki page`, title: content.nodeId };
    case "diagram": {
      const typeLabel =
        content.diagram === "architecture"
          ? gt`Architecture diagram`
          : content.diagram === "flow"
            ? gt`Sequence diagram`
            : gt`Hotspots`;
      return { typeLabel, title: content.nodeId ?? typeLabel };
    }
    case "pr-report":
      return {
        typeLabel: gt`Architecture review`,
        title: content.pr
          ? `#${content.pr} · ${content.head}`
          : `${content.base} … ${content.head}`,
      };
    case "job":
      return { typeLabel: gt`Generation progress`, title: content.jobId };
    case "review":
      return { typeLabel: gt`Wiki`, title: gt`Review queue` };
    case "notes":
      return { typeLabel: gt`Notes`, title: content.noteId ?? gt`All notes` };
    case "tour":
      return { typeLabel: gt`Guided tour`, title: content.tourId };
    case "path":
      return { typeLabel: gt`History`, title: gt`Reading path` };
  }
}

export function ReaderContentView({ workspace, content }: ReaderContentProps) {
  const { title } = useReaderLabel(content);
  return (
    <article className="space-y-2 p-5 wrap-anywhere">
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="font-mono text-xs text-muted-foreground">{workspace.workspaceRoot}</p>
    </article>
  );
}
