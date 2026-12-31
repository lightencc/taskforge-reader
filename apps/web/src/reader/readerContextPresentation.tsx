import { createContext, use, type ReactElement } from "react";
import type { ComposerContextRecord, UnknownContextRecord } from "@t3tools/contracts";
import { ReaderNoteChip } from "./notes/ReaderNoteChip";
import { READER_CODEMAP_KIND, READER_NOTE_KIND } from "./readerDraftRecords";
import { FileCode2Icon, MapIcon, NotebookPenIcon } from "lucide-react";
import { ContextChipShell } from "../components/contextChipParts";
import { READER_CODE_REF_KIND } from "./readerCodeRefContext";
import { READER_PROJECTION_KIND } from "./readerDraftRecords";
import { ReaderCodeRefContextChip } from "./ReaderCodeRefContextChip";

export type ReaderExtension = ComposerContextRecord;

export function renderReaderContext(
  kind: string,
  record?: ComposerContextRecord,
  copyMarkdown?: string,
) {
  if (kind === READER_CODEMAP_KIND && record?.kind === kind)
    return (
      <ContextChipShell
        kind="file"
        icon={<MapIcon className="text-codemap-foreground" />}
        label={record.label}
      />
    );
  if (kind === READER_NOTE_KIND && record?.kind === kind && "payload" in record)
    return <ReaderNoteChip record={record} copyMarkdown={copyMarkdown} />;
  return (kind === READER_CODE_REF_KIND || kind === READER_PROJECTION_KIND) &&
    record?.kind === kind &&
    "payload" in record ? (
    <ReaderCodeRefContextChip record={record} copyMarkdown={copyMarkdown} />
  ) : null;
}

const ReaderDraftRecords = createContext<readonly UnknownContextRecord[] | undefined>(undefined);

export function withReaderRecords(form: ReactElement, records?: UnknownContextRecord[]) {
  return <ReaderDraftRecords value={records}>{form}</ReaderDraftRecords>;
}

interface Reference {
  kind: string;
  contextId: string;
  label: string;
}

function ReaderDraftChip({ reference, compact }: { reference: Reference; compact: boolean }) {
  const record = use(ReaderDraftRecords)?.find(
    (entry) => entry.contextId === reference.contextId && entry.kind === reference.kind,
  );
  if (!compact && record) return renderReaderContext(reference.kind, record);
  return (
    <ContextChipShell
      kind="file"
      icon={reference.kind === READER_NOTE_KIND ? <NotebookPenIcon /> : <FileCode2Icon />}
      label={record?.label ?? reference.label}
    />
  );
}

export function isReaderRef(reference: Reference) {
  return (
    reference.kind === READER_CODEMAP_KIND ||
    reference.kind === READER_CODE_REF_KIND ||
    reference.kind === READER_PROJECTION_KIND ||
    reference.kind === READER_NOTE_KIND
  );
}

export function readerDraftChip(reference: Reference, compactKey?: string | number) {
  return (
    <ReaderDraftChip key={compactKey} reference={reference} compact={compactKey !== undefined} />
  );
}
