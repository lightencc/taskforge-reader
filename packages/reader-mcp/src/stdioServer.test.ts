/* oxlint-disable effecttsgo/node-builtin-import -- standalone Node MCP server without Effect runtime */
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";
import { it, expect } from "vite-plus/test";
import { fixture, page } from "./fixture.test-helper.ts";
import { ReaderJobRunner } from "./jobRunner.ts";
it("negotiates stdio MCP and executes all five tools against the shared store", async () => {
  using f = fixture();
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", ["-C", f.repo, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init");
  git("add", ".");
  git(
    "-c",
    "user.name=Reader",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "fixture",
  );
  const rev = git("rev-parse", "HEAD");
  const job = new ReaderJobRunner(f.store).startJob({
    projectId: "p",
    repoRoot: f.ctx.workspace.repoRoot,
    kind: "projection",
    executors: { projection: () => {} },
  });
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      NodeURL.fileURLToPath(new URL("./cli.ts", import.meta.url)),
      "--repo",
      f.repo,
      "--reader-dir",
      f.readerDir,
      "--permission-mode",
      "workspace-write",
    ],
    { env: { ...process.env, TASKFORGE_READER_HOME: f.homeDir }, stdio: ["pipe", "pipe", "pipe"] },
  );
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const lines = NodeReadline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let next = 0;
  async function rpc(method: string, params: object = {}) {
    const id = ++next;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    const line = await lines.next();
    expect(line.done).toBe(false);
    const response = JSON.parse(line.value!);
    expect(response).toMatchObject({ jsonrpc: "2.0", id });
    expect(response.error).toBeUndefined();
    return response.result;
  }
  async function call(name: string, args: object) {
    const result = await rpc("tools/call", { name, arguments: args });
    expect(result.isError).toBeFalsy();
    return JSON.parse(result.content[0].text);
  }
  try {
    expect(
      await rpc("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      }),
    ).toMatchObject({ capabilities: { tools: {} } });
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
    );
    expect(await rpc("ping")).toEqual({});
    expect((await rpc("tools/list")).tools).toHaveLength(5);
    expect(await call("reader_get_model", {})).toMatchObject({ items: [{ id: "published" }] });
    const anchor = { path: "index.ts", range: [1, 1], rev };
    expect(await call("reader_check_anchors", { anchors: [anchor], register: true })).toMatchObject(
      { items: [{ status: "exact" }] },
    );
    expect(
      await call("reader_propose_update", {
        patch: [{ op: "add", path: "/summary", value: "updated" }],
        rationale: "update",
        evidence: [anchor],
        proposedBy: { model: "model", thread: "thread", branch: "main", rev },
      }),
    ).toMatchObject({ status: "pending" });
    expect(await call("reader_get_job", { projectId: "p" })).toMatchObject({
      jobId: job.jobId,
      phase: "done",
    });
    expect(await call("reader_submit_wiki_draft", { pages: [page] })).toMatchObject({
      pages: [{ nodeId: page.id, revisionCount: 1 }],
    });
  } finally {
    child.stdin.end();
    expect(await exit).toBe(0);
  }
});
