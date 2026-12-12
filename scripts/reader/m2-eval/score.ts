#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

const cohort = Array.from({ length: 14 }, (_, i) => 835 + i);
const Path = Schema.NonEmptyString.check(
  Schema.isPattern(/^(?!\s*$)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^/\\\0]+(?:\/[^/\\\0]+)*$/),
);
const Point = Schema.Struct({ path: Path, note: Schema.optional(Schema.String) });
const Labels = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({ pr: Schema.Int, points: Schema.Tuple([Point, Point, Point]) }),
  ),
});
const Factors = Schema.Struct({
  invariant: Schema.Finite,
  violation: Schema.Finite,
  hotspot: Schema.Finite,
  churn: Schema.Finite,
  missingTests: Schema.Finite,
});
const Revision = Schema.String.check(Schema.isPattern(/^\S+$/));
const revisions = { base: Revision, head: Revision };
const Replay = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      pr: Schema.Int,
      ...revisions,
      report: Schema.Struct({
        ...revisions,
        level: Schema.Literals(["high", "medium", "low"]),
        files: Schema.Array(Schema.Struct({ path: Path, score: Schema.Finite, factors: Factors })),
      }),
    }),
  ),
});
const Review = Schema.Struct({
  seconds: Schema.Int.check(Schema.isGreaterThan(0)),
  missed: Schema.Array(Schema.Literals([1, 2, 3])),
});
const Comparison = Schema.Struct({
  rows: Schema.Array(Schema.Struct({ pr: Schema.Int, diff: Review, projection: Review })),
});

const decodeLabels = Schema.decodeUnknownSync(Labels);
const decodeReplay = Schema.decodeUnknownSync(Replay);
const decodeComparison = Schema.decodeUnknownSync(Comparison);

function indexRows<T extends { readonly pr: number }>(
  rows: readonly T[],
  expected: readonly number[],
) {
  const byPr = new Map(rows.map((row) => [row.pr, row]));
  if (
    rows.length !== expected.length ||
    byPr.size !== rows.length ||
    expected.some((pr) => !byPr.has(pr))
  ) {
    throw new Error("PR 缺失、重复或超出样本范围，应各填一次：" + expected.join(", "));
  }
  return byPr;
}

export function scoreRanking(labels: unknown, replay: unknown) {
  const answers = indexRows(decodeLabels(labels).rows, cohort);
  const reports = indexRows(decodeReplay(replay).rows, cohort);
  const rows = cohort.map((pr) => {
    const { points } = answers.get(pr)!;
    const { base, head, report } = reports.get(pr)!;
    if (base === head || base !== report.base || head !== report.head) {
      throw new Error(`#${pr} 回放版本不一致或相同`);
    }
    const paths = new Set(report.files.map((file) => file.path));
    if (
      paths.size !== report.files.length ||
      report.files.some((file, i) => i > 0 && file.score > report.files[i - 1]!.score)
    ) {
      throw new Error(`#${pr} 报告文件重复或未按风险降序排列`);
    }
    if (
      new Set(points.map((point) => point.path)).size !== 3 ||
      points.some((point) => !paths.has(point.path))
    ) {
      throw new Error(`#${pr} 请填写三个不同的改动文件路径`);
    }
    const top = report.files.slice(0, 5);
    const hits = points.filter((point) => top.some((file) => file.path === point.path)).length;
    return { pr, hits, pass: hits >= 2 };
  });
  const passed = rows.filter((row) => row.pass).length;
  const rate = passed / rows.length;
  return {
    rows,
    passed,
    total: rows.length,
    rate,
    pass: rate >= 0.7,
    stop: rate < 0.5,
    ...(rate < 0.5 ? { action: "停止调权和排序，使用 ranking:false，仅展示确定性事实。" } : {}),
  };
}

export function scoreComparison(input: unknown) {
  const { rows } = decodeComparison(input);
  indexRows(rows, [835, 841, 848]);
  const results = rows.map(({ pr, diff, projection }) => {
    for (const review of [diff, projection]) {
      if (new Set(review.missed).size !== review.missed.length)
        throw new Error(`#${pr} 漏检编号重复`);
    }
    return {
      pr,
      secondsDelta: projection.seconds - diff.seconds,
      missedDelta: projection.missed.length - diff.missed.length,
    };
  });
  const secondsDelta = results.reduce((sum, row) => sum + row.secondsDelta, 0);
  const missedDelta = results.reduce((sum, row) => sum + row.missedDelta, 0);
  return { rows: results, secondsDelta, missedDelta, pass: secondsDelta <= 0 && missedDelta <= 0 };
}

const jsonSchema = Schema.fromJsonString(Schema.Unknown, { space: 2 });
const decodeJson = Schema.decodeEffect(jsonSchema);
const encodeJson = Schema.encodeEffect(jsonSchema);
const json = Effect.fn(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* decodeJson(yield* fs.readFileString(file));
});
const ranking = Command.make(
  "ranking",
  { labels: Flag.String("labels"), replay: Flag.String("replay") },
  Effect.fn(function* ({ labels, replay }) {
    yield* Console.log(yield* encodeJson(scoreRanking(yield* json(labels), yield* json(replay))));
  }),
);
const comparison = Command.make(
  "comparison",
  { sheet: Flag.String("sheet") },
  Effect.fn(function* ({ sheet }) {
    yield* Console.log(yield* encodeJson(scoreComparison(yield* json(sheet))));
  }),
);
if (import.meta.main) {
  Command.run(Command.make("score").pipe(Command.withSubcommands([ranking, comparison])), {
    version: "0.0.0",
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
