import * as Schema from "effect/Schema";
import { GitRefName, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ReaderReportRef = Schema.Struct({
  kind: Schema.Literal("pr-report"),
  base: GitRefName,
  head: GitRefName,
  pr: Schema.optionalKey(PositiveInt),
  repository: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ReaderReportRef = typeof ReaderReportRef.Type;

export const ReaderContentRef = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("wiki-page"), nodeId: TrimmedNonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal("diagram"),
    diagram: Schema.Literals(["architecture", "flow", "hotspots"]),
    nodeId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  ReaderReportRef,
  Schema.Struct({ kind: Schema.Literal("job"), jobId: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("review") }),
  Schema.Struct({
    kind: Schema.Literal("notes"),
    noteId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({ kind: Schema.Literal("tour"), tourId: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("path") }),
]);
export type ReaderContentRef = typeof ReaderContentRef.Type;

export const ReaderCard = Schema.Struct({
  cardId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  content: ReaderContentRef,
  afterMessageId: Schema.optionalKey(TrimmedNonEmptyString),
  createdAt: Schema.String,
});
export type ReaderCard = typeof ReaderCard.Type;

export const ReaderOpenLocation = Schema.Struct({
  path: TrimmedNonEmptyString,
  startLine: PositiveInt,
  endLine: Schema.optionalKey(PositiveInt),
});
export type ReaderOpenLocation = typeof ReaderOpenLocation.Type;
export const ReaderUiCommand = Schema.Struct({
  ...ReaderOpenLocation.fields,
  requestId: Schema.String,
});
export type ReaderUiCommand = typeof ReaderUiCommand.Type;
