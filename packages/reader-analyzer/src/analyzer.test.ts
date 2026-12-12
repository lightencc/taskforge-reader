// oxlint-disable effecttsgo/node-builtin-import -- standalone Node fixtures exercise real repositories
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import { it, expect } from "vite-plus/test";
import {
  hashNormalizedSnippet,
  parseCorrectionsJsonl,
  stringifyReaderYaml,
  type CodeAnchor,
  type ReaderNode,
} from "@taskforge-reader/core";
import {
  analyzeRepository,
  analyzeHotspots,
  compileMap,
  confirmNode,
  currentRevision,
  extractSymbols,
  initReader,
  keepConfirmedCommitRef,
  readProjectionInput,
  readText,
  resolveGitAnchor,
  reviewNode,
  writeText,
  writeNodes,
} from "./index.ts";
import { git } from "./git.ts";

function fixture(files: Record<string, string>) {
  const tmp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "reader-analyzer-")),
    repoRoot = NodePath.join(tmp, "repo"),
    readerDir = NodePath.join(tmp, "reader");
  NodeFS.mkdirSync(repoRoot);
  git(repoRoot, ["init", "-q"]);
  git(repoRoot, ["config", "maintenance.auto", "false"]);
  git(repoRoot, ["config", "gc.auto", "0"]);
  git(repoRoot, ["config", "user.name", "Reader Tester"]);
  git(repoRoot, ["config", "user.email", "reader@example.org"]);
  const write = (name: string, data: string) => {
    const file = NodePath.join(repoRoot, name);
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    NodeFS.writeFileSync(file, data);
  };
  const commit = () => {
    git(repoRoot, ["add", "-A"]);
    git(repoRoot, ["-c", "commit.gpgsign=false", "commit", "-qm", "sample"]);
  };
  for (const [name, data] of Object.entries(files)) write(name, data);
  commit();
  const options = { repoRoot, readerDir, readOnlyRepo: true };
  const cli = (...args: string[]) =>
    NodeChildProcess.spawnSync(
      process.execPath,
      [
        NodePath.join(import.meta.dirname, "cli.ts"),
        ...args,
        "--repo",
        repoRoot,
        "--reader-dir",
        readerDir,
        "--read-only-repo",
        "--json",
      ],
      { encoding: "utf8" },
    );
  return {
    options,
    root: repoRoot,
    dir: readerDir,
    tmp,
    write,
    commit,
    cli,
    [Symbol.dispose]() {
      NodeFS.rmSync(tmp, { recursive: true, force: true });
    },
  };
}
const samples = [
  {
    language: "ts",
    main: "portal/main.ts",
    target: "desktop/api.ts",
    symbol: "Api.run",
    source: "export class Api {\n  run() {\n    return 1;\n  }\n}",
    usage: "export { Api } from '@api/api';",
    files: {
      "package.json": '{"workspaces":["desktop","portal"]}',
      "desktop/package.json": '{"name":"desktop"}',
      "portal/package.json": '{"name":"portal","dependencies":{"desktop":"workspace:*"}}',
      "tsconfig.json": '{"compilerOptions":{"paths":{"@api/*":["desktop/*"]}}}',
    },
  },
  {
    language: "rs",
    main: "portal/src/lib.rs",
    target: "desktop/src/lib.rs",
    symbol: "Api::run",
    source: "struct Api;\nimpl Api {\n fn run() {\n  return;\n }\n}",
    usage: "use desktop::Api;",
    files: {
      "Cargo.toml": '[workspace]\nmembers=["portal","desktop"]',
      "portal/Cargo.toml":
        '[package]\nname="portal"\n[dependencies]\ndesktop={ path="../desktop" }',
      "desktop/Cargo.toml": '[package]\nname="desktop"',
    },
  },
  {
    language: "ps1",
    main: "portal/main.ps1",
    target: "desktop/api.psm1",
    symbol: "Get-Task",
    source: "function Get-Task {\n  'task'\n}",
    usage: '. "$PSScriptRoot/../desktop/api.psm1"',
    files: {},
  },
];
it.each(samples)("analyzes dependencies, history and renamed evidence in $language", (sample) => {
  using f = fixture({
    ...sample.files,
    [sample.main]: sample.usage,
    [sample.target]: sample.source,
  });
  initReader(f.options);
  const rev = currentRevision(f.root, sample.target);
  expect(rev.dirtyHash).toBeNull();
  const symbol = extractSymbols(sample.source, sample.language).find(
    (s) => s.qualifiedName === sample.symbol,
  )!;
  const range = [symbol.startLine, symbol.endLine] as const;
  const snippet = sample.source
    .split("\n")
    .slice(range[0] - 1, range[1])
    .join("\n");
  const anchor: CodeAnchor = {
    type: "code",
    path: sample.target,
    range,
    sym: sample.symbol,
    rev,
    snippet,
    snippetHash: hashNormalizedSnippet(snippet, sample.language),
  };
  expect(resolveGitAnchor(f.root, anchor).status).toBe("exact");
  f.write(sample.target, "\n" + sample.source);
  f.write(sample.main, "\n" + sample.usage);
  expect(currentRevision(f.root, sample.target).dirtyHash).toMatch(/^[0-9a-f]{64}$/);
  f.commit();
  const result = analyzeRepository(f.options);
  if (sample.language !== "ps1") expect(result.facts.workspaces[0]?.members).toHaveLength(2);
  expect(result.facts.fileEdges).toContainEqual({
    from: sample.main,
    to: sample.target,
    confidence: "heuristic",
  });
  expect(result.facts.moduleEdges).toContainEqual({
    from: "portal",
    to: "desktop",
    confidence: sample.language === "ps1" ? "heuristic" : "authoritative",
  });
  expect(result.hotspots.hotspots.find((h) => h.path === sample.target)?.frequency).toBe(2);
  expect(result.hotspots.temporalCouplings).toContainEqual({
    from: sample.target,
    to: sample.main,
    commits: 2,
  });
  expect(analyzeHotspots(f.root, [sample.target, sample.main], 1).temporalCouplings).toEqual([]);
  expect(f.cli("check").status).toBe(0);
  writeText(
    f.dir,
    "structure/architecture.yaml",
    stringifyReaderYaml({
      ...result.facts.architecture,
      rules: [{ forbid: "portal -> desktop" }],
    }),
  );
  const check = f.cli("check");
  expect(check.status).toBe(1);
  expect(JSON.parse(check.stdout).drift.divergent).toHaveLength(1);
  const renamed = sample.target.replace(/[^/]+$/, "renamed." + sample.target.split(".").at(-1));
  git(f.root, ["mv", sample.target, renamed]);
  f.commit();
  expect(resolveGitAnchor(f.root, anchor)).toMatchObject({
    status: "moved",
    resolvedPath: renamed,
    resolvedRange: range.map((n) => n + 1),
  });
  expect(
    resolveGitAnchor(f.root, { ...anchor, rev: { ...rev, commit: "1".repeat(40) } }),
  ).toMatchObject({ status: "lost", revisionReachable: false });
});
function snapshot(root: string) {
  return Object.fromEntries(
    NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })
      .sort()
      .map((path) => {
        const file = NodePath.join(root, path);
        return [
          path,
          NodeFS.statSync(file).isDirectory()
            ? null
            : NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex"),
        ];
      }),
  );
}
it("projects only committed blobs and base history even when the PR removes its guardrails", async () => {
  using f = fixture({
    "api/旧 名.ts": "export const value = 1;\n",
    "api/deleted.ts": "export const old = 1;\n",
    "ui/main.ts": "export const application = 1;\n",
    "ui/package.json": '{"name":"client"}',
    "api/package.json": '{"name":"server"}',
    "tsconfig.json": '{"compilerOptions":{"paths":{"@api/*":["api/*"]}}}',
    ".reader/structure/architecture.yaml": `kind: architecture
body:
  modules:
    - {id: ui, paths: ["ui/**"]}
    - {id: api, paths: ["api/**"]}
  rules: [{forbid: "ui -> api"}]`,
    ".reader/intent/invariants.yaml": `- id: invariant.one
  title: Single owner
  anchors: [{type: code, path: api/deleted.ts}]
  body: {scope: ["ui/**"]}
- id: invariant.two
  statement: Keep value
  scope: ["api/**"]`,
    ".reader/behavior/flows/open.yaml": `id: flow.open
title: Open
anchors: [{path: ui/main.ts}]
body:
  steps:
    - anchors: [{path: "api/旧 名.ts"}]`,
  });
  f.write("api/旧 名.ts", "export const value = 2;\n");
  f.commit();
  const base = currentRevision(f.root).commit;
  git(f.root, ["mv", "api/旧 名.ts", "api/新 名.ts"]);
  git(f.root, ["rm", "-qr", ".reader", "api/deleted.ts"]);
  f.write("ui/main.ts", "import { value } from '@api/新 名';\n");
  f.write("ui/package.json", '{"name":"client","dependencies":{"server":"*"}}');
  f.write("asset.bin", "\0binary");
  f.commit();
  const head = currentRevision(f.root).commit;
  f.write("api/新 名.ts", "future\n");
  f.write("ui/main.ts", "future\n");
  f.commit();
  f.write("ui/package.json", "{}");
  f.write("tsconfig.json", "{}");
  f.write(".gitattributes", "*.ts -diff\n");
  git(f.root, ["config", "diff.external", "false"]);
  const untouched = snapshot(f.root);
  const projection = await readProjectionInput(f.root, base, head);
  expect(projection.before.edges).toEqual([]);
  expect(projection.after.architecture.rules).toEqual([{ forbid: "ui -> api" }]);
  expect(projection.after.edges).toEqual([
    {
      from: "ui",
      to: "api",
      confidence: "authoritative",
      paths: ["ui/main.ts", "ui/package.json"],
    },
  ]);
  expect(projection.invariants).toEqual([
    { id: "invariant.one", title: "Single owner", paths: ["api/deleted.ts"], scope: ["ui/**"] },
    { id: "invariant.two", title: "Keep value", paths: [], scope: ["api/**"] },
  ]);
  expect(projection.flows).toEqual([
    { id: "flow.open", title: "Open", paths: ["ui/main.ts", "api/旧 名.ts"] },
  ]);
  expect(projection.changes).toEqual(
    expect.arrayContaining([
      { path: "api/新 名.ts", oldPath: "api/旧 名.ts", additions: 0, deletions: 0, hotspot: 4 },
      { path: "api/deleted.ts", additions: 0, deletions: 1, hotspot: 2 },
      { path: "ui/main.ts", additions: 1, deletions: 1, hotspot: 2 },
      { path: "asset.bin", additions: 0, deletions: 0, hotspot: 0 },
    ]),
  );
  expect(snapshot(f.root)).toEqual(untouched);
});
it("requires full commit IDs and infers dependencies from a bare repository", async () => {
  using f = fixture({ "ui/a.ts": "import '../core/b';", "core/b.ts": "export {};" });
  const base = currentRevision(f.root).commit;
  f.write("ui/a.ts", "export {};");
  f.commit();
  const head = currentRevision(f.root).commit;
  const bare = NodePath.join(f.tmp, "bare");
  git(f.tmp, ["clone", "--bare", f.root, bare]);
  for (const invalid of [
    "HEAD",
    base.slice(0, 8),
    "--help",
    base + "^",
    git(f.root, ["rev-parse", "HEAD^{tree}"]).trim(),
  ]) {
    await expect(readProjectionInput(bare, invalid, head)).rejects.toThrow();
  }
  const projection = await readProjectionInput(bare, base, head);
  expect(projection.before.edges).toEqual([
    { from: "ui", to: "core", confidence: "heuristic", paths: ["ui/a.ts"] },
  ]);
  expect(projection.after.edges).toEqual([]);

  git(f.root, ["config", "uploadpack.allowFilter", "true"]);
  const partial = NodePath.join(f.tmp, "partial");
  git(f.tmp, ["clone", "--no-checkout", "--filter=blob:none", "file://" + f.root, partial]);
  const untouched = snapshot(partial);
  const missing = await readProjectionInput(partial, base, base);
  expect(missing.before.edges).toEqual([]);
  expect(missing.warnings).toContainEqual(expect.stringContaining("ui/a.ts"));
  expect(snapshot(partial)).toEqual(untouched);
});
it("keeps base module mappings and step anchors in a shallow repository", async () => {
  using f = fixture({
    "crates/engine/Cargo.toml": '[package]\nname = "engine"\n',
    "crates/front/Cargo.toml": '[package]\nname = "front"\n',
    "crates/front/src/lib.rs": "pub fn run() {}",
    ".reader/structure/architecture.yaml": `modules:
  - {id: ui, paths: ["crates/front/**"]}
  - {id: core, paths: ["crates/engine/**"]}
rules: [{forbid: "ui -> core"}]`,
    ".reader/behavior/flows/run.yml": `id: flow.run
title: Run
steps: [{anchors: [{path: crates/front/src/lib.rs}]}]`,
  });
  const base = currentRevision(f.root).commit;
  f.write("crates/front/Cargo.toml", '[package]\nname = "front"\n[dependencies]\nengine = "*"\n');
  f.write("crates/front/src/lib.rs", "use engine::run;");
  f.write(".reader/structure/architecture.yaml", 'modules: [{id: all, paths: ["**"]}]\nrules: []');
  f.write(".reader/reader.yaml", 'ignore: ["crates/**"]');
  f.write(".reader/behavior/flows/broken.yaml", "invalid: [");
  f.commit();
  const head = currentRevision(f.root).commit;
  const clone = NodePath.join(f.tmp, "shallow");
  git(f.tmp, ["clone", "--depth", "2", "file://" + f.root, clone]);
  const input = await readProjectionInput(clone, base, head);
  expect(input.after.architecture.rules).toEqual([{ forbid: "ui -> core" }]);
  expect(input.after.edges).toEqual([
    {
      from: "ui",
      to: "core",
      confidence: "authoritative",
      paths: ["crates/front/Cargo.toml", "crates/front/src/lib.rs"],
    },
  ]);
  expect(input.flows).toEqual([
    { id: "flow.run", title: "Run", paths: ["crates/front/src/lib.rs"] },
  ]);
  expect(input.changes.every((change) => change.hotspot === 0)).toBe(true);
  expect(input.warnings).toEqual(
    expect.arrayContaining([
      expect.stringContaining("shallow-clone"),
      expect.stringContaining("broken.yaml"),
    ]),
  );
});
it("keeps read-only analysis, confirmations and their Git refs outside the target", () => {
  using f = fixture({
    "invariants.md":
      "# Constraints\n| 不变量 | 为什么 | 守护它的东西 | 守护是否自动 |\n|---|---|---|---|\n| 单一执行者 | 避免竞争 | executor test | 是 |\n" +
      Array.from({ length: 10 }, (_, i) => i + 1 + ". Rule " + i).join("\n"),
    "ignored.txt": "skip",
    ".gitignore": "ignored.txt\n",
    "server.py": "pass",
  });
  const before = snapshot(f.root);
  const init = f.cli("init");
  expect(init.status, init.stderr).toBe(0);
  const first = f.cli("analyze");
  expect(first.status).toBe(0);
  expect(first.stderr).toContain("100%");
  const analysis = analyzeRepository(f.options);
  expect(analysis.facts.files.map((f) => f.path)).not.toContain("ignored.txt");
  expect(analysis.facts.uncovered).toContain("server.py");
  expect(analysis.facts.invariants[0]).toMatchObject({
    statement: "单一执行者",
    check: "executor test",
    anchors: [{ path: "invariants.md", section: "Constraints", type: "doc" }],
  });
  expect(analysis.facts.drafts).toHaveLength(11);
  expect(compileMap(f.options)).not.toContain("单一执行者");
  for (const [i, n] of analysis.facts.drafts.entries()) {
    expect(confirmNode({ ...f.options, nodeId: n.id, durationMs: 100 }).samplingAlert).toBe(
      i === 10,
    );
  }
  const log = readText(f.dir, "corrections.jsonl");
  expect(parseCorrectionsJsonl(log + log)).toHaveLength(11);
  const map = f.cli("map");
  expect(JSON.parse(map.stdout)).toContain("单一执行者");
  expect(f.cli("map").stdout).toBe(map.stdout);
  expect(f.cli("validate").status).toBe(0);
  expect(f.cli("review").status).toBe(0);
  expect(f.cli("migrate").status).toBe(0);
  expect(JSON.parse(f.cli("wiki-check").stdout).rules).toHaveLength(8);
  expect(snapshot(f.root)).toEqual(before);
  expect(() => initReader({ repoRoot: f.root, readOnlyRepo: true })).toThrow("external");
});
it("refreshes changed code with a single review and keeps the confirmed revision", () => {
  using f = fixture({ "source.ts": "export function run() { return 1; }" });
  initReader(f.options);
  const rev = currentRevision(f.root),
    snippet = readText(f.root, "source.ts");
  const anchor: CodeAnchor = {
    type: "code",
    path: "source.ts",
    range: [1, 1],
    sym: "run",
    snippet,
    rev,
    snippetHash: hashNormalizedSnippet(snippet, "ts"),
  };
  const node: ReaderNode = {
    schemaVersion: 1,
    id: "flow.run",
    aliases: [],
    kind: "flow",
    layer: "L3",
    title: "Run",
    summary: "Runs.",
    status: "draft",
    provenance: { author: "ai", atRevision: rev },
    refs: {},
    body: {},
    anchors: [anchor],
  };
  writeNodes(f.dir, "behavior/flows/run.yaml", [node]);
  const confirm = f.cli("confirm", "--node", node.id);
  expect(confirm.status, confirm.stderr).toBe(0);
  analyzeRepository(f.options);
  f.write("source.ts", snippet.replace("1", "2"));
  f.commit();
  expect(analyzeRepository({ ...f.options, since: rev.commit })).toMatchObject({
    changedFiles: ["source.ts"],
    reviewQueue: [node.id],
  });
  expect(compileMap(f.options)).not.toContain("flow.run");
  expect(reviewNode({ ...f.options, nodeId: node.id, action: "refresh" }).status).toBe("confirmed");
  expect(compileMap(f.options)).toContain("flow.run");
  keepConfirmedCommitRef(f.root, rev.commit);
  expect(git(f.root, ["rev-parse", "refs/reader/keep/" + rev.commit]).trim()).toBe(rev.commit);
});
it("disables history metrics in a shallow clone", () => {
  using f = fixture({ "a.ts": "const a = 1" });
  f.write("a.ts", "const a = 2");
  f.commit();
  const clone = NodePath.join(f.tmp, "shallow");
  git(f.tmp, ["clone", "--depth", "1", "file://" + f.root, clone]);
  const options = { ...f.options, repoRoot: clone };
  initReader(options);
  expect(analyzeRepository(options)).toMatchObject({
    hotspots: { disabled: true, reason: "shallow-clone", hotspots: [], temporalCouplings: [] },
    facts: { warnings: expect.arrayContaining([expect.stringContaining("shallow-clone")]) },
  });
});

