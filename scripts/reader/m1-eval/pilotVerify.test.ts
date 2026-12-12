/* oxlint-disable effecttsgo/node-builtin-import -- standalone fixture test */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { initReader } from "@taskforge-reader/analyzer";
import { hashNormalizedSnippet, stringifyReaderYaml } from "@taskforge-reader/core";
import { afterEach, expect, it } from "vite-plus/test";
import { verifyJobProgressOnRepo, verifyMcpSecurityOnRepo } from "./pilotVerify.ts";

const temps: string[] = [];

afterEach(() => {
  while (temps.length) NodeFS.rmSync(temps.pop()!, { recursive: true, force: true });
});

function git(cwd: string, args: string[]) {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    shell: false,
  }).trim();
}

function safeTempRoot() {
  const candidate = NodeOS.tmpdir();
  const live = NodePath.join(NodeOS.homedir(), ".t3", "userdata");
  const rel = NodePath.relative(live.toLowerCase(), NodePath.resolve(candidate).toLowerCase());
  const overlapsLive =
    !rel || (!rel.startsWith(".." + NodePath.sep) && rel !== ".." && !NodePath.isAbsolute(rel));
  return overlapsLive ? "/tmp" : candidate;
}

it("verifies M1-6 job progress and M1-5 MCP security end-to-end on a read-only repo", async () => {
  const tmp = NodeFS.mkdtempSync(NodePath.join(safeTempRoot(), "reader-pilot-verify-"));
  temps.push(tmp);
  const repo = NodePath.join(tmp, "repo");
  const readerDir = NodePath.join(tmp, "reader");
  const homeJobs = NodePath.join(tmp, "home-jobs");
  const homeSec = NodePath.join(tmp, "home-sec");
  NodeFS.mkdirSync(NodePath.join(repo, "src"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(repo, "package.json"), JSON.stringify({ name: "demo" }));
  NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# Demo\n");
  NodeFS.writeFileSync(
    NodePath.join(repo, "src/index.ts"),
    "export function run() { return 1; }\n",
  );
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.name", "Test"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "init"]);
  const firstCommit = git(repo, ["rev-parse", "HEAD"]);
  NodeFS.writeFileSync(
    NodePath.join(repo, "src/index.ts"),
    "export function run() { return 2; }\n",
  );
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "update"]);
  const head = git(repo, ["rev-parse", "HEAD"]);

  initReader({ repoRoot: repo, readerDir, readOnlyRepo: true });
  NodeFS.mkdirSync(NodePath.join(readerDir, "intent"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(readerDir, "intent", "inv.demo.yaml"),
    stringifyReaderYaml({
      schemaVersion: 1,
      id: "inv.demo",
      aliases: [],
      kind: "invariant",
      layer: "L1",
      title: "Demo invariant",
      summary: "Confirmed invariant",
      status: "confirmed",
      provenance: { author: "human", atRevision: { commit: head, dirtyHash: null } },
      anchors: [
        {
          type: "code",
          path: "src/index.ts",
          range: [1, 1],
          rev: { commit: head, dirtyHash: null },
          snippet: "export function run() { return 2; }",
          snippetHash: hashNormalizedSnippet("export function run() { return 2; }", "ts"),
        },
      ],
      refs: {},
      body: { statement: "run returns 2", scope: ["src/index.ts"] },
    }),
  );

  const jobReport = await verifyJobProgressOnRepo({
    repoRoot: repo,
    readerDir,
    homeDir: homeJobs,
    sinceCommit: firstCommit,
  });
  expect(jobReport.passed).toBe(true);
  expect(jobReport.maxStagePushLatencyMs).toBeLessThan(1000);
  expect(jobReport.failureRetry.skippedCompleted).toBe(true);
  expect(jobReport.cancel.noSubsequentStarted).toBe(true);
  expect(jobReport.reconnect.recovered).toBe(true);
  expect(jobReport.restartRecovery.passed).toBe(true);

  const secReport = verifyMcpSecurityOnRepo({
    repoRoot: repo,
    readerDir,
    homeDir: homeSec,
  });
  expect(secReport.passed).toBe(true);
  expect(secReport.checks.every((c) => c.passed)).toBe(true);
  expect(git(repo, ["status", "--porcelain"])).toBe("");
});
