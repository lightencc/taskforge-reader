import { useReaderWorkspace } from "./useReaderWorkspace";
import { ReaderContentView, openReaderContent } from "./cards";
import { useGT } from "gt-react";
import { CodeRefPanel, resolveReaderCodeRef, type CodeRefPanelProps } from "./CodeRefPanel";
import { ProjectionDiff } from "./projection/ProjectionDiff";
import { readerPanelMeta } from "./readerPanelMeta";

export default function ReaderPanelRouter(props: CodeRefPanelProps) {
  if (props.surface.subkind === "projection-diff" && props.surface.projectionDiff) {
    return (
      <ProjectionDiff key={props.surface.id} {...props} input={props.surface.projectionDiff} />
    );
  }
  if (props.surface.subkind === "coderef") {
    return <CodeRefPanel {...props} loadCodeRef={props.loadCodeRef ?? resolveReaderCodeRef} />;
  }
  return <RelatedContent {...props} />;
}

function RelatedContent(props: CodeRefPanelProps) {
  const gt = useGT();
  const workspace = useReaderWorkspace(props.threadRef, props.draftTarget ?? props.threadRef);
  if (workspace && props.surface.content)
    return (
      <div className="h-full overflow-auto">
        <ReaderContentView
          workspace={workspace}
          content={props.surface.content}
          open={(content) => openReaderContent(workspace, content)}
        />
      </div>
    );
  const { title, Icon } = readerPanelMeta(props.surface);
  return (
    <section className="grid gap-2 p-4 text-sm">
      <div className="flex items-center gap-2">
        <Icon size={16} />
        <h2>{title}</h2>
      </div>
      <p className="text-muted-foreground">
        {props.surface.subkind === "page"
          ? gt`No related page to display.`
          : gt`No note to display.`}
      </p>
    </section>
  );
}
