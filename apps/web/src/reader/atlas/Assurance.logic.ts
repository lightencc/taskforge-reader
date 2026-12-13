import type { ReaderAtlas } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export type Source = ReaderAtlas["sources"][number];
export const scenarios = ["flow", "error", "counter"] as const;
export type Scenario = (typeof scenarios)[number];

const Finding = Schema.NullOr(
  Schema.Struct({
    head: Schema.String,
    anchor: Schema.NullOr(Schema.String),
  }),
);
const Run = Schema.Struct({
  plan: Schema.String,
  result: Schema.Literals(["unrun", "pass", "fail"]),
  actual: Schema.String,
  refs: Schema.String,
  version: Schema.String,
  checked: Schema.Boolean,
});
const RecordEntry = Schema.Struct({
  source: Finding,
  test: Finding,
  note: Schema.String,
  runs: Schema.Record(Schema.String, Run),
});
export const AssuranceDraft = Schema.Struct({
  text: Schema.String,
  query: Schema.String,
  page: Schema.Literals(["edit", "check", "review", "handoff"]),
  selected: Schema.Int,
  task: Schema.Literals(["links", ...scenarios]),
  records: Schema.Record(Schema.String, RecordEntry),
});
export type Draft = typeof AssuranceDraft.Type;
export type Entry = typeof RecordEntry.Type;
export type CaseRun = typeof Run.Type;
export const emptyEntry: Entry = { source: null, test: null, note: "", runs: {} };
export const emptyRun: CaseRun = {
  plan: "",
  result: "unrun",
  actual: "",
  refs: "",
  version: "",
  checked: false,
};

export function draftKey(scope: string, project: string) {
  return "reader.assurance.v1:" + JSON.stringify([scope, project]);
}

export function requirements(text: string) {
  const counts = new Map<string, number>();
  return text.split(/\r\n?|\n/).flatMap((line) => {
    const title = line
      .trim()
      .replace(/^(?:[-*+•]|\d+[.、)]|#{1,6})\s+/, "")
      .replace(/^\[[ xX]\]\s+/, "")
      .trim();
    if (!title) return [];
    const index = counts.get(title) ?? 0;
    counts.set(title, index + 1);
    return [{ title, key: JSON.stringify([title, index]) }];
  });
}

function keywords(text: string) {
  const words =
    text
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[\p{Script=Han}]+|[a-z][a-z0-9]{2,}/gu) ?? [];
  const terms = new Set<string>();
  for (const word of words) {
    if (/^[a-z]/.test(word)) {
      if (!/^(?:the|and|for|when|then|must|should|with|from|test|spec|src|tests|tsx)$/.test(word))
        terms.add(word);
    } else {
      for (let i = 1; i < word.length; i++) terms.add(word.slice(i - 1, i + 1));
    }
  }
  return terms;
}

export function indexSources(sources: readonly Source[]) {
  return sources
    .filter((file) => file.kind === "source" || file.kind === "test" || file.kind === "config")
    .map((file) => ({
      file,
      terms: keywords(
        [file.path, file.title, ...file.symbols, file.summary, file.snippet, ...file.imports].join(
          " ",
        ),
      ),
    }));
}

export type Index = ReturnType<typeof indexSources>;

export function candidates(index: Index, title: string, kind: "source" | "test") {
  const terms = [...keywords(title)].slice(0, 64);
  return index
    .flatMap(({ file, terms: tokens }) => {
      if ((file.kind === "test") !== (kind === "test")) return [];
      const hits = terms.filter((term) => tokens.has(term));
      return hits.length ? [{ file, hits }] : [];
    })
    .sort((a, b) => b.hits.length - a.hits.length)
    .slice(0, 3);
}

export function location(file: Source) {
  return file.path + ":" + file.line;
}

export function hasDetails(run: CaseRun) {
  return (
    run.result !== "unrun" &&
    [run.plan, run.actual, run.refs, run.version].every((text) => text.trim())
  );
}

export function evidenceAtHead(run: CaseRun, head: string) {
  return hasDetails(run) && run.checked && run.version.trim() === head;
}

function focusFor(text: string): "access" | "data" | "flow" | "other" {
  if (/auth|access|permission|credential|session|权限|鉴权|登录|授权/i.test(text)) return "access";
  if (/migrat|database|persist|storage|delete|rollback|sql|迁移|删除|回滚|存储/i.test(text))
    return "data";
  if (/workflow|queue|dispatch|retry|sync|timeout|重试|工作流|超时|同步/i.test(text)) return "flow";
  return "other";
}

export function assessment(entry: Entry, title: string, head: string) {
  const links = [entry.source, entry.test];
  const implemented = entry.source?.head === head && !!entry.source.anchor;
  const uncovered = links.some((link) => link?.head === head && link.anchor === null);
  const pending = links.some((link) => link?.head !== head);
  const runs = scenarios.map((key) => entry.runs[key] ?? emptyRun);
  const insufficient = runs.some((run) => !evidenceAtHead(run, head));
  const failed = runs.some((run) => run.result === "fail");
  const highRisk =
    failed ||
    uncovered ||
    ((pending || insufficient) && focusFor(title + " " + (entry.source?.anchor ?? "")) !== "other");
  return { implemented, uncovered, pending, insufficient, failed, highRisk };
}

function stem(path: string) {
  return path
    .split("/")
    .at(-1)!
    .replace(/\.[^.]+$/, "")
    .replace(/^test_|(?:[._-](?:spec|tests?)|Spec|Tests?)$/g, "")
    .toLowerCase();
}

export function reviewPaths(
  sources: readonly Source[],
  changedPaths: readonly string[],
  matchesRevision = true,
) {
  const byPath = new Map(sources.map((file) => [file.path, file]));
  const paths = new Set(changedPaths.filter(Boolean));
  const tests = sources.filter((file) => file.kind === "test");
  return Array.from(paths, (path) => {
    const file = byPath.get(path);
    const code = file?.kind === "source" || file?.kind === "config";
    const name = stem(path);
    const candidates = code
      ? tests.filter(
          (test) =>
            test.imports.includes(path) ||
            (stem(test.path) === name && (name !== "index" || test.module === file.module)),
        )
      : [];
    const related = candidates
      .filter((test) => matchesRevision && paths.has(test.path))
      .map((test) => test.path);
    const existing = candidates.filter((test) => !paths.has(test.path)).slice(0, 3);
    const focus = focusFor(path);
    const unverified = code && !matchesRevision;
    const missing = code && matchesRevision && !related.length;
    const highRisk = focus !== "other" && (!file || missing);
    return { path, file, related, existing, focus, unverified, missing, highRisk };
  }).sort((a, b) => Number(b.highRisk) - Number(a.highRisk));
}
