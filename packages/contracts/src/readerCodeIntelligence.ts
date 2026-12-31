import * as Schema from "effect/Schema";
import { ReaderAtlasInput } from "./readerAtlas.ts";
import { NonNegativeInt, PositiveInt } from "./baseSchemas.ts";

const query = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const filePath = Schema.NonEmptyString.check(Schema.isMaxLength(1024));
const snapshotId = Schema.NonEmptyString.check(Schema.isMaxLength(128));
const pagination = {
  offset: Schema.optionalKey(NonNegativeInt.check(Schema.isLessThanOrEqualTo(500))),
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(20))),
  snapshot: Schema.optionalKey(snapshotId),
  cursor: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(128))),
};
export const ReaderCodeSearch = Schema.Struct({ query, ...pagination });
export const ReaderCodePosition = Schema.Struct({
  path: filePath,
  line: PositiveInt,
  column: PositiveInt,
});
export const ReaderCodeNavigation = Schema.Struct({
  ...ReaderCodeSearch.fields,
  at: Schema.optionalKey(ReaderCodePosition),
});
export const ReaderCodeRead = Schema.Struct({
  path: filePath,
  startLine: PositiveInt,
  endLine: Schema.optionalKey(PositiveInt),
  snapshot: snapshotId,
});
export const ReaderCodeOperation = Schema.Literals([
  "text",
  "definition",
  "references",
  "incomingCalls",
  "outgoingCalls",
  "typeDefinition",
  "dependencies",
  "impact",
  "symbolWiki",
]);
export type ReaderCodeOperation = typeof ReaderCodeOperation.Type;
export const ReaderCodeQuery = Schema.Struct({
  ...ReaderCodeNavigation.fields,
  operation: ReaderCodeOperation,
  includeRevision: Schema.optionalKey(Schema.Boolean),
  symbol: Schema.optionalKey(
    Schema.Struct({
      fileHash: snapshotId,
      phase: Schema.Literals(["declaration", "details"]),
    }),
  ),
});
export type ReaderCodeQuery = typeof ReaderCodeQuery.Type;
export type ReaderCodeRead = typeof ReaderCodeRead.Type;

export const ReaderCodeSnapshot = Schema.Struct({
  id: snapshotId,
  workspaceRoot: Schema.String,
  commit: Schema.String,
  contentHash: Schema.String,
  engine: Schema.String,
});
export type ReaderCodeSnapshot = typeof ReaderCodeSnapshot.Type;
export const ReaderLanguageService = Schema.Struct({
  server: Schema.String,
  setting: Schema.String,
  installation: Schema.String,
  state: Schema.Literals([
    "missing",
    "installed",
    "incomplete",
    "configured",
    "ready",
    "failed",
    "isolated",
  ]),
  project: Schema.NullOr(Schema.String),
});
export type ReaderLanguageService = typeof ReaderLanguageService.Type;
export const ReaderCodeIndexStatus = Schema.Struct({
  state: Schema.Literals(["queued", "indexing", "ready", "paused", "error", "stale"]),
  snapshot: Schema.NullOr(ReaderCodeSnapshot),
  phase: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["storage", "inventory", "sources", "graph", "publish"])),
  ),
  inspected: Schema.optionalKey(NonNegativeInt),
  candidates: Schema.optionalKey(NonNegativeInt),
  overFileLimit: Schema.optionalKey(NonNegativeInt),
  overByteLimit: Schema.optionalKey(NonNegativeInt),
  timedOut: Schema.optionalKey(Schema.Boolean),
  checkedAt: Schema.NullOr(Schema.Number),
  files: NonNegativeInt,
  skipped: NonNegativeInt,
  partial: Schema.Boolean,
  configs: Schema.Array(Schema.String),
  languages: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      files: NonNegativeInt,
      syntax: Schema.Boolean,
      candidates: Schema.optionalKey(NonNegativeInt),
      markedFiles: Schema.optionalKey(NonNegativeInt),
      service: Schema.optionalKey(ReaderLanguageService),
      lsp: Schema.Literals(["available", "configured", "unavailable", "unsupported"]),
    }),
  ),
  graph: Schema.Literals(["typescript-ast", "graphify+typescript-ast", "graphify-unavailable"]),
  lspServer: Schema.NullOr(Schema.String),
  lspRevision: Schema.optionalKey(NonNegativeInt),
  lspMethods: Schema.Array(Schema.String),
  issue: Schema.NullOr(Schema.Literals(["inventory", "storage", "changed", "capacity", "lsp"])),
});
export type ReaderCodeIndexStatus = typeof ReaderCodeIndexStatus.Type;
export const ReaderCodeIndexAction = Schema.Struct({
  ...ReaderAtlasInput.fields,
  action: Schema.Literals(["rebuild", "pause", "resume"]),
});
export type ReaderCodeIndexAction = typeof ReaderCodeIndexAction.Type;

