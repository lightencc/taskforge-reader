// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- Real Git fixtures need native temporary directories and platform-dependent symlinks.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, test, vi } from "vite-plus/test";
import * as staging from "./lsp.ts";
import * as snapshot from "./snapshot.ts";
import * as graphify from "./graphify.ts";
import { IndexStore } from "./store.ts";
import { graphMarks } from "./graphify.ts";
import { selectSources } from "./snapshot.ts";
import * as languageServers from "./lsp.ts";
import { languageService } from "./languages.ts";
import { digest } from "./snapshot.ts";
import * as snapshotFiles from "./snapshot.ts";
import * as sourceChanges from "./sourceChanges.ts";
import { CodeIntelligence } from "./engine.ts";

const setup = async () => {
  const temp = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "reader-ci-test-")),
  );
  const root = NodePath.join(temp, "repo");
  await NodeFSP.mkdir(root);
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync(
      "git",
      [
        "-C",
        root,
        "-c",
        "user.name=Reader Fixture",
        "-c",
        "user.email=reader@example.invalid",
        "-c",
        "core.hooksPath=" + temp,
        ...args,
      ],
      { stdio: "pipe" },
    );
  git("init", "--quiet");
  await NodeFSP.writeFile(
    NodePath.join(root, "base.ts"),
    "export function runner() { return 1; }\n",
  );
  await NodeFSP.writeFile(
    NodePath.join(root, "entry.ts"),
    'import { runner } from "./base";\nexport function launch() { return runner(); }\n',
  );
  await NodeFSP.writeFile(NodePath.join(root, ".gitignore"), "excluded.ts\n");
  await NodeFSP.writeFile(
    NodePath.join(root, "excluded.ts"),
    "export const ignoredMarker = true;\n",
  );
  await NodeFSP.writeFile(
    NodePath.join(root, "credentials.ts"),
    "export const sensitiveMarker = true;\n",
  );
  await NodeFSP.writeFile(NodePath.join(root, "config.json"), "{}\n");
  await NodeFSP.writeFile(
    NodePath.join(root, "package.json"),
    '{"scripts":{"prepare":"echo do-not-run"}}\n',
  );
  await NodeFSP.writeFile(
    NodePath.join(temp, "outside.ts"),
    "export const externalMarker = true;\n",
  );
  if (process.platform !== "win32")
    await NodeFSP.symlink(NodePath.join(temp, "outside.ts"), NodePath.join(root, "link.ts"));
  git("add", ".");
  git("add", "-f", "excluded.ts");
  git("commit", "-qm", "fixture");
  await NodeFSP.writeFile(
    NodePath.join(root, "untracked.ts"),
    "export const untrackedMarker = true;\n",
  );
  return { temp, root, git, directory: NodePath.join(temp, "cache") };
};

