/* oxlint-disable effecttsgo/node-builtin-import -- standalone Node MCP server without Effect runtime */
import * as NodeFS from "node:fs";
import { it, expect, vi } from "vite-plus/test";
import type { ReaderJobKind, ReaderJobPhase, ReaderJobSnapshot } from "@taskforge-reader/core";
import { ReaderJobRunner, type StageExecutors } from "./jobRunner.ts";
import { ReaderSqliteStore } from "./sqliteStore.ts";
import { fixture } from "./fixture.test-helper.ts";

const stages = {
  "wiki-full": [
    "scan",
    "dependencies",
    "hotspots",
    "intent",
    "structure",
    "behavior",
    "anchors",
    "pending-confirm",
  ],
  "wiki-incremental": ["changes", "dependencies", "hotspots", "anchors", "redraft", "review"],
};
function until(r: ReaderJobRunner, phase: ReaderJobPhase) {
  const deferred = Promise.withResolvers<ReaderJobSnapshot>();
  const unsub = r.subscribeJobs({}, (s) => {
    if (s.phase === phase) deferred.resolve(s);
  });
  return deferred.promise.finally(unsub);
}
function executors(kind: keyof typeof stages, execute: StageExecutors[string]): StageExecutors {
  return Object.fromEntries(stages[kind].map((s) => [s, execute]));
}
it.each(["wiki-full", "wiki-incremental"] as const)(
  "pushes every %s transition synchronously, throttles progress and replays the latest sequence",
  async (kind) => {
    using f = fixture();
    const r = new ReaderJobRunner(f.store);
    const received: ReaderJobSnapshot[] = [];
    const off = r.subscribeJobs({}, (s) => received.push(s));
    const done = until(r, "done");
    const seen: string[] = [];
    const pushing = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const job = r.startJob({
        projectId: "p",
        repoRoot: f.repo,
        kind,
        executors: executors(kind, async ({ snapshot, progress }) => {
          expect(received.at(-1)).toEqual(snapshot);
          seen.push(snapshot.currentStage);
          if (seen.length === 1) {
            progress(10, "reading");
            progress(60, "parsing");
            pushing.resolve();
            await release.promise;
          }
        }),
      });
      await pushing.promise;
      expect(received.at(-1)?.currentStep).toBe("");
      const replay: ReaderJobSnapshot[] = [];
      const disconnect = r.subscribeJobs({ jobId: job.jobId }, (s) => replay.push(s));
      expect(replay[0]).toEqual(r.getJob(job.jobId));
      disconnect();
      vi.advanceTimersByTime(249);
      expect(received.at(-1)?.currentStep).toBe("");
      vi.advanceTimersByTime(1);
      expect(received.at(-1)?.currentStep).toBe("parsing");
      release.resolve();
      expect((await done).percent).toBe(100);
      expect(seen).toEqual(stages[kind]);
      for (let i = 1; i < received.length; i++) {
        expect(received[i]!.sequence).toBeGreaterThan(received[i - 1]!.sequence);
        expect(received[i]!.percent).toBeGreaterThanOrEqual(received[i - 1]!.percent);
      }
    } finally {
      off();
      vi.useRealTimers();
    }
  },
);
it.each(["from-failed", "from-start"] as const)(
  "retains the correct stages on %s retry",
  async (mode) => {
    using f = fixture();
    const r = new ReaderJobRunner(f.store),
      seen: string[] = [];
    const kind = "wiki-incremental";
    const options = { projectId: "p", repoRoot: f.repo, kind } as const;
    const failed = until(r, "failed");
    const job = r.startJob({
      ...options,
      executors: executors(kind, ({ snapshot }) => {
        seen.push(snapshot.currentStage);
        if (snapshot.currentStage === "hotspots") throw new Error("parse failed");
      }),
    });
    await failed;
    const done = until(r, "done");
    r.retryJob(
      job.jobId,
      mode,
      executors(kind, ({ snapshot }) => {
        seen.push(snapshot.currentStage);
      }),
    );
    await done;
    expect(seen).toEqual([
      ...stages[kind].slice(0, 3),
      ...stages[kind].slice(mode === "from-failed" ? 2 : 0),
    ]);
  },
);
it("cancels during a stage, retaining its predecessor and repository bytes", async () => {
  using f = fixture();
  const before = NodeFS.readFileSync(f.modelFile);
  const r = new ReaderJobRunner(f.store),
    started = Promise.withResolvers<AbortSignal>(),
    release = Promise.withResolvers<void>();
  const seen: string[] = [];
  const job = r.startJob({
    projectId: "p",
    repoRoot: f.repo,
    kind: "wiki-full",
    executors: executors("wiki-full", async ({ snapshot, signal }) => {
      seen.push(snapshot.currentStage);
      if (snapshot.currentStage === "dependencies") {
        started.resolve(signal);
        await release.promise;
      }
    }),
  });
  const signal = await started.promise;
  r.cancelJob(job.jobId);
  release.resolve();
  await release.promise;
  expect(signal.aborted).toBe(true);
  expect(seen).toEqual(["scan", "dependencies"]);
  expect(r.getJob(job.jobId)?.phase).toBe("cancelled");
  expect(f.store.getStage(job.jobId, "scan")?.status).toBe("done");
  expect(f.store.getStage(job.jobId, "dependencies")).toBeUndefined();
  expect(NodeFS.readFileSync(f.modelFile)).toEqual(before);
});
it("recovers a running SQLite snapshot after reopening and resumes its interrupted stage", async () => {
  using f = fixture();
  const released = Promise.withResolvers<void>();
  const original = new ReaderSqliteStore({ homeDir: f.homeDir }),
    r = new ReaderJobRunner(original);
  const started = Promise.withResolvers<void>(),
    seen: string[] = [];
  const kind: ReaderJobKind = "wiki-full";
  const job = r.startJob({
    projectId: "p",
    repoRoot: f.repo,
    kind,
    executors: executors(kind, async ({ snapshot }) => {
      seen.push(snapshot.currentStage);
      if (snapshot.currentStage === "dependencies") {
        started.resolve();
        await released.promise;
      }
    }),
  });
  await started.promise;
  original.close();
  released.resolve();
  const reopened = new ReaderSqliteStore({ homeDir: f.homeDir });
  try {
    const fresh = new ReaderJobRunner(reopened);
    expect(fresh.getJob(job.jobId)).toMatchObject({
      phase: "interrupted",
      currentStage: "dependencies",
    });
    const done = until(fresh, "done");
    fresh.resumeJob(
      job.jobId,
      executors(kind, ({ snapshot }) => {
        seen.push(snapshot.currentStage);
      }),
    );
    await done;
    expect(seen).toEqual(["scan", "dependencies", ...stages[kind].slice(1)]);
  } finally {
    reopened.close();
  }
});