export const ReaderCodeEvidence = Schema.Struct({
  path: filePath,
  startLine: PositiveInt,
  endLine: PositiveInt,
  column: PositiveInt,
  name: Schema.String,
  relation: Schema.String,
  fileHash: Schema.String,
  dirtyHash: Schema.optionalKey(Schema.NullOr(snapshotId)),
  snippetHash: Schema.String,
  snippet: Schema.optionalKey(Schema.String),
  preview: Schema.String,
  callSite: Schema.optionalKey(ReaderCodePosition),
  provenance: Schema.Literals(["lsp", "typescript-ast", "tree-sitter", "graphify", "full-text"]),
  confidence: Schema.Literals(["semantic", "syntax", "inferred", "text"]),
});
export type ReaderCodeEvidence = typeof ReaderCodeEvidence.Type;
const reason = Schema.optionalKey(
  Schema.Literals(["pending", "unavailable", "snapshot", "invalid", "empty", "range"]),
);
export const ReaderSymbolWikiParam = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
});
export type ReaderSymbolWikiParam = typeof ReaderSymbolWikiParam.Type;

export const ReaderSymbolWikiReturn = Schema.Struct({
  type: Schema.String,
  description: Schema.String,
});
export type ReaderSymbolWikiReturn = typeof ReaderSymbolWikiReturn.Type;

export const ReaderSymbolWikiSeeAlso = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  path: Schema.optionalKey(filePath),
  line: Schema.optionalKey(PositiveInt),
  column: Schema.optionalKey(PositiveInt),
});
export type ReaderSymbolWikiSeeAlso = typeof ReaderSymbolWikiSeeAlso.Type;

export const ReaderSymbolWikiExample = Schema.Struct({
  description: Schema.String,
  code: Schema.NullOr(Schema.String),
  language: Schema.optionalKey(Schema.String),
});
export type ReaderSymbolWikiExample = typeof ReaderSymbolWikiExample.Type;

export const ReaderSymbolWikiInput = Schema.Struct({
  ...ReaderAtlasInput.fields,
  path: filePath,
  line: PositiveInt,
  column: PositiveInt,
  name: query,
  selectionStartLine: Schema.optionalKey(PositiveInt),
  selectionEndLine: Schema.optionalKey(PositiveInt),
  selectedText: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8000))),
  fileHash: Schema.optionalKey(snapshotId),
  locale: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
  force: Schema.optionalKey(Schema.Boolean),
});
export type ReaderSymbolWikiInput = typeof ReaderSymbolWikiInput.Type;