test("publishes tracked source, verifies evidence, and incrementally replaces files and revisions", async () => {
  const { temp, root, git, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  try {
    expect(["queued", "indexing"]).toContain(engine.status(root).state);
    await engine.settle();
    const status = engine.status(root);
    expect(status).toMatchObject({ state: "ready", files: 2, configs: ["package.json"] });
    const snapshot = status.snapshot!;
    const calls = await engine.query(root, { operation: "incomingCalls", query: "runner" }, signal);
    expect(calls.evidence).toMatchObject([
      { path: "entry.ts", startLine: 2, relation: "launch", confidence: "inferred" },
    ]);
    const dependencies = await engine.query(
      root,
      { operation: "dependencies", query: "entry.ts" },
      signal,
    );
    expect(dependencies.evidence).toMatchObject([{ path: "entry.ts", startLine: 1, name: "base" }]);
    const source = await engine.read(
      root,
      { path: "entry.ts", startLine: 2, snapshot: snapshot.id },
      signal,
    );
    expect(source.evidence?.snippetHash).toBe(calls.evidence[0]?.snippetHash);
    for (const path of [
      "excluded.ts",
      "credentials.ts",
      "untracked.ts",
      "link.ts",
      "../outside.ts",
    ]) {
      expect(
        (await engine.read(root, { path, startLine: 1, snapshot: snapshot.id }, signal)).text,
      ).toBeNull();
    }
    await NodeFSP.writeFile(
      NodePath.join(root, "entry.ts"),
      'export const newMarker = "new source";\n',
    );
    const stale = await engine.query(root, { operation: "incomingCalls", query: "runner" }, signal);
    expect(stale.status.state).toBe("stale");
    expect(stale.evidence).toEqual([]);
    await NodeFSP.rename(NodePath.join(root, "entry.ts"), NodePath.join(root, "moved.ts"));
    git("add", "-A", "--", "entry.ts", "moved.ts");
    git("commit", "-qm", "rename");
    await engine.action(root, "resume");
    await engine.settle();
    const next = engine.status(root);
    expect(next.snapshot?.commit).not.toBe(snapshot.commit);
    expect(
      (await engine.query(root, { operation: "text", query: "newMarker" }, signal)).evidence,
    ).toMatchObject([{ path: "moved.ts", startLine: 1 }]);
    expect(
      (await engine.read(root, { path: "entry.ts", startLine: 1, snapshot: snapshot.id }, signal))
        .text,
    ).toBeNull();
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("isolates worktree snapshots and persists pause after cancelling a queued index", async () => {
  const { temp, root, git, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const other = NodePath.join(temp, "other");
  const signal = new AbortController().signal;
  try {
    git("worktree", "add", "--quiet", "--detach", other);
    await NodeFSP.writeFile(
      NodePath.join(other, "base.ts"),
      "export function runner() { return 'other tree'; }\n",
    );
    engine.onboard([root, other]);
    await engine.action(other, "pause");
    await engine.settle();
    expect(engine.status(other).state).toBe("paused");
    const reopening = new CodeIntelligence(directory);
    try {
      reopening.status(other);
      await reopening.settle();
      expect(reopening.status(other).state).toBe("paused");
    } finally {
      await reopening.close();
    }
    await engine.action(other, "resume");
    await engine.settle();
    const initial = engine.status(root).snapshot!;
    const modified = engine.status(other).snapshot!;
    expect(modified.commit).toBe(initial.commit);
    expect(modified.contentHash).not.toBe(initial.contentHash);
    expect(modified.id).not.toBe(initial.id);
    const result = await engine.query(other, { operation: "text", query: "other tree" }, signal);
    expect(result.evidence).toMatchObject([{ path: "base.ts" }]);
    expect(
      (await engine.query(root, { operation: "text", query: "other tree" }, signal)).evidence,
    ).toEqual([]);
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("marks dirty index evidence with dirtyHash and exact snippet while keeping clean files null", async () => {
  const { temp, root, directory } = await setup();
  await NodeFSP.writeFile(
    NodePath.join(root, "base.ts"),
    "export function runner() { return 'DIRTY_VALUE'; }\n",
  );
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  try {
    engine.status(root);
    await engine.settle();
    const dirtyRes = await engine.query(root, { operation: "text", query: "DIRTY_VALUE" }, signal);
    expect(dirtyRes.evidence).toHaveLength(1);
    expect(dirtyRes.evidence[0]?.dirtyHash).toBe(dirtyRes.evidence[0]?.fileHash);
    expect(dirtyRes.evidence[0]?.snippet).toBe(
      "export function runner() { return 'DIRTY_VALUE'; }",
    );

    const cleanRes = await engine.query(root, { operation: "definition", query: "launch" }, signal);
    expect(cleanRes.evidence).toHaveLength(1);
    expect(cleanRes.evidence[0]?.dirtyHash).toBeNull();
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("fails closed on index dirty check when commit is unreachable and marks staged-new files dirty", async () => {
  const { temp, root, git, directory } = await setup();
  const { dirtyPaths } = await import("./snapshot.ts");
  await NodeFSP.writeFile(
    NodePath.join(root, "staged_new.ts"),
    "export const stagedOnly = 'NOT_IN_HEAD';\n",
  );
  git("add", "staged_new.ts");

  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  try {
    engine.status(root);
    await engine.settle();
    const stagedRes = await engine.query(root, { operation: "text", query: "NOT_IN_HEAD" }, signal);
    expect(stagedRes.evidence).toHaveLength(1);
    expect(stagedRes.evidence[0]?.dirtyHash).toBe(stagedRes.evidence[0]?.fileHash);

    // Git error / unreachable commit must fail closed (report path as dirty, never clean).
    const failedClosed = await dirtyPaths(root, signal, ["base.ts"], "0".repeat(40), new Map());
    expect(failedClosed.has("base.ts")).toBe(true);
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("finds short identifier references (id, x, $x) when LSP is unavailable without substring noise", async () => {
  const { temp, root, git, directory } = await setup();
  await NodeFSP.writeFile(
    NodePath.join(root, "a.ts"),
    "export const id = 1;\nexport const x = 2;\nexport const $x = 3;\nexport const width = 4;\n",
  );
  await NodeFSP.writeFile(
    NodePath.join(root, "b.ts"),
    "import { id, x, $x } from './a';\nexport const valid = id + x + $x;\n",
  );
  git("add", "a.ts", "b.ts");
  git("commit", "-qm", "short identifiers");

  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  try {
    engine.status(root);
    await engine.settle();
    for (const sym of ["id", "x", "$x"]) {
      const res = await engine.query(
        root,
        { operation: "references", query: sym, limit: 10 },
        signal,
      );
      const paths = res.evidence.map((e) => e.path);
      expect(paths).toContain("a.ts");
      expect(paths).toContain("b.ts");
      expect(res.evidence.every((e) => e.preview !== "export const width = 4;")).toBe(true);
    }
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("restarts pagination cleanly on semantic-to-fallback mode transition instead of reusing foreign offset", async () => {
  const { temp, root, git, directory } = await setup();
  await NodeFSP.writeFile(NodePath.join(root, "a.ts"), "export const sharedToken = 1;\n");
  await NodeFSP.writeFile(
    NodePath.join(root, "z.ts"),
    [
      "import { sharedToken } from './a';",
      ...Array.from({ length: 10 }, (_, i) => `const u${i} = sharedToken;`),
    ].join("\n") + "\n",
  );
  git("add", "a.ts", "z.ts");
  git("commit", "-qm", "pagination fixture");

  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  try {
    engine.status(root);
    await engine.settle();
    const snapshot = engine.status(root).snapshot!.id;

    // Fallback page 0: FTS ranks z.ts (many hits) ahead of a.ts (1 hit).
    const fallbackFirst = await engine.query(
      root,
      { operation: "references", query: "sharedToken", snapshot, offset: 0, limit: 1 },
      signal,
    );
    expect(fallbackFirst.evidence[0]?.path).toBe("z.ts");
    expect(fallbackFirst.nextCursor).toBe("fallback:1");

    // Passing a semantic-mode cursor when LSP is unavailable/busy must restart at fallback offset 0
    // (returning z.ts, not applying a semantic offset to fallback FTS order).
    const transitioned = await engine.query(
      root,
      {
        operation: "references",
        query: "sharedToken",
        snapshot,
        offset: 11,
        cursor: "semantic:11",
        limit: 1,
      },
      signal,
    );
    expect(transitioned.evidence[0]?.path).toBe("z.ts");
    expect(transitioned.nextCursor).toBe("fallback:1");

    // Same-mode fallback cursor advances normally.
    const fallbackNext = await engine.query(
      root,
      {
        operation: "references",
        query: "sharedToken",
        snapshot,
        offset: 11,
        cursor: "fallback:11",
        limit: 1,
      },
      signal,
    );
    expect(fallbackNext.evidence[0]?.path).toBe("a.ts");
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("keeps different languages and directories represented before the file cap", () => {
  const paths = Array.from({ length: 10001 }, (_, i) => "a/" + i + ".go");
  const selection = selectSources([...paths, "b/x.go", "c/x.ts", "d/x.swift", "e/x.kt"]);
  expect(selection.capped).toBe(true);
  expect(selection.files).toHaveLength(10000);
  expect(selection.files.slice(0, 5)).toEqual([
    "a/0.go",
    "c/x.ts",
    "d/x.swift",
    "e/x.kt",
    "b/x.go",
  ]);
});

test("keeps Graphify declarations with reused ids and drops ambiguous cross-file calls", () => {
  const nodes = ["go", "swift", "kt", "ts"].map((ext) => ({
    id: "same",
    label: "consume()",
    source_file: "demo." + ext,
    source_location: "L1",
  }));
  const edge = { source: "same", target: "same", relation: "calls", source_location: "L2" };
  const marks = graphMarks(
    nodes,
    [
      { ...edge, source_file: "demo.kt" },
      { ...edge, source_file: "other.go" },
    ],
    "/fixture",
  );
  expect(marks.filter((m) => m.kind === "definition").map((m) => m.path)).toEqual(
    nodes.map((n) => n.source_file),
  );
  expect(marks.filter((m) => m.kind === "call")).toMatchObject([
    { path: "demo.kt", confidence: "inferred" },
  ]);
});

test("a canceled waiter leaves publication intact and same-line calls retain their columns", async () => {
  const { temp, root, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const controller = new AbortController();
  const signal = new AbortController().signal;
  try {
    await NodeFSP.writeFile(
      NodePath.join(root, "entry.ts"),
      "function launch(){ runner(); runner(); }",
    );
    const query = { operation: "incomingCalls", query: "runner" } as const;
    const canceled = engine.query(root, query, controller.signal);
    expect(engine.status(root)).toMatchObject({ state: "indexing", issue: null });
    const pending = engine.query(root, query, signal);
    controller.abort();
    await expect(canceled).rejects.toThrow();
    const result = await pending;
    expect(result.status).toMatchObject({ state: "ready", files: 2, candidates: 2, issue: null });
    expect(result.evidence.map((e) => e.column)).toEqual([20, 30]);
    for (const operation of ["references", "impact", "text"] as const) {
      const snapshot = result.status.snapshot!.id;
      const first = await engine.query(
        root,
        { operation, query: "runner", snapshot, limit: 1 },
        signal,
      );
      const all = [...first.evidence];
      let cursor = first.nextCursor;
      while (cursor && all.length < 5) {
        const page = await engine.query(
          root,
          { operation, query: "runner", snapshot, limit: 1, cursor },
          signal,
        );
        all.push(...page.evidence);
        cursor = page.nextCursor;
      }
      expect(cursor).toBeNull();
      expect(all.filter((hit) => hit.path === "entry.ts").map((hit) => hit.column)).toEqual([
        20, 30,
      ]);
      if (operation === "references") expect(first.coverage).toBe("indexed-text");
    }
    await NodeFSP.writeFile(
      NodePath.join(root, "entry.ts"),
      "function launch(){ runner(); added(); }",
    );
    const stale = await engine.read(
      root,
      { path: "entry.ts", startLine: 1, snapshot: result.status.snapshot!.id },
      signal,
    );
    expect(stale.reason).toBe("snapshot");
    const updated = await engine.query(root, { ...query, query: "added" }, signal);
    expect(updated.evidence).toHaveLength(1);
    expect(
      (await engine.query(root, { ...query, snapshot: result.status.snapshot!.id }, signal)).reason,
    ).toBe("snapshot");
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("distinguishes a failed cache directory from a successful empty query", async () => {
  const { temp, root, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  const query = { operation: "text", query: "missing" } as const;
  try {
    await NodeFSP.writeFile(directory, "occupied");
    expect(await engine.query(root, query, signal)).toMatchObject({
      status: { state: "error", issue: "storage" },
      reason: "unavailable",
    });
    await NodeFSP.unlink(directory);
    await engine.action(root, "resume");
    expect(await engine.query(root, query, signal)).toMatchObject({
      status: { state: "ready", issue: null },
      reason: "empty",
    });
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("rejects HEAD changes after a hit even when its file is unchanged", async () => {
  const { temp, root, git, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  try {
    const query = { operation: "definition", query: "runner" } as const;
    const result = await engine.query(root, query, signal);
    const id = result.status.snapshot!.id;
    const dirty = snapshot.dirtyPaths;
    using check = vi.spyOn(snapshot, "dirtyPaths").mockImplementationOnce(async (...args) => {
      const paths = await dirty(...args);
      git("commit", "--allow-empty", "-qm", "new revision");
      return paths;
    });
    expect(await engine.query(root, { ...query, snapshot: id }, signal)).toMatchObject({
      reason: "snapshot",
      evidence: [],
      status: { state: "stale" },
    });
    expect(check).toHaveBeenCalledOnce();
    expect(
      await engine.read(root, { snapshot: id, path: "base.ts", startLine: 1 }, signal),
    ).toMatchObject({ reason: "snapshot", evidence: null });
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("distinguishes optional staging failure from a total deadline and ignores unrelated queues", async () => {
  const { temp, root, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  const query = { operation: "definition", query: "runner" } as const;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    vi.stubEnv("T3_READER_GRAPHIFY", NodePath.join(temp, "unused"));
    using stage = vi.spyOn(staging, "stageSources").mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
      throw new Error("Cannot stage");
    });
    engine.onboard([root]);
    await entered.promise;
    expect(await engine.query(temp, query, signal)).toMatchObject({
      reason: "pending",
      status: { state: "queued" },
    });
    expect(await engine.query(root, query, signal)).toMatchObject({
      reason: "pending",
      status: { state: "indexing", phase: "graph" },
    });
    release.resolve();
    await engine.settle();
    expect((await engine.query(root, query, signal)).status).toMatchObject({
      state: "ready",
      graph: "graphify-unavailable",
    });
    const deadline = new AbortController();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    using timer = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => (ms === 240_000 ? deadline.signal : timeout(ms)));
    stage.mockImplementationOnce(async () => {
      deadline.abort();
      throw new Error("deadline");
    });
    await engine.action(root, "rebuild");
    await engine.settle();
    expect(timer).toHaveBeenCalledWith(240_000);
    expect(await engine.query(root, query, signal)).toMatchObject({
      status: { state: "error", timedOut: true, issue: null },
      evidence: [],
    });
  } finally {
    release.resolve();
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("drops a partially inserted Graphify batch and keeps the AST usable", async () => {
  const { temp, root, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  try {
    vi.stubEnv("T3_READER_GRAPHIFY", NodePath.join(temp, "unused"));
    const marks = graphMarks(
      [
        { id: "extra", label: "partialGraph", source_file: "entry.ts", source_location: "L1" },
        { id: "ast", label: "runner", source_file: "base.ts", source_location: "L1" },
      ],
      [],
      root,
    );
    using graph = vi.spyOn(graphify, "graphifyMarks").mockResolvedValue(marks);
    const original = IndexStore.prototype.marks;
    using insert = vi.spyOn(IndexStore.prototype, "marks").mockImplementation(function (
      this: IndexStore,
      batch,
    ) {
      const items = [...batch];
      original.call(this, items);
      if (items[0]?.origin === "graphify") throw new Error("interrupted graph batch");
    });
    const query = { operation: "definition", query: "partialGraph" } as const;
    expect(await engine.query(root, query, signal)).toMatchObject({
      status: { state: "ready", graph: "graphify-unavailable" },
      evidence: [],
    });
    expect(graph).toHaveBeenCalledOnce();
    insert.mockRestore();
    await engine.action(root, "rebuild");
    await engine.settle();
    expect((await engine.query(root, query, signal)).evidence).toHaveLength(1);
    const recovered = await engine.query(root, { ...query, query: "runner" }, signal);
    expect(recovered.evidence.map((row) => row.provenance)).toEqual(["typescript-ast"]);
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("reports text fallback after an empty LSP response and stops at the cursor bound", async () => {
  const { temp, root, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  try {
    await NodeFSP.writeFile(NodePath.join(root, "entry.ts"), "runner(); ".repeat(530));
    await installFixtureServer(temp);
    const disconnected = new AbortController();
    using server = vi.spyOn(staging, "startLanguageServer").mockImplementation(async (stage) => ({
      server: "fixture",
      version: null,
      supported: ["references"],
      scope: stage.project?.scope,
      disconnected: disconnected.signal,
      navigate: async () => [],
      close: () => {
        disconnected.abort();
        return stage.close();
      },
    }));
    const query = {
      operation: "references",
      query: "runner",
      at: { path: "base.ts", line: 1, column: 17 },
    } as const;
    const first = await engine.query(root, query, signal, "allow-text");
    expect(server).toHaveBeenCalledOnce();
    expect(first).toMatchObject({
      semantic: "used",
      coverage: "indexed-text",
      fallbackReason: "no-semantic-hit",
      nextCursor: "fallback:10",
    });
    expect(
      await engine.query(
        root,
        { ...query, snapshot: first.status.snapshot!.id, cursor: "fallback:500" },
        signal,
        "allow-text",
      ),
    ).toMatchObject({ pageLimitReached: true, nextCursor: null, nextOffset: null });
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test.each(["go", "ts"])(
  "ranks %s declarations and calls above repeated text before truncating",
  async (ext) => {
    const { temp, root, git, directory } = await setup();
    const engine = new CodeIntelligence(directory);
    const signal = new AbortController().signal;
    const go = ext === "go";
    const path = go ? "server-go/cmd/alma-server/main.go" : "electron/headless/cli.test.ts";
    const source = go
      ? "package main\n" +
        "\n".repeat(70) +
        '// parseArgs() parseArgs()\nconst name = "parseArgs()"\nfunc main() {\n  parseArgs()\n  parseArgs()\n}\n' +
        "\n".repeat(250) +
        "func parseArgs() {}\n"
      : "\n".repeat(7) +
        "               parseArgs();\n" +
        "// parseArgs()\n".repeat(9) +
        "const label='parseArgs()';\n" +
        "parseArgs();\n".repeat(8);
    const ts =
      "\n".repeat(31) + "export function parseArgs(input: string): string { return input; }";
    const def = "electron/headless/cli.ts";
    vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
    vi.stubEnv("T3_READER_GO_LSP", undefined);
    vi.stubEnv("T3_READER_TREE_SITTER_PYTHON", undefined);
    try {
      for (const [file, text] of [
        [path, source],
        [def, ts],
      ] as const) {
        await NodeFSP.mkdir(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
        await NodeFSP.writeFile(NodePath.join(root, file), text);
      }
      git("add", path, def);
      engine.status(root);
      await engine.settle();
      const result = await engine.query(
        root,
        {
          operation: "symbolWiki",
          query: "parseArgs",
          at: { path, line: go ? 75 : 8, column: go ? 3 : 16 },
          symbol: { phase: "details", fileHash: digest(source) },
        },
        signal,
      );
      const hits = result.evidence;
      expect(result.symbolIssue).toBe("unresolved");
      expect(hits.every((h) => h.relation === "candidate")).toBe(true);
      expect(hits.length).toBeLessThanOrEqual(6);
      expect(new Set(hits.map((h) => [h.path, h.startLine, h.column].join(":"))).size).toBe(
        hits.length,
      );
      expect(hits[0]).toMatchObject({ path: go ? path : def, startLine: go ? 328 : 32 });
      expect(hits[1]).toMatchObject({ path, startLine: go ? 76 : 19 });
    } finally {
      vi.unstubAllEnvs();
      await engine.close();
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  },
);

test("keeps Go and TypeScript parseArgs matches unverified and prefers the selected language", async () => {
  const { temp, root, git, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  const go = "package main\nfunc main() { parseArgs() }\nfunc parseArgs() {}\n";
  const ts = "export function parseArgs(input: string): string { return input; }";
  try {
    await NodeFSP.writeFile(NodePath.join(root, "a.ts"), ts);
    await NodeFSP.writeFile(NodePath.join(root, "z.go"), go);
    git("add", "a.ts", "z.go");
    engine.status(root);
    await engine.settle();
    const inspect = (path: string, text: string, line: number, column: number) =>
      engine.query(
        root,
        {
          operation: "symbolWiki",
          query: "parseArgs",
          at: { path, line, column },
          symbol: { fileHash: digest(text), phase: "details" },
        },
        signal,
      );
    const result = await inspect("z.go", go, 2, 15);
    expect(result.symbolIssue).toBe("unresolved");
    expect(result.evidence[0]?.path).toBe("z.go");
    expect(result.evidence.every((item) => item.relation === "candidate")).toBe(true);
    expect(result.evidence.some((item) => item.path === "a.ts")).toBe(true);
    expect((await inspect("a.ts", ts, 1, 17)).wiki).toMatchObject({
      parameters: "input: string",
      returns: "string",
      definition: { path: "a.ts", startLine: 1 },
    });
  } finally {
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("resolves declarations by UTF-16 position without folding overloads, homonyms or text matches", async () => {
  const { temp, root, git, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  const path = "names.ts";
  const text =
    'const 对象 = { icon: "😀" }; class A { 查找(x: string): string; 查找(x: number): number; 查找(x: unknown) { return x; } } class B { 查找() { return 对象; } } // 查找';
  vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
  try {
    await NodeFSP.writeFile(NodePath.join(root, path), text);
    git("add", path);
    engine.status(root);
    await engine.settle();
    const inspect = (query: string, column: number, fileHash = digest(text)) =>
      engine.query(
        root,
        {
          operation: "symbolWiki",
          query,
          at: { path, line: 1, column },
          symbol: { fileHash, phase: "details" },
        },
        signal,
      );
    const columns = Array.from(text.matchAll(/查找/g), (match) => match.index + 1);
    const search = await engine.query(root, { operation: "definition", query: "查找" }, signal);
    expect(search.evidence.map((item) => item.column)).toEqual(columns.slice(0, 4));
    const results = await Promise.all(columns.map((column) => inspect("查找", column)));
    expect(results.map((result) => result.wiki?.signature)).toEqual([
      "查找(x: string): string;",
      "查找(x: number): number;",
      "查找(x: unknown)",
      "查找()",
      undefined,
    ]);
    expect(new Set(results.slice(0, 4).map((result) => result.wiki?.identity)).size).toBe(4);
    expect(results[0]).toMatchObject({
      symbolIssue: "ambiguous",
      evidence: [],
      wiki: { parameters: "x: string", returns: "string" },
    });
    expect(results[3]?.wiki?.explanation?.facts).toMatchObject([
      { kind: "returns", evidence: { name: "对象", confidence: "syntax" } },
    ]);
    expect(results[4]?.symbolIssue).toBe("unresolved");
    expect((await inspect("对象", text.indexOf("对象") + 1)).wiki?.signature).toBe(
      'const 对象 = { icon: "😀" }',
    );
    expect((await inspect("A", text.indexOf("A") + 1)).wiki?.signature).toBe("class A");
    expect((await inspect("查", columns[0]!)).symbolIssue).toBe("changed");
    expect((await inspect("查找", columns[0]!, digest("unsaved"))).symbolIssue).toBe("changed");
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("drops a symbol explanation when only its callee changes and refuses the old snapshot", async () => {
  const { temp, root, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  const input = await detailQuery(root);
  const { fileHash } = input.symbol;
  vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
  try {
    engine.status(root);
    await engine.settle();
    const first = await engine.query(
      root,
      { ...input, symbol: { fileHash, phase: "declaration" } },
      signal,
    );
    expect(first.wiki?.signature).toBe("export function launch()");
    expect(first.wiki?.explanation).toBeUndefined();
    const before = await engine.query(root, input, signal);
    const snapshot = before.status.snapshot!.id;
    expect(before.wiki?.explanation?.facts).toContainEqual(
      expect.objectContaining({
        kind: "calls",
        evidence: expect.objectContaining({ name: "runner", startLine: 2 }),
      }),
    );
    expect((await engine.query(root, input, signal)).wiki?.explanation?.key).toBe(
      before.wiki?.explanation?.key,
    );
    await NodeFSP.writeFile(
      NodePath.join(root, "base.ts"),
      "export function runner() { return 2; }\n",
    );
    const stale = await engine.query(root, input, signal);
    expect(stale.status.state).toBe("stale");
    expect(stale.wiki).toBeUndefined();
    engine.status(root);
    await engine.settle();
    expect((await engine.query(root, { ...input, snapshot }, signal)).wiki).toBeUndefined();
    const after = await engine.query(root, input, signal);
    expect(after.wiki?.definition.fileHash).toBe(before.wiki?.definition.fileHash);
    expect(after.wiki?.explanation?.key).toBeDefined();
    expect(after.wiki?.explanation?.key).not.toBe(before.wiki?.explanation?.key);
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("reports missing tools separately from project configuration and never selects a workspace command", async () => {
  const { temp, root } = await setup();
  try {
    vi.stubEnv("PATH", "");
    for (const [language, server] of Object.entries({
      typescript: "typescript-language-server",
      javascript: "typescript-language-server",
      go: "gopls",
      python: "pyright-langserver",
      java: "jdtls",
      c: "clangd",
      cpp: "clangd",
      csharp: "csharp-ls",
      rust: "rust-analyzer",
    })) {
      const setting = languageService(language, root, [])!.info.setting;
      vi.stubEnv(setting, undefined);
      expect(languageService(language, root, [])?.info).toMatchObject({
        server,
        state: "missing",
        installation: expect.stringMatching(/^https:\/\//),
      });
    }
    expect(languageService("ruby", root, [])).toBeUndefined();
    vi.stubEnv("T3_READER_TYPESCRIPT_LSP", NodePath.join(root, "entry.ts"));
    expect(languageService("typescript", root, [])?.command).toBeUndefined();
    vi.stubEnv("T3_READER_GO_LSP", process.execPath);
    expect(languageService("go", root, ["unrelated/go.mod"], "app/main.go")?.info.state).toBe(
      "incomplete",
    );
    expect(["configured", "isolated"]).toContain(
      languageService("go", root, ["app/go.mod"], "app/main.go")?.info.state,
    );
  } finally {
    vi.unstubAllEnvs();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

async function installFixtureServer(temp: string) {
  const server = NodePath.join(temp, "fixture.mjs");
  await NodeFSP.writeFile(
    server,
    String.raw`
    import { existsSync, readFileSync } from "node:fs";
    import { pathToFileURL } from "node:url";
    if (existsSync("package.json") || existsSync("link.ts") || existsSync("credentials.ts") || existsSync("fault.ts")) process.exit(1);
    const location = (path,line,character) => ({uri:pathToFileURL(path).href,range:{start:{line,character}}});
    let buffer = Buffer.alloc(0), cold = true;
    process.stdin.on("data", bytes => {
      buffer = Buffer.concat([buffer, bytes]);
      for (;;) {
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        const stop = end + 4 + Number(buffer.toString("ascii",0,end).split(": ")[1]);
        if (buffer.length < stop) return;
        const {id,method,params} = JSON.parse(buffer.toString("utf8",end+4,stop));
        buffer = buffer.subarray(stop);
        if (id === undefined) continue;
        let result = null;
        if (method === "textDocument/definition" && params.textDocument.uri.endsWith("/base.ts")) {
          const dead = JSON.stringify({jsonrpc:"2.0",method:"window/logMessage",params:{
            type:1, message:"[lspserver] [tsclient] [tsserver] Exited. Code: null. Signal: SIGABRT"
          }});
          process.stdout.write("Content-Length: "+Buffer.byteLength(dead)+"\r\n\r\n"+dead);
        }
        if (method === "initialize") result = {capabilities:{definitionProvider:true,referencesProvider:true}};
        if (method === "textDocument/definition") {
          const { files } = JSON.parse(readFileSync("tsconfig.json", "utf8"));
          if (files && params.textDocument.uri.endsWith("/large/entry.ts") && !files.includes("large/entry.ts")) process.exit(2);
          result = params.position.line === 0 ? [location("entry.ts",0,9)]
            : cold ? [] : [location("base.ts",0,16), location("../outside.ts",0,0)];
          cold = false;
        }
        if (method === "textDocument/references" && params.textDocument.uri.endsWith("/base.ts")) {
          result = [location("entry.ts",1,34),location("entry.ts",1,999),location("entry.ts",99,0)];
        }
        const body = JSON.stringify({jsonrpc:"2.0",id,result});
        process.stdout.write("Content-Length: "+Buffer.byteLength(body)+"\r\n\r\n"+body);
      }
    });
  `,
  );
  vi.stubEnv("T3_READER_TYPESCRIPT_LSP", server);
  vi.stubEnv("T3_READER_NODE", process.execPath);
}

test.each(["hit", "empty", "next", "no watch"])(
  "invalidates semantic references after saving a different tracked file (%s)",
  async (kind) => {
    const { temp, root, directory, git } = await setup();
    const engine = new CodeIntelligence(directory);
    const dependency = NodePath.join(root, "choice.ts");
    const watch =
      kind === "no watch"
        ? vi.spyOn(sourceChanges, "watchSources").mockResolvedValue(undefined)
        : undefined;
    try {
      await installFixtureServer(temp);
      await NodeFSP.writeFile(dependency, 'export { runner } from "./base";\n');
      git("add", "choice.ts");
      git("commit", "-qm", "binding");
      engine.status(root);
      await engine.settle();
      const lookup = () =>
        engine.query(
          root,
          {
            operation: "references",
            query: "runner",
            at:
              kind === "empty"
                ? { path: "entry.ts", line: 2, column: 17 }
                : { path: "base.ts", line: 1, column: 17 },
            snapshot: engine.status(root).snapshot!.id,
            offset: kind === "next" ? 1 : 0,
          },
          new AbortController().signal,
        );
      const before = await lookup();
      expect(before.semantic).toBe("used");
      expect(before.evidence).toHaveLength(kind === "empty" || kind === "next" ? 0 : 1);
      await NodeFSP.writeFile(dependency, 'export { runner } from "./next";\n');
      const after = await lookup();
      expect(after.status.state).toBe("stale");
      expect(after.coverage).toBe("unavailable");
      expect(after.evidence).toEqual([]);
      expect(after.nextOffset).toBeNull();
    } finally {
      watch?.mockRestore();
      vi.unstubAllEnvs();
      await engine.close();
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  },
);

test("publishes readiness after navigation and invalidates a completed reply on disconnect", async () => {
  const { temp, root, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  let disconnected = new AbortController();
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const start = vi
    .spyOn(languageServers, "startLanguageServer")
    .mockImplementation(async (stage) => ({
      server: "test",
      version: null,
      supported: ["definition", "references"],
      scope: undefined,
      disconnected: disconnected.signal,
      navigate: async (method) => {
        if (method === "definition") {
          arrived.resolve();
          await release.promise;
          return [{ path: "base.ts", line: 1, column: 17, name: "runner" }];
        }
        return [];
      },
      close: stage.close,
    }));
  try {
    await installFixtureServer(temp);
    engine.status(root);
    await engine.settle();
    const input = {
      includeRevision: true,
      ...(await detailQuery(root)),
      query: "runner",
      at: { path: "entry.ts", line: 2, column: 35 },
    };
    const pending = engine.query(root, input, signal);
    await Promise.race([
      arrived.promise,
      pending.then(() => {
        throw new Error("navigation skipped");
      }),
    ]);
    const opening = engine.status(root);
    release.resolve();
    const ready = await pending;
    expect(ready.service?.state).toBe("ready");
    expect(opening.lspServer).toBeNull();
    expect(opening.languages[0]?.service?.state).toBe("configured");

    // A delayed exit from the first server must not clear its replacement on the same snapshot.
    const retired = disconnected;
    disconnected = new AbortController();
    await engine.action(root, "pause");
    await engine.action(root, "resume");
    await engine.settle();
    const replacement = await engine.query(root, input, signal);
    expect(replacement.status.snapshot?.id).toBe(ready.status.snapshot?.id);
    expect(replacement.status.lspRevision).toBeGreaterThan(ready.status.lspRevision!);
    retired.abort();
    expect(engine.status(root).lspServer).toBe("test");

    const original = snapshotFiles.revisionLookup;
    using _verify = vi
      .spyOn(snapshotFiles, "revisionLookup")
      .mockImplementationOnce(async (...args) => {
        disconnected.abort();
        return original(...args);
      });
    const late = await engine.query(root, input, signal);
    expect(late.semantic).toBe("unavailable");
    expect(late.wiki).toBeUndefined();
    expect(late.evidence.every((x) => x.relation === "candidate")).toBe(true);
    expect(engine.status(root).lspServer).toBeNull();
    expect(engine.status(root).languages[0]?.service?.state).toBe("failed");
    await engine.action(root, "resume");
    await engine.settle();
    expect(engine.status(root).languages[0]?.service?.state).toBe("failed");
  } finally {
    release.resolve();
    start.mockRestore();
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("reports a terminated tsserver instead of accepting the surviving adapter's empty reply", async () => {
  const { temp, root, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  try {
    await installFixtureServer(temp);
    engine.status(root);
    await engine.settle();
    const result = await engine.query(
      root,
      {
        operation: "symbolWiki",
        query: "runner",
        at: { path: "base.ts", line: 1, column: 17 },
        symbol: {
          phase: "details",
          fileHash: digest(await NodeFSP.readFile(NodePath.join(root, "base.ts"))),
        },
      },
      new AbortController().signal,
    );
    expect(result.service?.state).toBe("failed");
    expect(result.status.lspServer).toBeNull();
    expect(result.semantic).toBe("unavailable");
    expect(result.wiki?.definition.provenance).toBe("typescript-ast");
    expect(result.evidence.every((item) => item.relation === "candidate")).toBe(true);
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("limits large TS projects, retains the originating scope across navigation and switches it on the next query", async () => {
  const { temp, root, directory, git } = await setup();
  const engine = new CodeIntelligence(directory);
  try {
    await installFixtureServer(temp);
    await NodeFSP.mkdir(NodePath.join(root, "large"));
    await NodeFSP.copyFile(NodePath.join(root, "entry.ts"), NodePath.join(root, "large/entry.ts"));
    git("add", "large/entry.ts");
    engine.status(root);
    await engine.settle();
    // Simulate only the staged byte count. Avoid allocating a large project in the test runner.
    const sources = IndexStore.prototype.sources;
    using _size = vi.spyOn(IndexStore.prototype, "sources").mockImplementation(function* (
      this: IndexStore,
    ) {
      for (const file of sources.call(this))
        yield file.path === "large/entry.ts" ? { ...file, bytes: 20 * 1024 * 1024 } : file;
    });
    const query = async (path: string) =>
      engine.query(
        root,
        {
          operation: "symbolWiki",
          query: "runner",
          at: { path, line: 2, column: 35 },
          symbol: {
            phase: "details",
            fileHash: digest(await NodeFSP.readFile(NodePath.join(root, path))),
          },
        },
        new AbortController().signal,
      );
    const initial = await query("entry.ts");
    expect(initial.semanticScope).toBe("./*");
    expect(initial.wiki?.position.path).toBe("base.ts");
    const next = await query("large/entry.ts");
    expect(next.semanticScope).toBe("large/entry.ts");
    expect(next.wiki?.position.path).toBe("base.ts");
    expect(next.evidence[0]?.confidence).toBe("semantic");
    expect((await query("entry.ts")).semanticScope).toBe("./*");
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("resolves a cold TypeScript call by definition and drops invalid language-server locations", async () => {
  const { temp, root, directory, git } = await setup();
  const engine = new CodeIntelligence(directory);
  const source = await NodeFSP.readFile(NodePath.join(root, "entry.ts"), "utf8");
  const broken = NodePath.join(temp, "broken");
  git("worktree", "add", "-q", "--detach", broken);
  await NodeFSP.writeFile(NodePath.join(broken, "fault.ts"), "export const fault = true;");
  git("-C", broken, "add", "fault.ts");
  const saved = "export function runner() { return 5; }\n";
  await NodeFSP.writeFile(NodePath.join(root, "base.ts"), saved);
  await installFixtureServer(temp);
  try {
    engine.onboard([broken, root]);
    await engine.settle();
    const query = (workspace: string) =>
      engine.query(
        workspace,
        {
          operation: "symbolWiki",
          query: "runner",
          at: { path: "entry.ts", line: 2, column: 35 },
          symbol: { phase: "details", fileHash: digest(source) },
          includeRevision: true,
        },
        new AbortController().signal,
      );
    expect((await query(broken)).service?.state).toBe("failed");
    const result = await query(root);
    expect(result.service?.state).toBe("ready");
    expect(result.wiki?.definition.dirtyHash).toBe("sha256:" + digest(saved));
    expect(result.wiki?.position).toEqual({ path: "base.ts", line: 1, column: 17 });
    expect(result.evidence).toMatchObject([
      {
        path: "entry.ts",
        startLine: 2,
        column: 35,
        confidence: "semantic",
        relation: "references",
      },
    ]);
    const references = await engine.query(
      root,
      { operation: "references", query: "runner", at: result.wiki!.position },
      new AbortController().signal,
    );
    expect(references.evidence).toMatchObject([
      { path: "entry.ts", startLine: 2, column: 35, provenance: "lsp" },
    ]);
    // A server may only echo the import when its source cannot be resolved.
    const binding = await engine.query(
      root,
      {
        operation: "symbolWiki",
        query: "runner",
        at: { path: "entry.ts", line: 1, column: 10 },
        symbol: { phase: "details", fileHash: digest(source) },
      },
      new AbortController().signal,
    );
    expect(binding.wiki).toBeUndefined();
    expect(binding.symbolIssue).toBe("unresolved");
    expect(binding.evidence.every((item) => item.relation === "candidate")).toBe(true);
    const paused = await engine.action(root, "pause");
    expect(paused.lspServer).toBeNull();
    expect(paused.languages.some((language) => language.lsp === "available")).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

async function detailQuery(root: string) {
  const fileHash = digest(await NodeFSP.readFile(NodePath.join(root, "entry.ts")));
  return {
    operation: "symbolWiki",
    query: "launch",
    at: { path: "entry.ts", line: 2, column: 17 },
    symbol: { fileHash, phase: "details" },
  } as const;
}

test.each(["in progress", "completed", "cancelled", "edited"])(
  "rechecks a symbol when a periodic refresh starts during lookup (%s)",
  async (scenario) => {
    const { temp, root, directory } = await setup();
    const engine = new CodeIntelligence(directory);
    vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
    try {
      engine.status(root);
      await engine.settle();
      const input = await detailQuery(root);
      const status = engine.status(root);
      const snapshot = status.snapshot!.id;
      if (scenario === "edited")
        await NodeFSP.appendFile(NodePath.join(root, "base.ts"), "// edit");
      const inspect = snapshotFiles.inspectSource;
      using read = vi.spyOn(snapshotFiles, "inspectSource");
      if (scenario === "completed")
        read.mockImplementationOnce(async (...args) => {
          const source = await inspect(...args);
          await engine.settle();
          return source;
        });
      const controller = new AbortController();
      const pending = engine.query(root, { ...input, snapshot }, controller.signal);
      using _clock = vi.spyOn(Date, "now").mockReturnValue(status.checkedAt! + 21_000);
      expect(engine.status(root).state).toBe("indexing");
      if (scenario === "cancelled") {
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        return;
      }
      const result = await pending;
      expect(result.status.state).toBe("ready");
      if (scenario === "edited") {
        expect(result.status.snapshot?.id).not.toBe(snapshot);
        expect(result.wiki).toBeUndefined();
      } else {
        expect(result.status.snapshot?.id).toBe(snapshot);
        expect(result.wiki?.definition.name).toBe("launch");
      }
    } finally {
      vi.unstubAllEnvs();
      await engine.close();
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  },
);

test("binds chat to the saved definition, including staged edits and changes after opening", async () => {
  const { temp, root, directory, git } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
  try {
    const inspect = async () => {
      await engine.action(root, "resume");
      await engine.settle();
      const input = await detailQuery(root);
      return engine.query(root, { ...input, includeRevision: true }, signal);
    };
    const clean = await inspect();
    expect(clean.wiki?.definition.dirtyHash).toBeNull();
    const path = NodePath.join(root, "entry.ts");
    const text = (await NodeFSP.readFile(path, "utf8")).replace("runner();", "runner() + 1;");
    await NodeFSP.writeFile(path, text);
    const saved = await inspect();
    expect(saved.wiki?.definition.dirtyHash).toBe("sha256:" + digest(text));
    git("add", "entry.ts");
    const staged = await inspect();
    expect(staged.wiki?.definition.dirtyHash).toBe(saved.wiki?.definition.dirtyHash);
    expect(staged.status.snapshot?.commit).toBe(clean.status.snapshot?.commit);
    // The search may arrive just as the unchanged snapshot is due for its periodic refresh.
    using _time = vi.spyOn(Date, "now").mockReturnValue(staged.status.checkedAt! + 21_000);
    const search = await engine.query(
      root,
      {
        operation: "text",
        query: "runner",
        snapshot: staged.status.snapshot!.id,
        includeRevision: true,
      },
      signal,
    );
    expect(search.status.state).toBe("ready");
    expect(search.evidence.find((item) => item.path === "base.ts")?.dirtyHash).toBeNull();
    expect(search.evidence.find((item) => item.path === "entry.ts")?.dirtyHash).toBe(
      staged.wiki?.definition.dirtyHash,
    );
    const input = await detailQuery(root);
    await NodeFSP.appendFile(path, "// edited again\n");
    const changed = await engine.query(
      root,
      {
        ...input,
        snapshot: staged.status.snapshot!.id,
        includeRevision: true,
      },
      signal,
    );
    expect(changed.wiki).toBeUndefined();
    expect(changed.status.state).toBe("stale");
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test.each([
  "index removal",
  "ignored dependency",
  "new commit",
  "config change",
  "atomic replacement",
  "deleted dependency",
  "renamed dependency",
])("refuses a previously verified explanation after %s", async (change) => {
  const { temp, root, directory, git } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
  try {
    const input = await detailQuery(root);
    engine.status(root);
    await engine.settle();
    const before = await engine.query(root, input, signal);
    expect(before.wiki?.explanation).toBeDefined();
    switch (change) {
      case "index removal":
        git("rm", "--cached", "base.ts");
        break;
      case "ignored dependency":
        await NodeFSP.appendFile(NodePath.join(root, ".git/info/exclude"), "\nbase.ts\n");
        break;
      case "new commit":
        git("commit", "--allow-empty", "-qm", "same contents");
        break;
      case "config change":
        await NodeFSP.writeFile(NodePath.join(root, "package.json"), '{"type":"module"}');
        break;
      case "deleted dependency":
        await NodeFSP.unlink(NodePath.join(root, "base.ts"));
        break;
      case "renamed dependency":
        await NodeFSP.rename(NodePath.join(root, "base.ts"), NodePath.join(root, "renamed.ts"));
        break;
      case "atomic replacement":
        await NodeFSP.rename(NodePath.join(root, "untracked.ts"), NodePath.join(root, "base.ts"));
        break;
    }
    const after = await engine.query(root, input, signal);
    expect(after.status.state).toBe("stale");
    expect(after.wiki).toBeUndefined();
    expect(after.evidence).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("falls back to a full fingerprint check without change notifications, including a same-size hidden edit", async () => {
  const { temp, root, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  const observer = vi.spyOn(sourceChanges, "watchSources").mockResolvedValue(undefined);
  const scan = vi.spyOn(snapshotFiles, "unchangedSources");
  vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
  try {
    const input = await detailQuery(root);
    engine.status(root);
    await engine.settle();
    const before = await engine.query(root, input, signal);
    expect(before.wiki?.explanation).toBeDefined();
    const callee = NodePath.join(root, "base.ts");
    const original = await NodeFSP.stat(callee);
    await NodeFSP.writeFile(callee, "export function runner() { return 2; }\n");
    await NodeFSP.utimes(callee, original.atime, original.mtime);
    const after = await engine.query(root, input, signal);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(after.status.state).toBe("stale");
    expect(after.wiki).toBeUndefined();
  } finally {
    observer.mockRestore();
    scan.mockRestore();
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test.runIf(sourceChanges.canWatchSources)(
  "bounds watcher cost and recovers after a transient registration failure without trusting a gap",
  async () => {
    const { temp, root, directory, git } = await setup();
    const engine = new CodeIntelligence(directory);
    const signal = new AbortController().signal;
    using clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    using watch = vi.spyOn(sourceChanges, "watchSources").mockResolvedValueOnce(undefined);
    using scan = vi.spyOn(snapshotFiles, "unchangedSources");
    vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
    try {
      const input = await detailQuery(root);
      engine.status(root);
      await engine.settle();
      expect((await engine.query(root, input, signal)).wiki).toBeDefined();
      expect((await engine.query(root, input, signal)).wiki).toBeDefined();
      expect(watch).toHaveBeenCalledTimes(1);
      expect(scan).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(1_010_000);
      expect((await engine.query(root, input, signal)).wiki).toBeDefined();
      expect(watch).toHaveBeenCalledTimes(2);
      await engine.action(root, "pause");
      expect(watch.mock.calls[1]![3].aborted).toBe(true);

      for (let i = 0; i < 1024; i++) {
        await NodeFSP.writeFile(NodePath.join(root, i + ".go"), "package main\n");
      }
      git("add", ".");
      await engine.action(root, "resume");
      await engine.settle();
      expect((await engine.query(root, input, signal)).wiki).toBeDefined();
      expect(watch).toHaveBeenCalledTimes(2);
      await NodeFSP.writeFile(NodePath.join(root, "0.go"), "package test\n");
      expect((await engine.query(root, input, signal)).status.state).toBe("stale");
    } finally {
      vi.unstubAllEnvs();
      await engine.close();
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  },
);

test.runIf(sourceChanges.canWatchSources)(
  "shares one verification across concurrent readers and rechecks a change during a hit",
  async () => {
    const { temp, root, directory } = await setup();
    const engine = new CodeIntelligence(directory);
    const signal = new AbortController().signal;
    const paths = vi.spyOn(IndexStore.prototype, "paths");
    const watch = vi.spyOn(sourceChanges, "watchSources");
    const membership = snapshotFiles.symbolMembership;
    const scope = vi.spyOn(snapshotFiles, "symbolMembership");
    vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
    try {
      const input = await detailQuery(root);
      engine.status(root);
      await engine.settle();
      paths.mockClear();
      const results = await Promise.all(
        Array.from({ length: 4 }, () => engine.query(root, input, signal)),
      );
      expect(results.every((r) => r.wiki?.explanation)).toBe(true);
      expect(new Set(results.map((r) => r.wiki?.explanation?.key)).size).toBe(1);
      expect(watch).toHaveBeenCalledTimes(1);
      const registration = watch.mock.calls[0]![3];
      if (!scope.mock.calls.length) {
        expect(paths.mock.calls.length).toBeGreaterThan(1);
        return;
      }
      await engine.query(root, input, signal);
      expect(paths).toHaveBeenCalledTimes(1);
      scope.mockImplementationOnce(async (...args) => {
        const result = await membership(...args);
        await NodeFSP.writeFile(
          NodePath.join(root, "base.ts"),
          "export function runner() { return 7; }\n",
        );
        return result;
      });
      const after = await engine.query(root, input, signal);
      expect(after.wiki).toBeUndefined();
      expect(after.status.state).toBe("stale");
      expect(registration.aborted).toBe(true);
    } finally {
      watch.mockRestore();
      paths.mockRestore();
      scope.mockRestore();
      vi.unstubAllEnvs();
      await engine.close();
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  },
);

test("isolates concurrent same-name queries across linked worktrees and discards a paused generation", async () => {
  const { temp, root, directory, git } = await setup();
  const engine = new CodeIntelligence(directory);
  const other = NodePath.join(temp, "linked");
  const signal = new AbortController().signal;
  vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
  try {
    git("worktree", "add", "-q", "--detach", other);
    const input = await detailQuery(root);
    engine.onboard([root, other]);
    await engine.settle();
    const [one, two] = await Promise.all(
      [root, other].map((path) => engine.query(path, input, signal)),
    );
    expect(one?.wiki?.explanation).toBeDefined();
    expect(two?.wiki?.explanation).toBeDefined();
    expect(one?.wiki?.identity).not.toBe(two?.wiki?.identity);
    expect(one?.wiki?.explanation?.key).not.toBe(two?.wiki?.explanation?.key);
    await engine.action(other, "pause");
    expect((await engine.query(other, input, signal)).wiki).toBeUndefined();
    await NodeFSP.writeFile(
      NodePath.join(other, "base.ts"),
      "export function runner() { return 8; }\n",
    );
    await engine.action(other, "resume");
    await engine.settle();
    const resumed = await engine.query(other, input, signal);
    expect(resumed.wiki?.explanation?.key).toBeDefined();
    expect(resumed.wiki?.explanation?.key).not.toBe(two?.wiki?.explanation?.key);
    expect((await engine.query(root, input, signal)).wiki?.identity).toBe(one?.wiki?.identity);
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("resolves Go declarations, extracts TS class members, and ranks production callers above tests", async () => {
  const { temp, root, git, directory } = await setup();
  const engine = new CodeIntelligence(directory);
  const signal = new AbortController().signal;
  vi.stubEnv("T3_READER_TYPESCRIPT_LSP", undefined);
  vi.stubEnv("T3_READER_GO_LSP", undefined);
  vi.stubEnv("T3_READER_TREE_SITTER_PYTHON", undefined);
  const go =
    '// isTruthyEnv checks truthy flags.\nfunc isTruthyEnv(v string) bool {\n  return strings.TrimSpace(v) == "1"\n}\n';
  const tsClass =
    "/** Manages sleeping sessions. */\nexport class HerdrSleep {\n  sleep(id: string): boolean { return Boolean(id); }\n  wake(id: string): void {}\n}\n";
  const prodCaller =
    "import { HerdrSleep } from './sleep';\nexport function run() { return new HerdrSleep(); }\n";
  const testCaller =
    "import { HerdrSleep } from './sleep';\nnew HerdrSleep();\nnew HerdrSleep();\nnew HerdrSleep();\nnew HerdrSleep();\nnew HerdrSleep();\nnew HerdrSleep();\n";
  try {
    await NodeFSP.writeFile(NodePath.join(root, "main.go"), go);
    await NodeFSP.writeFile(NodePath.join(root, "sleep.ts"), tsClass);
    await NodeFSP.writeFile(NodePath.join(root, "runtime.ts"), prodCaller);
    await NodeFSP.writeFile(NodePath.join(root, "sleep.test.ts"), testCaller);
    git("add", "main.go", "sleep.ts", "runtime.ts", "sleep.test.ts");
    engine.status(root);
    await engine.settle();

    const goWiki = await engine.query(
      root,
      {
        operation: "symbolWiki",
        query: "isTruthyEnv",
        at: { path: "main.go", line: 2, column: 6 },
        symbol: { fileHash: digest(go), phase: "details" },
      },
      signal,
    );
    expect(goWiki.wiki).toMatchObject({
      parameters: "v string",
      returns: "bool",
      definition: { path: "main.go", startLine: 2, endLine: 4 },
    });
    expect(goWiki.wiki?.explanation?.facts.some((f) => f.kind === "documentation")).toBe(true);
    expect(goWiki.wiki?.explanation?.facts.some((f) => f.kind === "calls")).toBe(true);

    const classWiki = await engine.query(
      root,
      {
        operation: "symbolWiki",
        query: "HerdrSleep",
        at: { path: "sleep.ts", line: 2, column: 14 },
        symbol: { fileHash: digest(tsClass), phase: "details" },
      },
      signal,
    );
    expect(classWiki.wiki?.explanation?.facts.some((f) => f.kind === "member")).toBe(true);
    expect(classWiki.evidence[0]?.path).toBe("runtime.ts");
  } finally {
    vi.unstubAllEnvs();
    await engine.close();
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});
