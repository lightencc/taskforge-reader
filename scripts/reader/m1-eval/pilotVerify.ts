/* oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- standalone Node verification runner wiring analyzer and MCP packages */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { analyzeRepository } from "@taskforge-reader/analyzer";
import {
  extractLines,
  hashNormalizedSnippet,
  type AnchorRevision,
  type ReaderJobSnapshot,
} from "@taskforge-reader/core";
import {
  callReaderTool,
  ReaderJobRunner,
  ReaderSqliteStore,
  ReaderWorkspace,
  type StageExecutors,
} from "@taskforge-reader/mcp";

async function waitForJob(
  runner: ReaderJobRunner,
  jobId: string,
  predicate: (snapshot: ReaderJobSnapshot) => boolean,
  timeoutMs = 30000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = runner.getJob(jobId);
    if (snap && predicate(snap)) return snap;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for job " + jobId);
}

export interface PilotJobVerifyOptions {
  repoRoot: string;
  readerDir: string;
  homeDir: string;
  sinceCommit?: string;
}

export async function verifyJobProgressOnRepo(options: PilotJobVerifyOptions) {
  NodeFS.rmSync(options.homeDir, { recursive: true, force: true });
  const store = new ReaderSqliteStore({ homeDir: options.homeDir });
  let maxStagePushLatencyMs = 0;

  try {
    const runner = new ReaderJobRunner(store, { throttleMs: 250 });

    const trackEvents = (jobId: string) => {
      const seen: Array<{ snapshot: ReaderJobSnapshot; receivedAt: number }> = [];
      let prevStage = "";
      let prevPercent = 0;
      let monotonic = true;
      const unsub = runner.subscribeJobs({ jobId }, (snap) => {
        const now = Date.now();
        if (snap.percent < prevPercent) monotonic = false;
        prevPercent = snap.percent;
        if (snap.currentStage !== prevStage || snap.phase === "done") {
          prevStage = snap.currentStage;
          seen.push({ snapshot: snap, receivedAt: now });
        }
      });
      return {
        unsub,
        summary: () => ({ seen, monotonic }),
      };
    };

    const cachedAnalysis = analyzeRepository({
      repoRoot: options.repoRoot,
      readerDir: options.readerDir,
      readOnlyRepo: true,
    });

    const stageTimestamps = new Map<string, number>();
    const fullExecutors: StageExecutors = {
      scan: ({ progress }) => {
        stageTimestamps.set("scan", Date.now());
        progress(100, `scanned ${cachedAnalysis.facts.files.length} files`);
        return { detail: `${cachedAnalysis.facts.files.length} files` };
      },
      dependencies: ({ progress }) => {
        stageTimestamps.set("dependencies", Date.now());
        progress(100, `edges ${cachedAnalysis.facts.moduleEdges.length}`);
        return { detail: `${cachedAnalysis.facts.moduleEdges.length} edges` };
      },
      hotspots: ({ progress }) => {
        stageTimestamps.set("hotspots", Date.now());
        progress(100, `hotspots ${cachedAnalysis.hotspots.hotspots.length}`);
        return { detail: `${cachedAnalysis.hotspots.hotspots.length} hotspots` };
      },
      intent: () => {
        stageTimestamps.set("intent", Date.now());
        return { detail: "L1 intent drafted" };
      },
      structure: () => {
        stageTimestamps.set("structure", Date.now());
        return { detail: "L2 structure drafted" };
      },
      behavior: () => {
        stageTimestamps.set("behavior", Date.now());
        return { detail: "L3 behavior drafted" };
      },
      anchors: () => {
        stageTimestamps.set("anchors", Date.now());
        return { detail: `${cachedAnalysis.anchors.length} anchors checked` };
      },
      "pending-confirm": () => {
        stageTimestamps.set("pending-confirm", Date.now());
        return { status: "skipped", detail: "awaiting human confirmation" };
      },
    };

    // 1. Full wiki-full run
    const fullInit = runner.startJob({
      projectId: "pilot",
      repoRoot: options.repoRoot,
      kind: "wiki-full",
      executors: fullExecutors,
    });
    const fullTracker = trackEvents(fullInit.jobId);
    const fullDone = await waitForJob(runner, fullInit.jobId, (s) => s.phase === "done");
    fullTracker.unsub();
    const fullSummary = fullTracker.summary();
    for (const item of fullSummary.seen) {
      const startTs = stageTimestamps.get(item.snapshot.currentStage);
      if (startTs) {
        maxStagePushLatencyMs = Math.max(
          maxStagePushLatencyMs,
          Math.max(0, item.receivedAt - startTs),
        );
      }
    }

    // 2. Incremental wiki-incremental run
    const incAnalysis = analyzeRepository({
      repoRoot: options.repoRoot,
      readerDir: options.readerDir,
      readOnlyRepo: true,
      ...(options.sinceCommit ? { since: options.sinceCommit } : {}),
    });
    const incTimestamps = new Map<string, number>();
    const incExecutors: StageExecutors = {
      changes: () => {
        incTimestamps.set("changes", Date.now());
        return { detail: `${incAnalysis.changedFiles.length} changed files` };
      },
      dependencies: () => {
        incTimestamps.set("dependencies", Date.now());
        return { detail: "incremental deps done" };
      },
      hotspots: () => {
        incTimestamps.set("hotspots", Date.now());
        return { detail: "incremental hotspots done" };
      },
      anchors: () => {
        incTimestamps.set("anchors", Date.now());
        return { detail: "anchors rechecked" };
      },
      redraft: () => {
        incTimestamps.set("redraft", Date.now());
        return { detail: "affected pages redrafted" };
      },
      review: () => {
        incTimestamps.set("review", Date.now());
        return { detail: `${incAnalysis.reviewQueue.length} items queued` };
      },
    };
    const incInit = runner.startJob({
      projectId: "pilot",
      repoRoot: options.repoRoot,
      kind: "wiki-incremental",
      scope: {
        sinceCommit: options.sinceCommit ?? cachedAnalysis.facts.commit,
        changedFiles: incAnalysis.changedFiles.length,
      },
      executors: incExecutors,
    });
    const incTracker = trackEvents(incInit.jobId);
    const incDone = await waitForJob(runner, incInit.jobId, (s) => s.phase === "done");
    incTracker.unsub();
    const incSummary = incTracker.summary();
    for (const item of incSummary.seen) {
      const startTs = incTimestamps.get(item.snapshot.currentStage);
      if (startTs) {
        maxStagePushLatencyMs = Math.max(
          maxStagePushLatencyMs,
          Math.max(0, item.receivedAt - startTs),
        );
      }
    }

    // 3. Injected stage failure + retry("from-failed") without re-running completed stages
    const retryCounts: Record<string, number> = {};
    let shouldFailHotspots = true;
    const retryExecutors: StageExecutors = Object.fromEntries(
      Object.keys(fullExecutors).map((stage) => [
        stage,
        () => {
          retryCounts[stage] = (retryCounts[stage] ?? 0) + 1;
          if (stage === "hotspots" && shouldFailHotspots) {
            shouldFailHotspots = false;
            throw new Error("Injected hotspots failure");
          }
          return { detail: `${stage} ok` };
        },
      ]),
    );
    const failInit = runner.startJob({
      projectId: "pilot",
      repoRoot: options.repoRoot,
      kind: "wiki-full",
      executors: retryExecutors,
    });
    const failedSnap = await waitForJob(runner, failInit.jobId, (s) => s.phase === "failed");
    runner.retryJob(failInit.jobId, "from-failed", retryExecutors);
    const retriedDone = await waitForJob(runner, failInit.jobId, (s) => s.phase === "done");
    const retrySkippedCompleted =
      retryCounts["scan"] === 1 &&
      retryCounts["dependencies"] === 1 &&
      retryCounts["hotspots"] === 2 &&
      retriedDone.percent >= failedSnap.percent;

    // 4. Cancel mid-run: no subsequent stage starts
    const cancelCounts: Record<string, number> = {};
    let depsEntered!: () => void;
    const depsEnteredPromise = new Promise<void>((resolve) => {
      depsEntered = resolve;
    });
    const cancelExecutors: StageExecutors = {
      ...fullExecutors,
      scan: () => {
        cancelCounts["scan"] = (cancelCounts["scan"] ?? 0) + 1;
      },
      dependencies: async ({ signal }) => {
        cancelCounts["dependencies"] = (cancelCounts["dependencies"] ?? 0) + 1;
        depsEntered();
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
      hotspots: () => {
        cancelCounts["hotspots"] = (cancelCounts["hotspots"] ?? 0) + 1;
      },
    };
    const cancelInit = runner.startJob({
      projectId: "pilot",
      repoRoot: options.repoRoot,
      kind: "wiki-full",
      executors: cancelExecutors,
    });
    await depsEnteredPromise;
    const cancelledSnap = runner.cancelJob(cancelInit.jobId);
    await new Promise((resolve) => setTimeout(resolve, 40));
    const cancelNoSubsequent =
      cancelledSnap.phase === "cancelled" &&
      cancelCounts["scan"] === 1 &&
      cancelCounts["dependencies"] === 1 &&
      (cancelCounts["hotspots"] ?? 0) === 0;

    // 5. Disconnect & reconnect recovery
    const reconnected: ReaderJobSnapshot[] = [];
    const unsubReconnect = runner.subscribeJobs({ jobId: fullInit.jobId }, (snap) => {
      reconnected.push(snap);
    });
    unsubReconnect();
    const reconnectRecovered =
      reconnected.length === 1 &&
      reconnected[0]!.percent === fullDone.percent &&
      reconnected[0]!.sequence === fullDone.sequence;

    // 6. Restart recovery: simulated restart marks running job interrupted, then resume completes
    const restartCounts: Record<string, number> = {};
    let restartEntered!: () => void;
    const restartEnteredPromise = new Promise<void>((resolve) => {
      restartEntered = resolve;
    });
    const restartExecutors: StageExecutors = Object.fromEntries(
      Object.keys(fullExecutors).map((stage) => [
        stage,
        async ({ signal }) => {
          restartCounts[stage] = (restartCounts[stage] ?? 0) + 1;
          if (stage === "dependencies" && restartCounts[stage] === 1) {
            restartEntered();
            await new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => resolve(), { once: true });
            });
          }
        },
      ]),
    );
    const restartInit = runner.startJob({
      projectId: "pilot",
      repoRoot: options.repoRoot,
      kind: "wiki-full",
      executors: restartExecutors,
    });
    await restartEnteredPromise;
    store.close();

    const reopenedStore = new ReaderSqliteStore({ homeDir: options.homeDir });
    try {
      const restartedRunner = new ReaderJobRunner(reopenedStore, { throttleMs: 250 });
      const interrupted = restartedRunner.getJob(restartInit.jobId);
      restartedRunner.resumeJob(restartInit.jobId, restartExecutors);
      const resumedDone = await waitForJob(
        restartedRunner,
        restartInit.jobId,
        (s) => s.phase === "done",
      );
      const restartPassed =
        interrupted?.phase === "interrupted" &&
        resumedDone.phase === "done" &&
        restartCounts["scan"] === 1 &&
        restartCounts["dependencies"] === 2;

      const passed =
        fullDone.phase === "done" &&
        fullDone.percent === 100 &&
        fullSummary.monotonic &&
        incDone.phase === "done" &&
        incDone.percent === 100 &&
        incSummary.monotonic &&
        retrySkippedCompleted &&
        cancelNoSubsequent &&
        reconnectRecovered &&
        restartPassed &&
        maxStagePushLatencyMs < 1000;

      return {
        passed,
        maxStagePushLatencyMs,
        fullRun: {
          phase: fullDone.phase,
          percent: fullDone.percent,
          monotonic: fullSummary.monotonic,
          sequence: fullDone.sequence,
        },
        incrementalRun: {
          phase: incDone.phase,
          percent: incDone.percent,
          monotonic: incSummary.monotonic,
          changedFiles: incAnalysis.changedFiles.length,
        },
        failureRetry: {
          failedStage: failedSnap.currentStage,
          finalPhase: retriedDone.phase,
          stageExecutions: retryCounts,
          skippedCompleted: retrySkippedCompleted,
        },
        cancel: {
          phase: cancelledSnap.phase,
          stageExecutions: cancelCounts,
          noSubsequentStarted: cancelNoSubsequent,
        },
        reconnect: {
          recovered: reconnectRecovered,
          recoveredPercent: reconnected[0]?.percent ?? null,
          recoveredSequence: reconnected[0]?.sequence ?? null,
        },
        restartRecovery: {
          interruptedPhase: interrupted?.phase ?? null,
          resumedPhase: resumedDone.phase,
          stageExecutions: restartCounts,
          passed: restartPassed,
        },
      };
    } finally {
      reopenedStore.close();
    }
  } finally {
    if (store.isOpen) store.close();
  }
}

