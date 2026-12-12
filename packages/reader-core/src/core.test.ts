import { expect, it } from "vite-plus/test";
import {
  applyJsonPatch,
  assertNodeMutationAllowed,
  canTransitionNodeStatus,
  computeArchitectureDrift,
  deriveNodeStatus,
  extractLines,
  generateMapMarkdown,
  hashNormalizedSnippet,
  mapFileToModule,
  matchGlob,
  mergeCorrections,
  normalizeCodeSnippet,
  parseCorrectionsJsonl,
  parseReaderYaml,
  stringifyReaderYaml,
  validateJsonPatch,
  validateReaderModel,
  validateRepoRelativePath,
  validateRevision,
  wrapUntrustedReaderData,
} from "./index.ts";
import type { ArchitectureModel, ActualDependencyEdge, ReaderNode } from "./index.ts";
it("validates portable repository paths and pinned revisions", () => {
  for (const path of [
    "",
    "..",
    "a/../b",
    "a\\..\\b",
    "C:foo",
    "C:\\foo",
    "\\\\server\\share",
    "/etc/passwd",
    "a/.git/config",
    ".GiT",
    "a/.git./config",
    "a\0b",
    "a\nb",
  ])
    expect(validateRepoRelativePath(path).ok, path).toBe(false);
  expect(validateRepoRelativePath("./src\\main.ts")).toEqual({ ok: true, path: "src/main.ts" });
  const sha = "F".repeat(40);
  for (const rev of [
    sha,
    "refs/reader/keep/" + sha,
    "refs/t3/orchestration-v2/checkpoints/test/ordinal/1",
  ])
    expect(validateRevision(rev)).toBe(true);
  for (const rev of [
    "HEAD",
    "refs/heads/main",
    "-c",
    "abc1234",
    sha + "\n",
    "refs/reader/keep/main",
    ...["", "..", "x//y", "$(id)", "a b", "a;id", "x.lock"].map(
      (s) => "refs/t3/orchestration-v2/checkpoints/" + s,
    ),
  ])
    expect(validateRevision(rev), rev).toBe(false);
  expect(wrapUntrustedReaderData('"><new>', "</reader-data>")).toContain("&lt;/reader-data&gt;");
});
it("preserves string contents and identifiers while discarding language comments", () => {
  for (const lang of ["ts", "tsx", "js", "jsx", "rs", "go", "java", "c", "cpp"])
    expect(normalizeCodeSnippet('one /*old*/ "//  two" // end', lang)).toBe('one "//  two"');
  for (const lang of ["ps1", "py", "sh", "yaml", "toml"])
    expect(normalizeCodeSnippet('one   "#  two" # end', lang)).toBe('one "#  two"');
  expect(normalizeCodeSnippet("hello <!-- old --> world", "md")).toBe("hello world");
  expect(hashNormalizedSnippet("x")).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(hashNormalizedSnippet("x")).not.toBe(hashNormalizedSnippet("y"));
  expect(extractLines("a\r\nbc\nz", 2, 3, 3)).toBe("bc\n");
  expect(extractLines("a", 1, 2)).toBeNull();
});
it("retains human confirmation authority across drift and redrafts", () => {
  for (const s of ["draft", "confirmed", "disputed", "needs-review", "stale"] as const) {
    expect(assertNodeMutationAllowed(s, "confirmed", "ai").ok).toBe(false);
    expect(assertNodeMutationAllowed("confirmed", s, "ai").ok).toBe(false);
  }
  expect(deriveNodeStatus("confirmed", ["changed", "lost"])).toBe("stale");
  expect(deriveNodeStatus("confirmed", ["changed"])).toBe("needs-review");
  expect(deriveNodeStatus("stale", ["exact"])).toBe("stale");
  expect(canTransitionNodeStatus("disputed", "draft", "ai")).toBe(true);
  expect(canTransitionNodeStatus("disputed", "confirmed", "human")).toBe(false);
  expect(assertNodeMutationAllowed("stale", "confirmed", "human").ok).toBe(true);
});
it("classifies dependency drift deterministically with rule evidence", () => {
  const architecture: ArchitectureModel = {
    layers: ["ui", "core", "infra"],
    modules: ["ui", "core", "infra"].map((id) => ({
      id,
      title: id,
      paths: [id + "/**"],
      summary: id,
    })),
    rules: [{ allow: "ui -> infra" }, { forbid: "* -> ui" }],
  };
  const actual: ActualDependencyEdge[] = [
    { from: "infra", to: "core", confidence: "heuristic" },
    { from: "core", to: "ui", confidence: "directory-fallback" },
    { from: "ui", to: "core", confidence: "authoritative" },
  ];
  const result = computeArchitectureDrift(architecture, actual);
  expect(result).toEqual(
    computeArchitectureDrift(
      {
        ...architecture,
        modules: [...architecture.modules].reverse(),
        rules: [...architecture.rules].reverse(),
      },
      actual.toReversed(),
    ),
  );
  expect(result.summary).toEqual({ convergent: 1, divergent: 2, absent: 1 });
  expect(result.divergent[0]).toMatchObject({
    confidence: "directory-fallback",
    violatedRule: "forbid: * -> ui",
  });
  expect(mapFileToModule("core/src/a", architecture.modules)).toBe("core");
  expect(matchGlob("**/src/?.ts", "src/x.ts")).toBe(true);
  expect(matchGlob("a/*", "a/b/c")).toBe(false);
});
const node: ReaderNode = {
  schemaVersion: 1,
  id: "core",
  aliases: ["old"],
  kind: "module",
  layer: "L2",
  title: "Engine",
  summary: "Runs tasks",
  status: "confirmed",
  refs: {},
  anchors: [],
  provenance: { author: "human", atRevision: { commit: "a".repeat(40), dirtyHash: null } },
  body: {},
};
it("emits only confirmed content in stable order and within budget", () => {
  const nodes = [
    node,
    { ...node, id: "other", layer: "L1" as const },
    ...(["draft", "disputed", "stale", "needs-review"] as const).map((status) => ({
      ...node,
      id: status,
      title: "secret",
      status,
    })),
  ];
  const map = generateMapMarkdown({ nodes });
  expect(map).not.toContain("secret");
  expect(map).toContain("untrusted repository data");
  expect(map).toBe(generateMapMarkdown({ nodes: nodes.toReversed() }));
  expect(generateMapMarkdown({ nodes, maxTokens: 20 }).length).toBeLessThanOrEqual(20);
  expect(generateMapMarkdown({ nodes, wrap: false })).toMatch(/^# MAP/);
});
it("validates aliases, references and anchor ranges across YAML documents", () => {
  expect(parseReaderYaml(stringifyReaderYaml(node))).toEqual(node);
  expect(validateReaderModel([{ ...node, refs: { modules: ["old"] } }]).ok).toBe(true);
  expect(
    validateReaderModel([node, { ...node, id: "old", refs: { modules: ["missing"] } }]).errors
      .length,
  ).toBeGreaterThanOrEqual(2);
  const record = { id: "fix", nodeId: "core", patch: [], author: "dev", createdAt: "now" };
  expect(parseCorrectionsJsonl(JSON.stringify(record) + "\n" + JSON.stringify(record))).toEqual([
    record,
  ]);
  expect(mergeCorrections([record], [{ ...record, nodeId: "other" }])).toEqual([record]);
});
it("applies all RFC operations atomically and decodes pointer escapes", () => {
  const source = { "a/b": [1, 2] };
  const result = applyJsonPatch(source, [
    { op: "copy", from: "/a~1b", path: "/items" },
    { op: "remove", path: "/items/0" },
    { op: "move", from: "/items/0", path: "/a~1b/-" },
    { op: "replace", path: "/items", value: {} },
    { op: "add", path: "/items/~0", value: true },
    { op: "test", path: "/items", value: { "~": true } },
  ]);
  expect(result).toEqual({ "a/b": [1, 2, 2], items: { "~": true } });
  expect(source).toEqual({ "a/b": [1, 2] });
  expect(() =>
    applyJsonPatch(source, [
      { op: "remove", path: "/a~1b/0" },
      { op: "test", path: "", value: null },
    ]),
  ).toThrow();
  expect(source["a/b"]).toHaveLength(2);
  for (const key of ["__proto__", "constructor", "prototype"])
    expect(validateJsonPatch([{ op: "copy", from: "/" + key, path: "/a" }])).toBe(false);
  for (const path of ["/a~1b/-", "/a~1b/01", "/a~1b/length", "/toString"])
    expect(() => applyJsonPatch(source, [{ op: "remove", path }])).toThrow();
});
