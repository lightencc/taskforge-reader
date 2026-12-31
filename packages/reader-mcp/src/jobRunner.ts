/* oxlint-disable effecttsgo/global-date, effecttsgo/crypto-random-uuid, effecttsgo/global-timers -- standalone Node MCP server without Effect runtime */
import * as NodeFS from "node:fs"; // oxlint-disable-line effecttsgo/node-builtin-import -- standalone Node MCP server without Effect runtime
import {
  advanceReaderJob,
  createReaderJob,
  type ReaderJobEvent,
  type ReaderJobSnapshot,
} from "@taskforge-reader/core";
import { ReaderSqliteStore, type SavedJob } from "./sqliteStore.ts";

export type StageExecutors = Readonly<
  Record<
    string,
    (context: {
      snapshot: ReaderJobSnapshot;
      repoRoot: string;
      signal: AbortSignal;
      progress: (percent: number | null, detail: string) => void;
    }) => Promise<StageResult | void> | StageResult | void
  >
>;
interface StageResult {
  review?: NonNullable<ReaderJobSnapshot["review"]>;
  scope?: NonNullable<ReaderJobSnapshot["scope"]>;
  commit?: () => void;
  status?: "done" | "warning" | "skipped";
  detail?: string;
  result?: unknown;
}
type Filter = { jobId?: string; projectId?: string; repoRoot?: string; latestOnly?: boolean };
type Listener = (snapshot: ReaderJobSnapshot) => void;

