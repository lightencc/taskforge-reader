import {
  ComposerContextId,
  UnknownContextRecord,
  type ReaderNoteSelection,
  type ReaderNoteEntry,
} from "@t3tools/contracts";
import { sanitizeComposerContextLabel } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { randomUUID } from "~/lib/utils";
import { READER_NOTE_KIND } from "../readerDraftRecords";

export function noteSource(anchor: ReaderNoteSelection) {
  if (anchor.kind === "page") return anchor.nodeId;
  const [start, end] = anchor.range;
  return anchor.path + ":L" + start + (start === end ? "" : "-" + end);
}

export function noteQuote(anchor: ReaderNoteSelection) {
  return anchor.kind === "code" ? (anchor.diff ?? anchor.snippet) : anchor.quote;
}

export const isNotePayload = Schema.is(
  Schema.Struct({
    body: Schema.String,
    source: Schema.String,
    quote: Schema.String,
    nodeId: Schema.NullOr(Schema.String),
  }),
);

export function noteRecord(anchor: ReaderNoteSelection, note?: ReaderNoteEntry) {
  const source = noteSource(anchor);
  return UnknownContextRecord.make({
    kind: READER_NOTE_KIND,
    version: 1,
    contextId: ComposerContextId.make(randomUUID()),
    label: sanitizeComposerContextLabel(source, READER_NOTE_KIND),
    payload: {
      body: note?.body ?? "",
      source,
      nodeId: anchor.nodeId ?? null,
      quote: noteQuote(anchor),
      ...(anchor.kind === "code" ? { path: anchor.path, range: anchor.range } : {}),
      ...(note
        ? {
            status: note.status,
            resolvedPath: note.resolvedPath ?? null,
            resolvedRange: note.resolvedRange ?? null,
          }
        : {}),
    },
  });
}
