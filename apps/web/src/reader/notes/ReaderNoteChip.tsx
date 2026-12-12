import type { UnknownContextRecord } from "@t3tools/contracts";
import { NotebookPenIcon } from "lucide-react";
import { ContextChipPopover, ContextChipShell } from "~/components/contextChipParts";
import { isNotePayload } from "./noteContext";

export function ReaderNoteChip({
  record,
  copyMarkdown,
}: {
  record: UnknownContextRecord;
  copyMarkdown?: string | undefined;
}) {
  const { payload, label } = record;
  if (!isNotePayload(payload))
    return <ContextChipShell kind="file" label={label} icon={<NotebookPenIcon />} />;
  return (
    <ContextChipPopover
      kind="file"
      label={label}
      accessibleLabel={label}
      icon={<NotebookPenIcon />}
      copyMarkdown={copyMarkdown}
    >
      <div className="grid max-h-72 gap-2 overflow-auto text-xs wrap-anywhere">
        <strong>{payload.source}</strong>
        {payload.nodeId && payload.nodeId !== payload.source && <span>{payload.nodeId}</span>}
        <blockquote className="border-s-2 ps-2 whitespace-pre-wrap text-muted-foreground">
          {payload.quote}
        </blockquote>
        <p className="whitespace-pre-wrap">{payload.body}</p>
      </div>
    </ContextChipPopover>
  );
}
