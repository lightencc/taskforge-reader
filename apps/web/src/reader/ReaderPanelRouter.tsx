import { useReaderWorkspace } from "./useReaderWorkspace";
import { ReaderContentView, openReaderContent } from "./cards";
import { useGT } from "gt-react";
import { CodeRefPanel, resolveReaderCodeRef, type CodeRefPanelProps } from "./CodeRefPanel";
import { ProjectionDiff } from "./projection/ProjectionDiff";
import { SymbolWikiPanel } from "./SymbolWikiPanel";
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
  const workspace = useReaderWorkspace(
    typeof props.draftTarget === "string" ? null : props.threadRef,
    props.draftTarget ?? props.threadRef,
  );
  if (workspace && props.surface.subkind === "symbol-wiki" && props.surface.symbolTarget)
    return (
      <SymbolWikiPanel
        key={props.surface.revealRequestId}
        workspace={workspace}
        target={props.surface.symbolTarget}
      />
    );
  if (workspace && props.surface.content)
    return (
      <div className="h-full min-w-0 overflow-auto">
        <ReaderContentView
          workspace={workspace}
          content={props.surface.content}
          open={(content) => openReaderContent(workspace, content)}
        />
      </div>
    );
  const { title, Icon } = readerPanelMeta(props.surface);
  return (
    <section className="grid min-w-0 gap-2 p-4 text-sm wrap-anywhere">
      <div className="flex items-center gap-2">
        <Icon size={16} className="shrink-0 text-muted-foreground" />
        <h2 className="font-medium">{title}</h2>
      </div>
      <p className="text-muted-foreground">
        {!workspace
          ? gt`Open the project to view this tab.`
          : props.surface.subkind === "page"
            ? gt`Open a Wiki page in the right panel to compare it with what you’re reading.`
            : props.surface.subkind === "projection-diff"
              ? gt`Choose a file in the review to see its changes.`
              : gt`Select a passage and choose “Note in right panel” to keep it here.`}
      </p>
    </section>
  );
}