it("indexes declaration ranges through multiline signatures, types and literal braces", () => {
  const code = [
    "export interface Message {",
    "  text: string;",
    "}",
    "type Flag = boolean;",
    "export enum Mode { Write }",
    "export const read = (flag: Flag) => {",
    " return flag;",
    "};",
    "export function build(): { text: string } {",
    ' return { text: "}" };',
    "}",
    "class Sender {",
    " send() { /* } */",
    " }",
    "}",
  ].join("\n");
  expect(extractSymbols(code, "tsx").map((s) => [s.qualifiedName, s.startLine, s.endLine])).toEqual(
    [
      ["Message", 1, 3],
      ["Flag", 4, 4],
      ["Mode", 5, 5],
      ["read", 6, 8],
      ["build", 9, 11],
      ["Sender", 12, 15],
      ["Sender.send", 13, 14],
    ],
  );
  expect(
    extractSymbols("filter Keep {\n $_\n}\nclass Box {\n}", "ps1").map((s) => [
      s.name,
      s.startLine,
      s.endLine,
    ]),
  ).toEqual([
    ["Keep", 1, 3],
    ["Box", 4, 5],
  ]);
});

it("disambiguates duplicate package names across Rust and JS manifests", () => {
  const f = fixture({
    "desktop/package.json": JSON.stringify({ name: "app-desktop" }),
    "desktop/src/index.ts": "export const web = 1;\n",
    "native/crates/core/Cargo.toml": '[package]\nname = "app-core"\nversion = "0.1.0"\n',
    "native/crates/core/src/lib.rs": "pub fn core() {}\n",
    "native/crates/desktop/Cargo.toml":
      '[package]\nname = "app-desktop"\nversion = "0.1.0"\n[dependencies]\napp-core = { path = "../core" }\n',
    "native/crates/desktop/src/main.rs": "fn main() {}\n",
  });
  initReader(f.options);
  const result = analyzeRepository(f.options);
  const ids = result.facts.architecture.modules.map((m) => m.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(result.facts.moduleEdges).toContainEqual({
    from: "native-crates-desktop",
    to: "app-core",
    confidence: "authoritative",
  });
});
