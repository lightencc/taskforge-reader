import { useGT } from "gt-react";
import { CodeRefPanel, resolveReaderCodeRef, type CodeRefPanelProps } from "./CodeRefPanel";
import { ProjectionDiff } from "./projection/ProjectionDiff";
import { readerPanelMeta } from "./readerPanelMeta";

export default function ReaderPanelRouter(props: CodeRefPanelProps) {
  const gt = useGT();
  if (props.surface.subkind === "projection-diff" && props.surface.projectionDiff) {
    return (
      <ProjectionDiff key={props.surface.id} {...props} input={props.surface.projectionDiff} />
    );
  }
  if (props.surface.subkind === "coderef") {
    return <CodeRefPanel {...props} loadCodeRef={props.loadCodeRef ?? resolveReaderCodeRef} />;
  }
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
