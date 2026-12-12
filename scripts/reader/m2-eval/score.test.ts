import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command } from "effect/cli";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { command } from "./replay.ts";
import { expect, it } from "vite-plus/test";
import { scoreComparison, scoreRanking } from "./score.ts";

const factors = { invariant: 0, violation: 0, hotspot: 0, churn: 0, missingTests: 0 };
const files = Array.from("abcdefg", (path, i) => ({ path, score: 7 - i, factors }));
const replay = {
  rows: Array.from({ length: 14 }, (_, i) => {
    const revisions = { base: "base", head: "head" + i };
    return { pr: 835 + i, ...revisions, report: { ...revisions, level: "high", files } };
  }),
};
function labels(passed: number) {
  return {
    rows: replay.rows
      .map(({ pr }, i) => ({
        pr,
        points: Array.from(i < passed ? "aef" : "afg", (path) => ({ path })),
      }))
      .reverse(),
  };
}

it("按第五名的精确路径计分，区分未通过和止损", () => {
  for (const [count, pass, stop] of [
    [6, false, true],
    [7, false, false],
    [9, false, false],
    [10, true, false],
  ] as const) {
    const result = scoreRanking(labels(count), replay);
    expect(result).toMatchObject({ passed: count, rate: count / 14, pass, stop });
    expect(result.rows[0]).toEqual({ pr: 835, hits: 2, pass: true });
    expect(result.rows.at(-1)?.hits).toBe(1);
    if (stop) expect(result.action).toContain("ranking:false");
  }
});

it("不缩小分母，不接受重复、缺失或非改动路径", () => {
  const { rows } = labels(14);
  expect(() => scoreRanking({ rows: rows.slice(1) }, replay)).toThrow();
  expect(() =>
    scoreRanking(labels(14), { rows: [...replay.rows.slice(1), replay.rows[1]] }),
  ).toThrow();
  for (const paths of [
    ["a", "a", "b"],
    ["a", "b"],
    ["a", "b", ""],
    ["a", "b", "A"],
    ["a", "b", "c", "d"],
  ]) {
    expect(() =>
      scoreRanking(
        { rows: [{ pr: 848, points: paths.map((path) => ({ path })) }, ...rows.slice(1)] },
        replay,
      ),
    ).toThrow();
  }
});

it("拒绝版本错配、重复文件、乱序和未排名的回放", () => {
  const first = replay.rows[0]!;
  for (const patch of [
    { head: "other" },
    { files: [...files, files[6]] },
    { files: files.toReversed() },
    { level: null },
    { files: [...files.slice(0, 6), { path: "g", score: null, factors: null }] },
  ]) {
    expect(() =>
      scoreRanking(labels(14), {
        rows: [{ ...first, report: { ...first.report, ...patch } }, ...replay.rows.slice(1)],
      }),
    ).toThrow();
  }
});

it("比较三组总差值，任何一项增加均不通过", () => {
  const diff = { seconds: 30, missed: [1] };
  const sheet = (projection: unknown) => ({
    rows: [835, 841, 848].map((pr) => ({ pr, diff, projection })),
  });
  expect(scoreComparison(sheet(diff))).toMatchObject({
    secondsDelta: 0,
    missedDelta: 0,
    pass: true,
  });
  expect(scoreComparison(sheet({ seconds: 31, missed: [] }))).toMatchObject({
    secondsDelta: 3,
    pass: false,
  });
  expect(scoreComparison(sheet({ seconds: 20, missed: [1, 3] }))).toMatchObject({
    missedDelta: 3,
    pass: false,
  });
  for (const invalid of [
    { seconds: 0, missed: [] },
    { seconds: 1, missed: [2, 2] },
    { seconds: 1, missed: [4] },
    { seconds: 1, missed: null },
  ]) {
    expect(() => scoreComparison(sheet(invalid))).toThrow();
  }
  expect(() => scoreComparison({ rows: sheet(diff).rows.slice(1) })).toThrow();
});

it("拒绝将回放材料写入试点或指向试点的符号链接", async () => {
  await Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const repo = dir + "/pilot";
    yield* fs.makeDirectory(repo);
    yield* fs.symlink(repo, dir + "/alias");
    const run = Command.runWith(command, { version: "1" });
    for (const target of [repo, dir + "/alias"]) {
      const result = yield* run([
        "--repo",
        repo,
        "--out",
        target + "/pack",
        "--read-only-repo",
      ]).pipe(Effect.flip);
      expect(result).toBe("Choose a new output directory outside the pilot.");
    }
    expect(yield* fs.readDirectory(repo)).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
});
