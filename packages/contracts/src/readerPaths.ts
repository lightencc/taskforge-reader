import * as Schema from "effect/Schema";
import { MessageId, PositiveInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ReaderPathAnchor = Schema.Struct({
  path: TrimmedNonEmptyString,
  startLine: PositiveInt,
  endLine: Schema.optionalKey(PositiveInt),
  rev: Schema.optionalKey(
    Schema.Struct({
      commit: Schema.NullOr(Schema.String),
      dirtyHash: Schema.NullOr(Schema.String),
    }),
  ),
  snippetHash: Schema.optionalKey(Schema.String),
  snippet: Schema.optionalKey(Schema.String),
  sym: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ReaderPathAnchor = typeof ReaderPathAnchor.Type;

export const ReaderAction = Schema.Struct({
  kind: Schema.Literals(["add", "ask", "note"]),
  nodeId: Schema.optionalKey(TrimmedNonEmptyString),
  anchors: Schema.optionalKey(Schema.Array(ReaderPathAnchor)),
  messageId: Schema.optionalKey(MessageId),
  noteId: Schema.optionalKey(TrimmedNonEmptyString),
  note: Schema.optionalKey(Schema.String),
});
export type ReaderAction = typeof ReaderAction.Type;

export const ReaderPathEntry = Schema.Struct({
  ...ReaderAction.fields,
  id: Schema.Int,
  at: Schema.String,
  threadId: Schema.NullOr(ThreadId),
});
export type ReaderPathEntry = typeof ReaderPathEntry.Type;

export const ReaderPathEdit = Schema.Struct({
  threadId: ThreadId,
  action: Schema.Union([
    ReaderAction,
    Schema.Struct({ kind: Schema.Literal("link"), nodeId: TrimmedNonEmptyString }),
    Schema.Struct({ kind: Schema.Literal("unlink"), nodeId: TrimmedNonEmptyString }),
    Schema.Struct({ kind: Schema.Literal("remove"), id: PositiveInt }),
  ]),
});
export type ReaderPathEdit = typeof ReaderPathEdit.Type;

export const ReaderTourInput = Schema.Struct({
  title: TrimmedNonEmptyString,
  goal: TrimmedNonEmptyString,
  steps: Schema.Array(
    Schema.Struct({
      title: TrimmedNonEmptyString,
      summary: Schema.String,
      anchors: Schema.Array(ReaderPathAnchor),
      nodeId: Schema.optionalKey(TrimmedNonEmptyString),
      questions: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
    }),
  ).check(Schema.isMinLength(1)),
});
export type ReaderTourInput = typeof ReaderTourInput.Type;

export const ReaderTour = Schema.Struct({
  ...ReaderTourInput.fields,
  schemaVersion: Schema.Literal(1),
  id: TrimmedNonEmptyString,
  createdBy: Schema.Literals(["human", "ai"]),
});
export type ReaderTour = typeof ReaderTour.Type;

export const ReaderTourResult = Schema.Struct({
  tourId: TrimmedNonEmptyString,
  temporary: Schema.Boolean,
});
