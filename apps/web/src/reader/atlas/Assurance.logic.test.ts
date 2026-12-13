import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import {
  assessment,
  AssuranceDraft,
  candidates,
  draftKey,
  emptyEntry,
  evidenceAtHead,
  indexSources,
  requirements,
  reviewPaths,
  type CaseRun,
  type Draft,
  type Source,
} from "./Assurance.logic";

const source: Source = {
  path: "src/auth/restoreSession.ts",
  kind: "source",
  module: "auth",
  title: "restoreSession",
  summary: "恢复登录状态",
  line: 4,
  snippet: "",
  symbols: ["restoreSession"],
  imports: [],
};
const test: Source = {
  ...source,
  path: "tests/renew.test.ts",
  kind: "test",
  title: "renew",
  summary: "",
  symbols: [],
  imports: [source.path],
};
const run: CaseRun = {
  plan: "repeat request",
  actual: "rejected",
  result: "pass",
  version: "abc",
  refs: "run.log",
  checked: true,
};

it("retains private findings through reordering and reload without assigning them to another requirement or scope", () => {
  const [first, second] = requirements("- [x] Retry\n- Restore");
  const draft: Draft = {
    text: "1. Restore\n2. Retry\n3. Retry",
    query: "restore",
    page: "check",
    task: "counter",
    selected: 1,
    records: { [first!.key]: { ...emptyEntry, note: "private", runs: { counter: run } } },
  };
  const codec = Schema.fromJsonString(AssuranceDraft);
  const store = new Map([[draftKey("a:b", "c"), Schema.encodeSync(codec)(draft)]]);
  expect(store.get(draftKey("a", "b:c"))).toBeUndefined();
  expect(store.get(draftKey("other", "c"))).toBeUndefined();
  const restored = Schema.decodeUnknownSync(codec)(store.get(draftKey("a:b", "c")));
  const items = requirements(restored.text);
  expect(items[0]?.key).toBe(second!.key);
  expect(restored.records[items[restored.selected]!.key]?.runs[restored.task]).toEqual(run);
  expect(restored.records[items[2]!.key]).toBeUndefined();
  expect(restored.records[requirements("Retry twice")[0]!.key]).toBeUndefined();
});

it("never promotes indexed code, a matching test or an unverified result to a confirmed finding", () => {
  const index = indexSources([source, test]);
  expect(candidates(index, "恢复登录", "source")[0]?.file).toBe(source);
  expect(candidates(index, "restore session", "test")[0]?.file).toBe(test);
  expect(assessment(emptyEntry, "restore session", "abc")).toMatchObject({
    implemented: false,
    uncovered: false,
    pending: true,
    insufficient: true,
    highRisk: true,
  });
  for (const patch of [
    { checked: false },
    { refs: " " },
    { actual: "" },
    { result: "unrun" as const },
  ]) {
    expect(evidenceAtHead({ ...run, ...patch }, "abc")).toBe(false);
  }
});

it("separates implementation, explicit gaps, failures and stale evidence for each revision", () => {
  const entry = {
    ...emptyEntry,
    source: { head: "abc", anchor: "restore.ts:4" },
    test: { head: "abc", anchor: null },
    runs: { flow: run, error: run, counter: { ...run, result: "fail" as const } },
  };
  expect(assessment(entry, "Retry", "abc")).toMatchObject({
    implemented: true,
    uncovered: true,
    pending: false,
    insufficient: false,
    failed: true,
    highRisk: true,
  });
  expect(assessment(entry, "Retry", "def")).toMatchObject({
    implemented: false,
    uncovered: false,
    pending: true,
    insufficient: true,
  });
});

it("flags missing PR checks independently of unchanged imported tests and preserves unindexed paths", () => {
  const files = [source, test];
  const paths = reviewPaths(files, [source.path, source.path, "database/new.sql"]);
  expect(paths).toHaveLength(2);
  expect(paths[0]).toMatchObject({ highRisk: true, missing: true, existing: [test], related: [] });
  expect(paths[1]).toMatchObject({ path: "database/new.sql", highRisk: true, file: undefined });
  expect(reviewPaths(files, [source.path, test.path])[0]).toMatchObject({
    missing: false,
    related: [test.path],
  });
  const mismatch = reviewPaths(files, [source.path, test.path, "database/new.sql"], false);
  expect(mismatch.find((row) => row.path === source.path)).toMatchObject({
    highRisk: false,
    missing: false,
    unverified: true,
    related: [],
  });
  expect(mismatch.find((row) => row.path === "database/new.sql")).toMatchObject({
    highRisk: true,
    unverified: false,
  });
  const deleted = "src/auth/restoreSession.test.ts";
  expect(
    reviewPaths(files, [source.path, deleted]).find((row) => row.path === source.path),
  ).toMatchObject({ highRisk: true, missing: true, related: [] });
});
