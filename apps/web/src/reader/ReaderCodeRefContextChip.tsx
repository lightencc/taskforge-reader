import type { UnknownContextRecord } from "@t3tools/contracts";
import { FileCode2Icon } from "lucide-react";
import { ContextChipPopover, ContextChipShell } from "../components/contextChipParts";
import { formatReaderCodeRefLabel, parseReaderCodeRefPayload } from "./readerCodeRefContext";

export function ReaderCodeRefContextChip({
  record,
  copyMarkdown,
}: {
  record: UnknownContextRecord;
  copyMarkdown?: string | undefined;
}) {
  const payload = parseReaderCodeRefPayload(record.payload);
  if (!payload)
    return (
      <ContextChipShell
        kind="file"
        icon={<FileCode2Icon />}
        label={record.label}
        data-markdown-copy={copyMarkdown}
      />
    );
  const label = formatReaderCodeRefLabel(payload);
  const revision =
    (payload.rev.commit?.slice(0, 7) ?? "") + (payload.rev.dirtyHash ? "+dirty" : "");
  return (
    <ContextChipPopover
      kind="file"
      icon={<FileCode2Icon />}
      label={payload.symbol ? `${label} · ${payload.symbol}` : label}
      accessibleLabel={label}
      copyMarkdown={copyMarkdown}
    >
      <div className="grid min-w-0 gap-2 text-xs">
        <div className="break-all font-mono">
          {payload.path}:L{payload.startLine}
          {payload.endLine !== payload.startLine && `-${payload.endLine}`}
        </div>
        <div className="flex flex-wrap gap-2 break-all text-muted-foreground">
          {revision && <code>{revision}</code>}
          {payload.symbol && <code>{payload.symbol}</code>}
          {payload.nodeId && <code>{payload.nodeId}</code>}
        </div>
        <pre dir="ltr" className="max-h-64 overflow-auto rounded bg-muted p-2">
          <code>{payload.code}</code>
        </pre>
      </div>
    </ContextChipPopover>
  );
}
