import { expect, it } from "vite-plus/test";
import {
  DEFAULT_RISK_WEIGHTS,
  projectChanges,
  type ProjectionInput,
  type ProjectionReport,
  type RiskWeights,
} from "./index.ts";

const modules = ["ui", "core", "old"].map((id) => ({
  id,
  title: id,
  paths: [id + "/**"],
  summary: "",
}));
const architecture = { modules, rules: [{ forbid: "core -> ui" }] };
const input: ProjectionInput = {
  base: "base",
  head: "head",
  warnings: [],
  before: { architecture, edges: [] },
  after: { architecture, edges: [] },
  changes: [],
  invariants: [],
  flows: [],
};
const change = (path: string) => ({ path, additions: 1, deletions: 0, hotspot: 0 });

it("diffs directed module pairs and attributes only new violations to their importers", () => {
  const removed = { from: "ui", to: "core", confidence: "heuristic", paths: ["ui/a.ts"] } as const;
  const existing = { ...removed, from: "old" };
  const added = { ...removed, from: "core", to: "ui", paths: ["core/b.ts"] };
  const report = projectChanges({
    ...input,
    before: { architecture, edges: [removed, existing] },
    after: {
      architecture,
      edges: [
        { ...existing, confidence: "authoritative", paths: ["old/package.json"] },
        added,
        { ...added, confidence: "authoritative", paths: ["core/package.json", "core/b.ts"] },
      ],
    },
    changes: [change("core/a.ts"), change("core/b.ts"), change("ui/a.ts")],
  });
  expect(report.removed).toEqual([removed]);
  expect(report.added).toEqual([
    {
      ...added,
      paths: ["core/b.ts", "core/package.json"],
      confidence: "authoritative",
      violatedRule: "forbid: core -> ui",
    },
  ]);
  expect(report.files.map((f) => [f.path, f.factors?.violation])).toEqual([
    ["core/b.ts", DEFAULT_RISK_WEIGHTS.violation],
    ["core/a.ts", 0],
    ["ui/a.ts", 0],
  ]);
  expect(report.level).toBe("high");
});

it("joins both sides of a rename and deleted files to scope and anchor evidence exactly once", () => {
  const renamed = { ...change("core/new.ts"), oldPath: "old/moved.ts", additions: 2, deletions: 1 };
  const deleted = { ...change("old/dead.ts"), additions: 0, deletions: 9 };
  const anchor = { id: "a", title: "By anchor", paths: [renamed.oldPath, renamed.path] };
  const before = { id: "b", title: "By old module", paths: [], scope: ["o?d"] };
  const after = { id: "c", title: "By new module", paths: [], scope: ["co*"] };
  const path = { id: "d", title: "By path", paths: [], scope: ["old/**/dead.*"] };
  const report = projectChanges({
    ...input,
    after: { architecture: { modules: modules.slice(0, 2), rules: [] }, edges: [] },
    changes: [deleted, renamed, change("core/other.ts")],
    invariants: [after, path, before, { ...anchor, scope: [] }],
    flows: [
      { ...anchor, paths: [renamed.oldPath, deleted.path] },
      { id: "unaffected", title: "Other", paths: ["core/untouched.ts"] },
    ],
  });
  expect(report.invariants.map((i) => [i.id, i.paths])).toEqual([
    ["a", [renamed.path]],
    ["b", [renamed.path, deleted.path]],
    ["c", [renamed.path, "core/other.ts"]],
    ["d", [deleted.path]],
  ]);
  expect(report.flows).toEqual([{ ...anchor, paths: [renamed.path, deleted.path] }]);
  expect(report.modules).toEqual([
    { id: "core", files: 2, additions: 3, deletions: 1 },
    { id: "old", files: 1, additions: 0, deletions: 9 },
  ]);
  expect(report.files).toContainEqual(
    expect.objectContaining({ path: renamed.path, oldPath: renamed.oldPath, module: "core" }),
  );
});

it("explains each score, counts test additions in the same module and respects partial weights", () => {
  const hot = { ...change("core/engine.ts"), hotspot: 1000, additions: 60, deletions: 40 };
  const sample = {
    ...input,
    changes: [change("ui/a.ts"), hot, change("ui/a.spec.ts")],
    invariants: [{ id: "a", title: "UI", paths: ["ui/a.ts"], scope: [] }],
  };
  const report: ProjectionReport = projectChanges(sample);
  const weights: RiskWeights = DEFAULT_RISK_WEIGHTS;
  expect(report.level).toBe("medium");
  expect(report.files[0]).toMatchObject({
    path: "ui/a.ts",
    factors: { invariant: weights.invariant, missingTests: 0 },
  });
  expect(report.files[1]?.factors).toEqual({
    invariant: 0,
    violation: 0,
    hotspot: weights.hotspot / 2,
    churn: weights.churn / 2,
    missingTests: weights.missingTests,
  });
  for (const file of report.files)
    expect(file.score).toBe(Object.values(file.factors!).reduce((total, n) => total + n, 0));
  const tuned = projectChanges(sample, { weights: { invariant: 0, hotspot: 60 } });
  expect(tuned.files[0]).toMatchObject({ path: hot.path, factors: { hotspot: 30 } });
  expect(tuned.weights).toEqual({ ...weights, invariant: 0, hotspot: 60 });
  expect(projectChanges({ ...sample, changes: sample.changes.toReversed() })).toEqual(report);
  expect(projectChanges({ ...input, changes: [change("core/a.ts")] }).level).toBe("low");
});

it("keeps only path-ordered facts when ranking is disabled", () => {
  const sample = {
    ...input,
    changes: [{ ...change("ui/z.ts"), hotspot: 1000 }, change("core/a.ts")],
    warnings: ["Limited history"],
    invariants: [{ id: "ui", title: "UI", paths: [], scope: ["ui"] }],
  };
  const ranked = projectChanges(sample);
  expect(ranked.files[0]?.path).toBe("ui/z.ts");
  expect(projectChanges(sample, { ranking: false })).toEqual({
    ...ranked,
    level: null,
    files: ranked.files.toReversed().map((file) => ({ ...file, score: null, factors: null })),
  });
});