export const ReaderSymbolWikiArticle = Schema.Struct({
  symbolName: Schema.String,
  symbolKind: Schema.String,
  language: Schema.String,
  summary: Schema.String,
  definition: Schema.Struct({
    path: filePath,
    startLine: PositiveInt,
    endLine: PositiveInt,
    column: PositiveInt,
    code: Schema.String,
    language: Schema.String,
    fileHash: Schema.optionalKey(Schema.String),
  }),
  params: Schema.Array(ReaderSymbolWikiParam),
  returns: Schema.Array(ReaderSymbolWikiReturn),
  sideEffects: Schema.NullOr(Schema.String),
  exampleUsages: Schema.NullOr(ReaderSymbolWikiExample),
  notes: Schema.Array(Schema.String),
  seeAlso: Schema.Array(ReaderSymbolWikiSeeAlso),
  model: Schema.optionalKey(Schema.String),
  generatedAt: Schema.String,
  cached: Schema.Boolean,
  degraded: Schema.optionalKey(Schema.Boolean),
  degradedReason: Schema.optionalKey(Schema.String),
});
export type ReaderSymbolWikiArticle = typeof ReaderSymbolWikiArticle.Type;

export const ReaderSymbolWiki = Schema.Struct({
  identity: snapshotId,
  position: ReaderCodePosition,
  definition: ReaderCodeEvidence,
  signature: Schema.String,
  parameters: Schema.NullOr(Schema.String),
  returns: Schema.NullOr(Schema.String),
  code: Schema.String,
  language: Schema.String,
  explanation: Schema.optionalKey(
    Schema.Struct({
      key: snapshotId,
      facts: Schema.Array(
        Schema.Struct({
          kind: Schema.Literals(["returns", "calls", "caller", "documentation", "member"]),
          evidence: ReaderCodeEvidence,
        }),
      ),
    }),
  ),
});
export type ReaderSymbolWiki = typeof ReaderSymbolWiki.Type;
export const ReaderCodeResult = Schema.Struct({
  status: ReaderCodeIndexStatus,
  reason,
  wiki: Schema.optionalKey(ReaderSymbolWiki),
  service: Schema.optionalKey(ReaderLanguageService),
  semanticScope: Schema.optionalKey(filePath),
  symbolIssue: Schema.optionalKey(
    Schema.Literals(["changed", "unresolved", "ambiguous", "unindexed"]),
  ),
  coverage: Schema.Literals([
    "indexed-text",
    "syntax-candidates",
    "semantic-partial",
    "unavailable",
  ]),
  semantic: Schema.Literals(["used", "not-requested", "unsupported", "unavailable", "busy"]),
  evidence: Schema.Array(ReaderCodeEvidence),
  fallbackReason: Schema.optionalKey(
    Schema.Literals([
      "unsupported",
      "unavailable",
      "busy",
      "no-semantic-hit",
      "semantic-page-exhausted",
    ]),
  ),
  pageLimitReached: Schema.optionalKey(Schema.Boolean),
  nextOffset: Schema.NullOr(NonNegativeInt),
  nextCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ReaderCodeResult = typeof ReaderCodeResult.Type;
export const ReaderCodeSourceResult = Schema.Struct({
  status: ReaderCodeIndexStatus,
  reason,
  evidence: Schema.NullOr(ReaderCodeEvidence),
  text: Schema.NullOr(Schema.String),
});
export type ReaderCodeSourceResult = typeof ReaderCodeSourceResult.Type;

// Compact turn items carry identifiers for comparison, never paths or source text.
const digestId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
export const ReaderToolSummary = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("lookup"),
    count: NonNegativeInt.check(Schema.isLessThanOrEqualTo(20)),
    files: Schema.Array(digestId).check(Schema.isMaxLength(20)),
    sources: Schema.Array(ReaderCodeEvidence.fields.provenance).check(Schema.isMaxLength(4)),
    limited: Schema.Boolean,
    citation: Schema.optionalKey(digestId),
  }),
  Schema.Struct({
    kind: Schema.Literal("tour"),
    id: Schema.String.check(
      Schema.isPattern(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("issue"),
    reason: Schema.Literals(["snippet", "revision", "display", "unavailable", "unknown"]),
  }),
]);
export type ReaderToolSummary = typeof ReaderToolSummary.Type;