export class ReaderJobRunner {
  readonly store: ReaderSqliteStore;
  private readonly throttleMs: number;
  private readonly active = new Map<string, AbortController>();
  private readonly listeners = new Set<Listener>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly lastPush = new Map<string, number>();
  constructor(store: ReaderSqliteStore, options: { throttleMs?: number; recover?: boolean } = {}) {
    this.store = store;
    this.throttleMs = options.throttleMs ?? 250;
    if (options.recover !== false) this.recoverInterruptedJobs();
  }
  getJob(id: string) {
    return this.store.getJob(id)?.snapshot;
  }
  listJobs(projectId?: string) {
    return this.store.listJobs(projectId);
  }
  subscribeJobs(filter: Filter, listener: Listener) {
    const sequences = new Map<string, number>();
    const deliver = (s: ReaderJobSnapshot) => {
      if (
        (!filter.jobId || s.jobId === filter.jobId) &&
        (!filter.projectId || s.projectId === filter.projectId) &&
        s.sequence > (sequences.get(s.jobId) ?? -1) &&
        (!filter.repoRoot || this.store.getJob(s.jobId)?.repoRoot === filter.repoRoot)
      ) {
        sequences.set(s.jobId, s.sequence);
        listener(structuredClone(s));
      }
    };
    this.listeners.add(deliver);
    try {
      const jobs = this.store.listJobs(
        filter.projectId,
        filter.repoRoot,
        filter.latestOnly ? 1 : -1,
      );
      for (const s of jobs) deliver(s);
    } catch (error) {
      this.listeners.delete(deliver);
      throw error;
    }
    return () => this.listeners.delete(deliver);
  }
  private publish(s: ReaderJobSnapshot, progress = false) {
    const id = s.jobId;
    const delay = (this.lastPush.get(id) ?? 0) + this.throttleMs - Date.now();
    if (progress && delay > 0) {
      if (!this.timers.has(id))
        this.timers.set(
          id,
          setTimeout(() => {
            if (!this.store.isOpen) return;
            const latest = this.getJob(id);
            if (latest) this.publish(latest);
          }, delay),
        );
      return;
    }
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    if (s.phase === "running" || s.phase === "queued") this.lastPush.set(id, Date.now());
    else this.lastPush.delete(id);
    for (const listener of this.listeners) {
      try {
        listener(s);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }
  private requireJob(id: string) {
    const job = this.store.getJob(id);
    if (!job) throw new Error("Unknown job");
    return job;
  }
  private advance(
    id: string,
    event: ReaderJobEvent,
    cache?: () => void,
    expectedSequence?: number,
  ) {
    const snapshot = this.store.transaction(() => {
      const job = this.requireJob(id);
      if (expectedSequence !== undefined && expectedSequence !== job.snapshot.sequence)
        throw new Error("Job execution superseded");
      const at = new Date();
      const next = advanceReaderJob(job.snapshot, event, at.toISOString(), {
        stageWeights: job.stageWeights,
        elapsedSeconds: (at.valueOf() - Date.parse(job.snapshot.startedAt)) / 1000,
      });
      cache?.();
      this.store.saveJob({ ...job, snapshot: next });
      return next;
    });
    this.publish(snapshot, event.type === "progress");
    return snapshot;
  }
  recoverInterruptedJobs() {
    for (const s of this.listJobs())
      if ((s.phase === "queued" || s.phase === "running") && !this.active.has(s.jobId))
        this.advance(s.jobId, { type: "interrupt" });
  }
  interruptAll() {
    for (const [id, controller] of this.active) {
      controller.abort();
      const phase = this.getJob(id)?.phase;
      if (phase === "running" || phase === "queued") this.advance(id, { type: "interrupt" });
    }
  }
  startJob(
    input: Pick<
      ReaderJobSnapshot,
      | "projectId"
      | "kind"
      | "scope"
      | "ai"
      | "wikiModel"
      | "wikiSimpleModel"
      | "wikiComplexModel"
      | "recovery"
    > &
      Pick<SavedJob, "repoRoot"> & {
        stageWeights?: Record<string, number>;
        executors: StageExecutors;
      },
  ) {
    const snapshot = createReaderJob({
      jobId: crypto.randomUUID(),
      projectId: input.projectId,
      kind: input.kind,
      startedAt: new Date().toISOString(),
      ...(input.recovery && { recovery: input.recovery }),
      ...(input.scope && { scope: input.scope }),
      ...(input.wikiModel && { wikiModel: input.wikiModel }),
      ...(input.wikiSimpleModel && { wikiSimpleModel: input.wikiSimpleModel }),
      ...(input.wikiComplexModel && { wikiComplexModel: input.wikiComplexModel }),
      ...(input.ai ? { ai: true } : {}),
    });
    if (Object.values(input.stageWeights ?? {}).some((w) => !Number.isFinite(w) || w <= 0))
      throw new TypeError("Invalid stage weight");
    this.store.saveJob({
      snapshot,
      repoRoot: NodeFS.realpathSync.native(input.repoRoot),
      stageWeights: input.stageWeights ?? {},
    });
    return this.launch(snapshot, input.executors, true);
  }
  cancelJob(id: string) {
    const controller = this.active.get(id);
    const snapshot = this.advance(id, { type: "cancel" });
    controller?.abort();
    return snapshot;
  }
  retryJob(
    id: string,
    mode: "from-failed" | "from-start" | "recover" | "recheck",
    executors: StageExecutors,
  ) {
    const s = this.advance(
      id,
      { type: "retry", mode },
      mode === "from-start" ? () => this.store.clearStages(id) : undefined,
    );
    return this.launch(s, executors);
  }
  resumeJob(id: string, executors: StageExecutors) {
    return this.launch(this.advance(id, { type: "resume" }), executors);
  }
  private launch(s: ReaderJobSnapshot, executors: StageExecutors, notify = false) {
    const controller = new AbortController();
    this.active.set(s.jobId, controller);
    if (notify) this.publish(s);
    queueMicrotask(() => void this.run(s, executors, controller));
    return s;
  }
  private async run(
    initial: ReaderJobSnapshot,
    executors: StageExecutors,
    controller: AbortController,
  ) {
    const signal = controller.signal;
    const id = initial.jobId;
    let current = initial;
    const advance = (event: ReaderJobEvent, cache?: () => void) => {
      current = this.advance(id, event, cache, current.sequence);
      return current;
    };
    try {
      if (!this.store.isOpen) return;
      const { repoRoot } = this.requireJob(id);
      while (!signal.aborted && (current.phase === "queued" || current.phase === "running")) {
        const stage = current.currentStage;
        const snapshot = advance({ type: "start", stage });
        if (signal.aborted || !this.store.isOpen) return;
        const cached = this.store.getStage(id, stage);
        if (!snapshot.recheck && cached?.status === "done") advance({ type: "finish", stage });
        else {
          const execute = executors[stage];
          if (!execute) throw new Error("Missing executor for " + stage);
          let open = true;
          let output: StageResult | void;
          try {
            output = await execute({
              snapshot,
              repoRoot,
              signal,
              progress: (percent, detail) => {
                if (open && !signal.aborted && this.store.isOpen)
                  advance({ type: "progress", stage, percent, detail });
              },
            });
          } finally {
            open = false;
          }
          if (signal.aborted || !this.store.isOpen) return;
          const { status = "done", detail = "", result, scope, commit, review } = output ?? {};
          advance(
            {
              type: "finish",
              stage,
              status,
              detail,
              ...(scope && { scope }),
              ...(review && { review }),
            },
            () => {
              commit?.();
              this.store.cacheStage(id, stage, result, status);
            },
          );
        }
      }
    } catch (error) {
      if (!signal.aborted && this.store.isOpen && this.getJob(id)?.sequence === current.sequence)
        advance({
          type: "fail",
          error: error instanceof Error ? error.message : String(error),
        });
    } finally {
      if (this.active.get(id) === controller) this.active.delete(id);
    }
  }
}
