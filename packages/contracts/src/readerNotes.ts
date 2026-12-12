import * as Schema from "effect/Schema";

import { AuthFilesystemWriteScope } from "./auth.ts";
import { NonNegativeInt, PositiveInt, ProjectId, ThreadId } from "./baseSchemas.ts";

export const READER_NOTE_METHODS = {
  listNotes: "reader.listNotes",
  subscribeNotes: "reader.subscribeNotes",
  saveNote: "reader.saveNote",
  deleteNote: "reader.deleteNote",
  shareNote: "reader.shareNote",
} as const;

export const READER_NOTE_WRITE_SCOPES = {
  [READER_NOTE_METHODS.saveNote]: AuthFilesystemWriteScope,
  [READER_NOTE_METHODS.deleteNote]: AuthFilesystemWriteScope,
  [READER_NOTE_METHODS.shareNote]: AuthFilesystemWriteScope,
} as const;

const noteId = Schema.String.check(Schema.isUUID());
const text = Schema.NonEmptyString.check(Schema.isMaxLength(8000));
const label = Schema.NonEmptyString.check(Schema.isMaxLength(1024));
const context = Schema.String.check(Schema.isMaxLength(160));
const hash = Schema.String.check(Schema.isPattern(/^sha256:[0-9a-f]{64}$/));
const range = Schema.Tuple([PositiveInt, PositiveInt]);
const code = {
  kind: Schema.Literal("code"),
  path: label,
  range,
  snippet: text,
  nodeId: Schema.optionalKey(label),
  diff: Schema.optionalKey(text),
};
const page = {
  kind: Schema.Literal("page"),
  nodeId: label,
  messageThread: Schema.optionalKey(ThreadId),
  blockHint: NonNegativeInt,
  quote: text,
  prefix: context,
  suffix: context,
};

export const ReaderNoteSelection = Schema.Union([Schema.Struct(code), Schema.Struct(page)]);
export type ReaderNoteSelection = typeof ReaderNoteSelection.Type;

export const ReaderNote = Schema.Struct({
  id: noteId,
  schemaVersion: Schema.Literal(1),
  anchor: Schema.Union([
    Schema.Struct({
      ...code,
      snippetHash: hash,
      sym: Schema.optionalKey(label),
      contextBefore: Schema.optionalKey(Schema.String),
      contextAfter: Schema.optionalKey(Schema.String),
      rev: Schema.Struct({ commit: Schema.NullOr(Schema.String), dirtyHash: Schema.NullOr(hash) }),
    }),
    Schema.Struct({ ...page, quoteHash: hash }),
  ]),
  body: text,
  visibility: Schema.Literals(["personal", "shared"]),
  author: label,
  createdAt: label,
  updatedAt: label,
});
export type ReaderNote = typeof ReaderNote.Type;

export const ReaderNoteEntry = Schema.Struct({
  ...ReaderNote.fields,
  editable: Schema.Boolean,
  sharedWithAI: Schema.Boolean,
  status: Schema.NullOr(Schema.Literals(["exact", "moved", "changed", "lost"])),
  resolvedPath: Schema.optionalKey(Schema.String),
  resolvedRange: Schema.optionalKey(range),
});
export type ReaderNoteEntry = typeof ReaderNoteEntry.Type;

export const ReaderNotesScope = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
  workspaceRoot: Schema.NonEmptyString,
});
export type ReaderNotesScope = typeof ReaderNotesScope.Type;

export const ReaderSaveNoteInput = Schema.Struct({
  ...ReaderNotesScope.fields,
  id: Schema.optionalKey(noteId),
  selection: Schema.optionalKey(ReaderNoteSelection),
  body: text,
});
export type ReaderSaveNoteInput = typeof ReaderSaveNoteInput.Type;

export const ReaderDeleteNoteInput = Schema.Struct({ ...ReaderNotesScope.fields, id: noteId });
export type ReaderDeleteNoteInput = typeof ReaderDeleteNoteInput.Type;

export const ReaderShareNoteInput = Schema.Struct({
  ...ReaderDeleteNoteInput.fields,
  action: Schema.Literals(["share", "withdraw", "allowAI", "revokeAI"]),
});
export type ReaderShareNoteInput = typeof ReaderShareNoteInput.Type;
