import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { UnknownContextRecord } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { collectInlineContextIds } from "../lib/composerContextReferences";

export const persistedReaderRecords = Schema.optionalKey(Schema.Array(UnknownContextRecord));
const isUnknownRecord = Schema.is(UnknownContextRecord);

type ReaderRecord = UnknownContextRecord & { readonly payload: object };

function hasObjectPayload(record: UnknownContextRecord): record is ReaderRecord {
  return record.payload !== null && typeof record.payload === "object";
}

function isReaderRecord(value: unknown): value is ReaderRecord {
  return isUnknownRecord(value) && hasObjectPayload(value);
}

export function normalizeReaderRecords(records: unknown) {
  return Array.isArray(records) ? { readerRecords: records.filter(isReaderRecord) } : {};
}

export interface ReaderDraftFields {
  readerRecords?: UnknownContextRecord[];
}

export function referencedReaderRecords(prompt: string, records?: readonly UnknownContextRecord[]) {
  if (!records?.length) return {};
  const ids = new Set(collectInlineContextIds(prompt));
  return {
    readerRecords: records.filter(
      (record): record is ReaderRecord => ids.has(record.contextId) && hasObjectPayload(record),
    ),
  };
}

export const READER_PROJECTION_KIND = "reader-projection";
export const READER_CODEMAP_KIND = "reader-codemap";
export const READER_NOTE_KIND = "reader-note";
export const READER_CODE_REF_KIND = "reader-code-ref";

export function textForSendCommands(prompt: string) {
  return replaceComposerContextReferences(prompt, (ref) =>
    ref.kind === READER_CODEMAP_KIND ||
    ref.kind === READER_CODE_REF_KIND ||
    ref.kind === READER_PROJECTION_KIND ||
    ref.kind === READER_NOTE_KIND
      ? ref.source
      : "",
  ).trim();
}
