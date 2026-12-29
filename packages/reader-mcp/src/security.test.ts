/* oxlint-disable effecttsgo/node-builtin-import -- standalone Node MCP server without Effect runtime */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { it, expect } from "vite-plus/test";
import { fixture, page } from "./fixture.test-helper.ts";
import { callReaderTool } from "./handlers.ts";
import { ReaderSqliteStore } from "./sqliteStore.ts";
import { ReaderWorkspace } from "./workspace.ts";
import { readerTools } from "./tools.ts";
const proposedBy = { thread: "thread", model: "model", branch: "main", rev: "f".repeat(40) };
const proposal = {
  targetNodeId: "published",
  patch: [{ op: "replace", path: "/summary", value: "new" }],
  rationale: "Update summary",
  proposedBy,
};
const code = { type: "code", path: "index.ts", range: [1, 1] };
it("validates paths and revisions before committing any part of a batch", () => {
  using f = fixture();
  NodeFS.symlinkSync(f.dir, NodePath.join(f.repo, "escape"));
  NodeFS.symlinkSync(NodePath.join(f.repo, ".git"), NodePath.join(f.repo, "metadata"));
  for (const a of [
    ...["../file", "/tmp/file", "escape/model", "metadata/config", ".git/config", "a\0b"].map(
      (path) => ({ ...code, path }),
    ),
    ...["--upload-pack", "HEAD", "1234", "a..b", "x;echo"].map((rev) => ({ ...code, rev })),
  ]) {
    expect(() =>
      callReaderTool(f.ctx, "reader_check_anchors", { anchors: [code, a], register: true }),
    ).toThrow();
    expect(() =>
      callReaderTool(f.ctx, "reader_propose_update", { ...proposal, evidence: [a] }),
    ).toThrow();
    expect(() =>
      callReaderTool(f.ctx, "reader_submit_wiki_draft", {
        pages: [page, { ...page, id: "bad", anchors: [a] }],
      }),
    ).toThrow();
  }
  expect(() =>
    callReaderTool(f.ctx, "reader_propose_update", {
      ...proposal,
      evidence: [],
      proposedBy: { ...proposedBy, rev: "HEAD" },
    }),
  ).toThrow();
  expect(() =>
    callReaderTool(f.ctx, "reader_propose_update", {
      ...proposal,
      evidence: [],
      patch: [{ op: "remove", path: "/__proto__" }],
    }),
  ).toThrow();
  expect(f.store.listAnchors(f.ctx.workspace.repoRoot)).toEqual([]);
  expect(f.store.listProposals(f.ctx.workspace.repoRoot)).toEqual([]);
  expect(f.store.listDrafts(f.ctx.workspace.repoRoot)).toEqual([]);
});
it("批量提交不能借别名覆盖待复核草稿，也不能伪造审校结果", () => {
  using f = fixture();
  const root = f.ctx.workspace.repoRoot;
  callReaderTool(f.ctx, "reader_submit_wiki_draft", { pages: [page] });
  const blocked = {
    ...f.store.listDrafts(root)[0]!,
    audit: {
      rounds: 3,
      revisions: 2,
      attempts: 3,
      issues: [{ key: page.id, reason: "遗漏前置条件", scope: "group" as const }],
    },
  };
  expect(
    f.store.saveDraft(root, blocked, { passed: false, violations: [], rules: [] })
      .needsManualAttention,
  ).toBe(true);
  for (const replacement of [
    page,
    { ...page, id: "alias", aliases: [page.id] },
    { ...page, id: "forged", audit: { issues: [] } },
  ]) {
    expect(() =>
      callReaderTool(f.ctx, "reader_submit_wiki_draft", {
        pages: [{ ...page, id: "other" }, replacement],
      }),
    ).toThrow("待复核");
    expect(f.store.listDrafts(root)).toEqual([blocked]);
  }
});
it("stages proposals and failed revisions without changing a confirmed file", () => {
  using f = fixture();
  const before = NodeFS.readFileSync(f.modelFile);
  expect(
    callReaderTool(f.ctx, "reader_propose_update", { ...proposal, evidence: [code] }),
  ).toMatchObject({ status: "pending", targetNodeStatus: "confirmed" });
  for (const p of [
    { ...page, id: "published" },
    { ...page, status: "confirmed" },
  ])
    expect(() => callReaderTool(f.ctx, "reader_submit_wiki_draft", { pages: [p] })).toThrow();
  for (let count = 1; count <= 3; count++) {
    const result = callReaderTool(f.ctx, "reader_submit_wiki_draft", {
      pages: [{ ...page, anchors: [{ ...code, path: "absent", status: "exact" }] }],
    });
    expect(result).toMatchObject({
      passed: false,
      needsManualAttention: count > 2,
      pages: [{ revisionCount: count }],
      items: expect.arrayContaining([expect.objectContaining({ rule: "Q3" })]),
    });
  }
  expect(NodeFS.readFileSync(f.modelFile)).toEqual(before);
  const ctx = { ...f.ctx, permissionMode: "read-only" } as const;
  for (const [tool, args] of [
    ["reader_propose_update", { ...proposal, evidence: [] }],
    ["reader_submit_wiki_draft", { pages: [page] }],
    ["reader_check_anchors", { anchors: [code], register: true }],
  ] as const)
    expect(() => callReaderTool(ctx, tool, args)).toThrow("permission");
  expect(callReaderTool(ctx, "reader_check_anchors", { anchors: [code] })).toMatchObject({
    registered: false,
    items: [{ status: "exact" }],
  });
});
it("rejects live userdata and isolates model prose, drafts and response budgets", () => {
  expect(
    () => new ReaderSqliteStore({ homeDir: NodePath.join(NodeOS.homedir(), ".t3/userdata") }),
  ).toThrow("userdata");
  expect(
    () =>
      new ReaderSqliteStore({ homeDir: NodePath.join(NodeOS.homedir(), ".t3/userdata/reader") }),
  ).toThrow("userdata");
  using f = fixture();
  for (const tool of readerTools("workspace-write"))
    expect(Buffer.byteLength(JSON.stringify(tool.inputSchema))).toBeLessThan(4096);
  NodeFS.writeFileSync(
    f.modelFile,
    JSON.stringify([
      { ...page, id: "secret-draft" },
      { ...page, status: "confirmed", summary: "文<&".repeat(4000) },
    ]),
  );
  const limited = callReaderTool(f.ctx, "reader_get_model", {}) as { nextCursor: string };
  expect(
    Buffer.byteLength(
      JSON.stringify({ content: [{ type: "text", text: JSON.stringify(limited) }] }),
    ),
  ).toBeLessThanOrEqual(8000);
  expect(limited.nextCursor).toBeTruthy();
  expect(JSON.stringify(limited)).toContain("untrusted repository data");
  expect(JSON.stringify(limited)).not.toContain("secret-draft");
  expect(
    callReaderTool(f.ctx, "reader_get_model", { nodeId: "secret-draft", includeDrafts: true }),
  ).toMatchObject({ items: [{ status: "draft" }] });
  expect(
    JSON.stringify(callReaderTool({ ...f.ctx, trustedRepo: false }, "reader_get_model", {})),
  ).not.toContain("文");
});

