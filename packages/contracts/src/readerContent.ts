import * as Schema from "effect/Schema";
import { ReaderProjectionDiffInput } from "./readerProjection.ts";
import { GitRefName, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ReaderReportRef = Schema.Struct({
  kind: Schema.Literal("pr-report"),
  base: GitRefName,
  head: GitRefName,
  pr: Schema.optionalKey(PositiveInt),
  repository: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ReaderReportRef = typeof ReaderReportRef.Type;

export const ReaderAtlasRef = Schema.Struct({
  kind: Schema.Literal("atlas"),
  view: Schema.Literals([
    "map",
    "module",
    "source",
    "timeline",
    "memory",
    "assurance",
    "tutor",
    "explore",
  ]),
  focus: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(4096))),
  comparison: Schema.optionalKey(ReaderReportRef),
});
export type ReaderAtlasRef = typeof ReaderAtlasRef.Type;
export const ReaderAgentContentRef = Schema.Union([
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
export const ReaderContentRef = Schema.Union([
  ReaderAgentContentRef,
  ReaderAtlasRef,
  Schema.Struct({
    kind: Schema.Literal("codemaps"),
    target: Schema.optionalKey(
      Schema.Struct({
        workspaceRoot: TrimmedNonEmptyString,
        path: TrimmedNonEmptyString,
        name: TrimmedNonEmptyString,
        line: PositiveInt,
        column: PositiveInt,
        fileHash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
      }),
    ),
    question: Schema.optionalKey(Schema.String),
    location: Schema.optionalKey(Schema.String),
  }),
]);
export type ReaderContentRef = typeof ReaderContentRef.Type;

export const ReaderReading = Schema.NullOr(
  Schema.Struct({
    cardId: Schema.String,
    stack: Schema.NonEmptyArray(ReaderContentRef),
    index: Schema.Number,
    offsetWithinRow: Schema.optionalKey(Schema.Number),
  }),
);
const savedTab = Schema.Struct({
  kind: Schema.Literal("reader"),
  subkind: Schema.Literals(["coderef", "page", "note", "projection-diff"]),
  id: Schema.String.check(Schema.isPattern(/^reader:/)),
  tabMode: Schema.optionalKey(Schema.Literals(["preview", "kept"])),
  path: Schema.optionalKey(Schema.String),
  startLine: Schema.optionalKey(PositiveInt),
  endLine: Schema.optionalKey(PositiveInt),
  rev: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        commit: Schema.NullOr(Schema.String),
        dirtyHash: Schema.NullOr(Schema.String),
      }),
    ),
  ),
  snippetHash: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sym: Schema.optionalKey(Schema.NullOr(Schema.String)),
  nodeId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.String),
  content: Schema.optionalKey(ReaderContentRef),
  projectionDiff: Schema.optionalKey(ReaderProjectionDiffInput),
});
export const ReaderLayout = Schema.Struct({
  reading: ReaderReading,
  tabs: Schema.Array(savedTab),
  active: Schema.NullOr(Schema.String),
  open: Schema.Boolean,
  maximized: Schema.Boolean,
});
export type ReaderLayout = typeof ReaderLayout.Type;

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
