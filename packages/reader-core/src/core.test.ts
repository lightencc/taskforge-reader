import * as relocation from "@taskforge-reader/core/relocation";
import * as sourceRelocation from "./relocation.ts";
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
it("exposes the canonical relocation functions through the package subpath", () => {
  for (const api of [relocation, sourceRelocation]) {
    const snippet = api.extractLines("start\n  run() // call", 2, 2)!;
    expect(api.normalizeCodeSnippet(snippet, "ts")).toBe("run()");
    const anchor: relocation.CodeAnchor = {
      type: "code",
      path: "run.ts",
      range: [1, 1],
      snippet,
      snippetHash: api.hashNormalizedSnippet(snippet, "ts"),
      rev: { commit: "a".repeat(40), dirtyHash: null },
    };
    expect(api.resolveCodeAnchor(anchor, { content: "start\nrun()" })).toMatchObject({
      status: "moved",
      resolvedRange: [2, 2],
    });
  }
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
it("renders confirmed evidence and structured details in stable order", () => {
  const code = {
    type: "code" as const,
    path: "src/run.ts",
    range: [4, 7] satisfies [number, number],
    rev: { commit: "a".repeat(40), dirtyHash: null },
    snippetHash: "",
    snippet: "",
  };
  const doc = { type: "doc" as const, path: "docs/run.md", section: "Start" };
  const flow: ReaderNode = {
    ...node,
    kind: "flow",
    id: "run",
    anchors: [code, doc],
    body: {
      trigger: "Submit",
      steps: [
        { from: "ui", to: "core", action: "dispatch", anchors: [code, doc] },
        { from: "core", to: "db", action: "persist", anchors: [] },
      ],
    },
  };
  const architecture = {
    modules: ["ui", "core"].map((id) => ({ id, title: id, paths: [], summary: "" })),
    layers: ["ui", "core"],
    rules: [{ forbid: "core -> ui" }, { allow: "ui -> core" }],
  } satisfies ArchitectureModel;
  const hidden = (["draft", "disputed", "stale", "needs-review"] as const).map((status) => ({
    ...flow,
    id: status,
    title: "hidden title",
    status,
    summary: "hidden summary",
    anchors: [{ ...doc, section: "hidden citation" }],
    body: { trigger: "hidden trigger" },
  }));
  const nodes: ReaderNode[] = [
    flow,
    ...hidden,
    { ...node, id: "design", kind: "architecture", body: architecture },
    {
      ...node,
      id: "ownership",
      kind: "invariant",
      body: { statement: "One owner", scope: ["ui", "core"] },
    },
  ];
  const map = generateMapMarkdown({ nodes, wrap: false });
  expect(map).not.toContain("hidden");
  expect(map).toContain("Anchors: docs/run.md#Start, src/run.ts:4-7");
  expect(map).toContain(
    "Trigger: Submit\n1. ui -> core: dispatch (docs/run.md#Start, src/run.ts:4-7)\n2. core -> db: persist",
  );
  expect(map).toContain("Statement: One owner\nScope: core, ui");
  const architectureDetails =
    "Modules: core, ui\nLayers: ui -> core\nRules: allow: ui -> core; forbid: core -> ui";
  expect(map).toContain(architectureDetails);
  const shuffled = {
    ...architecture,
    modules: architecture.modules.toReversed(),
    rules: architecture.rules.toReversed(),
  };
  expect(
    generateMapMarkdown({
      nodes: nodes
        .toReversed()
        .map((n) =>
          n.kind === "architecture"
            ? { ...n, body: shuffled }
            : { ...n, anchors: n.anchors.toReversed() },
        ),
      wrap: false,
    }),
  ).toBe(map);
  expect(generateMapMarkdown({ nodes: [flow], architecture: shuffled, wrap: false })).toContain(
    architectureDetails,
  );
});

it("bounds the final MAP by UTF-8 bytes including escaping and the envelope", () => {
  const nodes: ReaderNode[] = [
    {
      ...node,
      kind: "flow",
      anchors: [{ type: "doc", path: "docs/提案.md", section: "A&B" }],
      body: { trigger: "<submit>", steps: [{ from: "ui", to: "core", action: "执行" }] },
    },
  ];
  const raw = generateMapMarkdown({ nodes, wrap: false });
  expect(generateMapMarkdown({ nodes })).toBe(wrapUntrustedReaderData("MAP.md", raw));
  for (const wrap of [false, true]) {
    const full = generateMapMarkdown({ nodes, wrap });
    const bytes = new TextEncoder().encode(full).length;
    expect(generateMapMarkdown({ nodes, wrap, maxTokens: bytes })).toBe(full);
    for (const maxTokens of [0, 20, bytes - 1]) {
      const bounded = generateMapMarkdown({ nodes, wrap, maxTokens });
      expect(new TextEncoder().encode(bounded).length).toBeLessThanOrEqual(maxTokens);
      expect(bounded).not.toContain(node.title);
    }
  }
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
it("does not let quotes inside JS/TS regex literals corrupt later anchor resolution", () => {
  const source = [
    'const cleaned = raw.replace(/(?:token)["\']?\\s*[:=]/gi, "$1");',
    "export function targetFn(x: number) {",
    "  return x + 1;",
    "}",
  ].join("\n");
  const snippet = "export function targetFn(x: number) {\n  return x + 1;\n}";
  const anchor: relocation.CodeAnchor = {
    type: "code",
    path: "scrub.ts",
    range: [2, 4],
    rev: { commit: "a".repeat(40), dirtyHash: null },
    snippet,
    snippetHash: relocation.hashNormalizedSnippet(snippet, "ts"),
  };
  expect(relocation.resolveCodeAnchor(anchor, { content: source, language: "ts" })).toMatchObject({
    status: "exact",
    resolvedRange: [2, 4],
  });
});

it("preserves snippet and context strings byte-for-byte without folded wrapping across YAML round-trip", () => {
  const goSnippet = [
    "\t// EvaluateSkillPrompt checks whether the afterturn skill hook should execute for the current session state and returns an error on mismatch.",
    "\tfunc EvaluateSkillPrompt(ctx context.Context, req *Request) error {",
    "\t\tif req == nil {",
    "\t\t\treturn nil",
    "\t\t}",
    "",
    '\t\tconst msg = "a very long literal string that exceeds eighty columns and must never be wrapped across physical lines in YAML output"',
    "\t\treturn runHook(ctx, req, msg)",
    "\t}",
  ].join("\n");
  const contextBefore =
    "  // Leading indented comment that is also longer than eighty characters to verify exact line preservation without folded scalar wrapping";
  const contextAfter = "\treturn nil  \n\n\t// trailing blank and spaces";
  const tour = {
    id: "tour-yaml-exact",
    schemaVersion: 1,
    title: "Exact YAML round-trip",
    goal: "Preserve snippet bytes",
    steps: [
      {
        id: "s12",
        title: "Evaluate skill prompt",
        summary: "Checks hook execution",
        anchors: [
          {
            path: "server-go/internal/afterturn/skill.go",
            startLine: 46,
            endLine: 54,
            snippet: goSnippet,
            snippetHash: relocation.hashNormalizedSnippet(goSnippet, "go"),
            contextBefore,
            contextAfter,
          },
        ],
      },
    ],
  };

  const yamlText = stringifyReaderYaml(tour);
  expect(yamlText).not.toMatch(/^\s*(?:snippet|contextBefore|contextAfter):\s*>/m);

  const parsed = parseReaderYaml(yamlText) as typeof tour;
  const roundTripped = parsed.steps[0]!.anchors[0]!;
  expect(roundTripped.snippet).toBe(goSnippet);
  expect(roundTripped.snippet.split("\n")).toHaveLength(goSnippet.split("\n").length);
  expect(relocation.hashNormalizedSnippet(roundTripped.snippet, "go")).toBe(
    roundTripped.snippetHash,
  );
  expect(roundTripped.contextBefore).toBe(contextBefore);
  expect(roundTripped.contextAfter).toBe(contextAfter);

  // Also verify CRLF, leading spaces, and trailing newline round-trip byte-for-byte.
  const crlfTour = {
    ...tour,
    steps: [
      {
        ...tour.steps[0]!,
        anchors: [
          {
            ...tour.steps[0]!.anchors[0]!,
            snippet: "  // long CRLF comment " + "x".repeat(120) + "\r\n  return 1;\r\n",
          },
        ],
      },
    ],
  };
  const crlfParsed = parseReaderYaml(stringifyReaderYaml(crlfTour)) as typeof crlfTour;
  expect(crlfParsed.steps[0]!.anchors[0]!.snippet).toBe(crlfTour.steps[0]!.anchors[0]!.snippet);
});
