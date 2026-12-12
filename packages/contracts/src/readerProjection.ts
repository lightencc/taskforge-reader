import * as Schema from "effect/Schema";
import { ProjectId } from "./baseSchemas.ts";

const sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/i));
const ref = Schema.NonEmptyString.check(Schema.isMaxLength(512));
const weight = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(1000),
);
export const ReaderRiskWeights = Schema.Struct({
  invariant: weight,
  violation: weight,
  hotspot: weight,
  churn: weight,
  missingTests: weight,
});
export type ReaderRiskWeights = typeof ReaderRiskWeights.Type;
export const ReaderProjectionInput = Schema.Struct({
  projectId: ProjectId,
  base: Schema.String.check(Schema.isMaxLength(512)),
  head: ref,
  mergeBase: Schema.optionalKey(Schema.Boolean),
  ranking: Schema.optionalKey(Schema.Boolean),
  weights: Schema.optionalKey(ReaderRiskWeights),
});
export type ReaderProjectionInput = typeof ReaderProjectionInput.Type;

const pinned = { projectId: ProjectId, base: sha, head: sha };
export const ReaderProjectionDiffInput = Schema.Struct({
  ...pinned,
  path: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  oldPath: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(4096))),
});
export type ReaderProjectionDiffInput = typeof ReaderProjectionDiffInput.Type;
export const ReaderNarrativeInput = Schema.Struct({
  ...pinned,
  description: Schema.String.check(Schema.isMaxLength(8000)),
});
export type ReaderNarrativeInput = typeof ReaderNarrativeInput.Type;

const edge = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  confidence: Schema.Literals(["authoritative", "heuristic", "directory-fallback"]),
  paths: Schema.Array(Schema.String),
  violatedRule: Schema.optionalKey(Schema.String),
});
const touches = Schema.Array(
  Schema.Struct({ id: Schema.String, title: Schema.String, paths: Schema.Array(Schema.String) }),
);
const changes = { additions: Schema.Int, deletions: Schema.Int };
export const ReaderRiskLevel = Schema.NullOr(Schema.Literals(["high", "medium", "low"]));
export const ReaderProjectionReport = Schema.Struct({
  base: sha,
  head: sha,
  warnings: Schema.Array(Schema.String),
  weights: ReaderRiskWeights,
  level: ReaderRiskLevel,
  modules: Schema.Array(Schema.Struct({ id: Schema.String, files: Schema.Int, ...changes })),
  added: Schema.Array(edge),
  removed: Schema.Array(edge),
  invariants: touches,
  flows: touches,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      oldPath: Schema.optionalKey(Schema.String),
      module: Schema.String,
      ...changes,
      score: Schema.NullOr(Schema.Finite),
      factors: Schema.NullOr(
        Schema.Struct({
          invariant: Schema.Finite,
          violation: Schema.Finite,
          hotspot: Schema.Finite,
          churn: Schema.Finite,
          missingTests: Schema.Finite,
        }),
      ),
    }),
  ),
});
export type ReaderProjectionReport = typeof ReaderProjectionReport.Type;