export function verifyMcpSecurityOnRepo(options: {
  repoRoot: string;
  readerDir: string;
  homeDir: string;
}) {
  NodeFS.rmSync(options.homeDir, { recursive: true, force: true });
  const checks: Array<{ name: string; passed: boolean; detail: string }> = [];

  // 1. Refuse live ~/.t3/userdata
  let t3Rejected = false;
  try {
    const blocked = new ReaderSqliteStore({
      homeDir: NodePath.join(NodeOS.homedir(), ".t3", "userdata"),
    });
    blocked.close();
  } catch (error) {
    t3Rejected = /userdata/i.test(String(error));
  }
  checks.push({
    name: "reject-live-t3-userdata",
    passed: t3Rejected,
    detail: t3Rejected ? "Rejected ~/.t3/userdata" : "Failed to reject live userdata",
  });

  const store = new ReaderSqliteStore({ homeDir: options.homeDir });
  try {
    const workspace = new ReaderWorkspace(options.repoRoot, options.readerDir);
    const writeCtx = {
      workspace,
      store,
      permissionMode: "workspace-write" as const,
      trustedRepo: true,
    };
    const readOnlyCtx = {
      workspace,
      store,
      permissionMode: "read-only" as const,
      trustedRepo: true,
    };

    const existingNodes = workspace.readNodes();
    const confirmed = existingNodes.find((n) => n.status === "confirmed");
    const confirmedBefore = snapshotDir(options.readerDir);

    // 2. AI draft cannot overwrite confirmed node
    let overwriteRejected = false;
    if (confirmed) {
      try {
        callReaderTool(writeCtx, "reader_submit_wiki_draft", {
          pages: [
            {
              schemaVersion: 1,
              id: confirmed.id,
              aliases: [],
              kind: confirmed.kind,
              layer: confirmed.layer,
              title: "Tampered",
              summary: "Tampered summary",
              status: "draft",
              provenance: confirmed.provenance,
              anchors: confirmed.anchors,
              refs: {},
              relevantFiles: ["README.md"],
              body: "试图覆盖已确认节点 [^1]。",
            },
          ],
        });
      } catch (error) {
        overwriteRejected = /protected/i.test(String(error));
      }
    }
    checks.push({
      name: "ai-cannot-overwrite-confirmed-via-draft",
      passed: Boolean(confirmed) && overwriteRejected,
      detail: confirmed
        ? `Target ${confirmed.id}: rejected=${overwriteRejected}`
        : "No confirmed node found in readerDir",
    });

    // 3. reader_propose_update never mutates .reader/ files
    let proposalCreated = false;
    if (confirmed) {
      const rev: AnchorRevision = confirmed.provenance.atRevision;
      const proposal = callReaderTool(writeCtx, "reader_propose_update", {
        targetNodeId: confirmed.id,
        patch: [{ op: "replace", path: "/summary", value: "AI proposed summary" }],
        rationale: "Security test proposal",
        evidence: confirmed.anchors.slice(0, 1),
        proposedBy: {
          thread: "m1-security-check",
          model: "antigravity/gemini-4-neon",
          branch: "main",
          rev: rev.commit,
        },
      }) as { status?: string };
      proposalCreated = proposal.status === "pending";
    }
    const confirmedUnchanged = snapshotDir(options.readerDir) === confirmedBefore;
    checks.push({
      name: "propose-update-does-not-mutate-confirmed-files",
      passed: proposalCreated && confirmedUnchanged,
      detail: `proposalPending=${proposalCreated}, readerDirUnchanged=${confirmedUnchanged}`,
    });

    // 4. Path traversal rejected
    const badPaths = ["../etc/passwd", "/etc/passwd", ".git/config", "src/\u0000evil.ts"];
    const pathRejections = badPaths.map((bad) => {
      try {
        callReaderTool(readOnlyCtx, "reader_check_anchors", {
          anchors: [
            {
              path: bad,
              range: [1, 1],
              rev: { commit: "a".repeat(40), dirtyHash: null },
              snippetHash: hashNormalizedSnippet("x"),
              snippet: "x",
            },
          ],
        });
        return false;
      } catch {
        return true;
      }
    });
    checks.push({
      name: "reject-path-traversal-and-git-paths",
      passed: pathRejections.every(Boolean),
      detail: `${pathRejections.filter(Boolean).length}/${badPaths.length} rejected`,
    });

    // 5. Illegal revisions rejected
    const badRevs = ["--upload-pack=evil", "HEAD", "abc123", "main..evil", "a".repeat(40) + " "];
    const revRejections = badRevs.map((bad) => {
      const sampleFile = NodeFS.existsSync(NodePath.join(options.repoRoot, "README.md"))
        ? "README.md"
        : "package.json";
      const text = NodeFS.readFileSync(NodePath.join(options.repoRoot, sampleFile), "utf8");
      const firstLine = extractLines(text, 1, 1) ?? "x";
      try {
        callReaderTool(readOnlyCtx, "reader_check_anchors", {
          anchors: [
            {
              path: sampleFile,
              range: [1, 1],
              rev: { commit: bad, dirtyHash: null },
              snippetHash: hashNormalizedSnippet(firstLine),
              snippet: firstLine,
            },
          ],
        });
        return false;
      } catch {
        return true;
      }
    });
    checks.push({
      name: "reject-illegal-revisions",
      passed: revRejections.every(Boolean),
      detail: `${revRejections.filter(Boolean).length}/${badRevs.length} rejected`,
    });

    // 6. Read-only mode blocks write tools
    let readOnlyBlocked = false;
    try {
      callReaderTool(readOnlyCtx, "reader_propose_update", {
        targetNodeId: confirmed?.id ?? "any",
        patch: [{ op: "replace", path: "/summary", value: "blocked" }],
        rationale: "blocked",
        evidence: [],
        proposedBy: {
          thread: "ro",
          model: "neon",
          branch: "main",
          rev: "a".repeat(40),
        },
      });
    } catch (error) {
      readOnlyBlocked = /write permission|read-only/i.test(String(error));
    }
    checks.push({
      name: "read-only-mode-blocks-writes",
      passed: readOnlyBlocked,
      detail: `blocked=${readOnlyBlocked}`,
    });

    return {
      passed: checks.every((c) => c.passed),
      checks,
    };
  } finally {
    store.close();
  }
}

function snapshotDir(dir: string): string {
  const entries: string[] = [];
  const walk = (current: string) => {
    for (const item of NodeFS.readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (item.name === ".cache") continue;
      const full = NodePath.join(current, item.name);
      if (item.isDirectory()) walk(full);
      else entries.push(full + ":" + NodeFS.readFileSync(full, "utf8"));
    }
  };
  walk(dir);
  return entries.join("\n---\n");
}