it("uses an external model directory and resolves renamed, changed and missing code", () => {
  using f = fixture();
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", ["-C", f.repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init");
  git("add", "index.ts");
  git(
    "-c",
    "user.name=Reader",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "initial",
  );
  const rev = git("rev-parse", "HEAD");
  const external = NodePath.join(f.dir, "model");
  NodeFS.renameSync(f.readerDir, external);
  const ctx = { ...f.ctx, workspace: new ReaderWorkspace(f.repo, external) };
  expect(callReaderTool(ctx, "reader_get_model", {})).toMatchObject({
    items: [{ id: "published" }],
  });
  const source = { ...code, rev, sym: "value" };
  git("mv", "index.ts", "renamed.ts");
  expect(ctx.workspace.resolve(source).resolution).toMatchObject({
    status: "moved",
    resolvedPath: "renamed.ts",
  });
  git("mv", "renamed.ts", "index.ts");
  NodeFS.writeFileSync(NodePath.join(f.repo, "index.ts"), "const value = 2;\n");
  expect(ctx.workspace.resolve(source).resolution.status).toBe("changed");
  expect(ctx.workspace.resolve({ ...source, rev: "f".repeat(40) }).resolution.status).toBe("lost");
  expect(ctx.workspace.resolve({ ...source, path: "absent.ts" }).resolution.status).toBe("lost");
  expect(NodeFS.existsSync(f.readerDir)).toBe(false);
});
