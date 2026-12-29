import * as Schema from "effect/Schema";
import { ReaderNoteSelection } from "./readerNotes.ts";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

export const ReaderModelInput = Schema.Struct({
  projectId: ProjectId,
  threadId: Schema.optionalKey(ThreadId),
});
export type ReaderModelInput = typeof ReaderModelInput.Type;

export const ReaderModelNodeInput = Schema.Struct({
  ...ReaderModelInput.fields,
  nodeId: Schema.NonEmptyString,
  snapshot: Schema.String,
});
export type ReaderModelNodeInput = typeof ReaderModelNodeInput.Type;

export const ReaderModelReviewInput = Schema.Struct({
  ...ReaderModelInput.fields,
  nodeId: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  action: Schema.Literals(["confirm", "reject", "refresh", "edit", "dispute", "amend"]),
  evidence: Schema.optionalKey(ReaderNoteSelection),
  summary: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8192))),
  body: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256_000))),
});
export type ReaderModelReviewInput = typeof ReaderModelReviewInput.Type;

const row = Schema.Struct({
  id: Schema.NonEmptyString,
  aliases: Schema.Array(Schema.String),
  wikiOrder: Schema.optionalKey(Schema.Int),
  parentId: Schema.optionalKey(Schema.String),
  kind: Schema.Literals([
    "overview",
    "intent",
    "invariant",
    "decision",
    "module",
    "architecture",
    "flow",
    "entity",
    "state-machine",
    "tour",
  ]),
  title: Schema.String,
  summary: Schema.String,
  preview: Schema.String,
  auditStatus: Schema.optionalKey(Schema.Literals(["ready", "blocked"])),
  status: Schema.Literals(["draft", "confirmed", "needs-review", "stale", "disputed", "source"]),
  steps: Schema.Array(Schema.String),
});
export type ReaderModelRow = typeof row.Type;

const edge = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: Schema.Literals(["convergent", "divergent", "absent"]),
  rule: Schema.optionalKey(Schema.String),
});
export const ReaderModel = Schema.Struct({
  project: Schema.String,
  branch: Schema.String,
  snapshot: Schema.String,
  nodes: Schema.Array(row),
  inferred: Schema.optionalKey(Schema.Boolean),
  reviewStats: Schema.optionalKey(
    Schema.Struct({ confirmed: Schema.Int, edited: Schema.Int, consecutive: Schema.Int }),
  ),
  modules: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
  edges: Schema.Array(edge),
  hotspots: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      frequency: Schema.Int,
      complexity: Schema.Int,
      score: Schema.Int,
    }),
  ),
  temporalCouplings: Schema.Array(
    Schema.Struct({ from: Schema.String, to: Schema.String, commits: Schema.Int }),
  ),
  historyDisabled: Schema.Boolean,
});
export type ReaderModel = typeof ReaderModel.Type;

const rev = Schema.Struct({ commit: Schema.String, dirtyHash: Schema.NullOr(Schema.String) });
const range = Schema.Tuple([Schema.Int, Schema.Int]);
const evidence = Schema.Struct({
  status: Schema.Literals(["exact", "moved", "changed", "lost"]),
  step: Schema.optionalKey(Schema.Int),
  anchor: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("code"),
      path: Schema.String,
      range,
      rev,
      snippet: Schema.String,
      snippetHash: Schema.String,
      sym: Schema.optionalKey(Schema.String),
    }),
    Schema.Struct({ type: Schema.Literal("doc"), path: Schema.String, section: Schema.String }),
    Schema.Struct({ type: Schema.Literal("external"), url: Schema.String }),
  ]),
  resolvedPath: Schema.optionalKey(Schema.String),
  resolvedRange: Schema.optionalKey(range),
  current: Schema.optionalKey(Schema.String),
  unreachable: Schema.optionalKey(Schema.Boolean),
});
export type ReaderModelEvidence = typeof evidence.Type;

export const ReaderModelNode = Schema.Struct({
  ...row.fields,
  call: Schema.optionalKey(
    Schema.Struct({ site: Schema.Int, definition: Schema.Int, action: Schema.String }),
  ),
  generator: Schema.optionalKey(Schema.Literals(["ai", "analyzer", "human"])),
  qualityIssues: Schema.optionalKey(Schema.Array(Schema.String)),
  version: Schema.String,
  body: Schema.Json,
  refs: Schema.Array(Schema.String),
  relevantFiles: Schema.Array(Schema.String),
  confirmedBy: Schema.optionalKey(Schema.String),
  confirmedAt: Schema.optionalKey(Schema.String),
  revision: Schema.optionalKey(rev),
  evidence: Schema.Array(evidence),
});
export type ReaderModelNode = typeof ReaderModelNode.Type;
