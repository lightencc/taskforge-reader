import { ReaderJobRunner, ReaderSqliteStore } from "@taskforge-reader/mcp";
import {
  READER_JOB_METHODS,
  ReaderJobError,
  type ReaderJobSnapshot,
  type ReaderJobTarget,
  type ReaderJobWorkspace,
  type ReaderRetryJobInput,
  type ReaderStartJobInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { makeExecutors } from "./executors.ts";

export const makeReaderJobs = Effect.fn("ReaderService.makeJobs")(function* (
  stateDir: string | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const homeDir = stateDir ?? (yield* fs.makeTempDirectoryScoped().pipe(Effect.orDie));
  const runner = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new ReaderJobRunner(new ReaderSqliteStore({ homeDir })),
      catch: () => new ReaderJobError({ code: "storage" }),
    }).pipe(Effect.option),
    (resource) =>
      Effect.sync(() => {
        if (Option.isSome(resource)) {
          resource.value.interruptAll();
          resource.value.store.close();
        }
      }),
  );
  const host = {
    executable: yield* HostProcess.ExecutablePath,
    isExecutable: yield* HostProcess.IsExecutable,
    environment: yield* HostProcess.Environment,
    homeDir,
  };

  const workspace = Effect.fn("ReaderService.jobWorkspace")(function* (input: ReaderJobWorkspace) {
    if (Option.isNone(runner)) return yield* new ReaderJobError({ code: "storage" });
    const invalid = new ReaderJobError({ code: "workspace" });
    const project = yield* projects.getById(input.projectId).pipe(Effect.mapError(() => invalid));
    if (Option.isNone(project)) return yield* invalid;
    let expected = project.value.workspaceRoot;
    if (input.threadId) {
      const thread = yield* threads
        .getThreadShell(input.threadId)
        .pipe(Effect.mapError(() => invalid));
      if (!thread || thread.projectId !== input.projectId) return yield* invalid;
      expected = thread.worktreePath ?? expected;
    }
    if (
      !path.isAbsolute(expected) ||
      path.normalize(input.workspaceRoot) !== path.normalize(expected)
    ) {
      return yield* invalid;
    }
    const root = yield* fs.realPath(expected).pipe(Effect.mapError(() => invalid));
    if (root === path.dirname(root)) return yield* invalid;
    return { jobs: runner.value, root };
  });

  const target = Effect.fn("ReaderService.jobTarget")(function* (input: ReaderJobTarget) {
    const { jobs, root } = yield* workspace(input);
    const saved = jobs.store.getJob(input.jobId);
    if (
      !saved ||
      saved.repoRoot !== root ||
      saved.snapshot.projectId !== input.projectId ||
      saved.snapshot.kind === "projection"
    ) {
      return yield* new ReaderJobError({ code: "unavailable" });
    }
    return { jobs, root, snapshot: saved.snapshot };
  });

  const startJob = Effect.fn("ReaderService.startJob")(function* (input: ReaderStartJobInput) {
    const { jobs, root } = yield* workspace(input);
    const latest = jobs.store.listJobs(input.projectId, root, 1)[0];
    if (latest?.phase === "running" || latest?.phase === "queued") {
      return yield* new ReaderJobError({ code: "active" });
    }
    return jobs.startJob({
      projectId: input.projectId,
      repoRoot: root,
      kind: input.kind,
      ...(input.ai ? { ai: true } : {}),
      executors: makeExecutors(host, jobs.store),
    });
  });
  const getJob = Effect.fn("ReaderService.getJob")(function* (input: ReaderJobTarget) {
    return (yield* target(input)).snapshot;
  });
  const cancelJob = Effect.fn("ReaderService.cancelJob")(function* (input: ReaderJobTarget) {
    const { jobs, snapshot } = yield* target(input);
    if (snapshot.phase !== "running" && snapshot.phase !== "queued") {
      return yield* new ReaderJobError({ code: "unavailable" });
    }
    return jobs.cancelJob(input.jobId);
  });
  const retryJob = Effect.fn("ReaderService.retryJob")(function* (input: ReaderRetryJobInput) {
    const { jobs, root, snapshot } = yield* target(input);
    if (
      jobs.store.listJobs(input.projectId, root, 1)[0]?.jobId !== input.jobId ||
      (input.mode === "resume"
        ? snapshot.phase !== "interrupted"
        : snapshot.phase !== "failed" && snapshot.phase !== "cancelled")
    ) {
      return yield* new ReaderJobError({ code: "unavailable" });
    }
    const executors = makeExecutors(host, jobs.store);
    return input.mode === "resume"
      ? jobs.resumeJob(input.jobId, executors)
      : jobs.retryJob(input.jobId, input.mode, executors);
  });
  const subscribeJobs = (input: ReaderJobWorkspace) =>
    Stream.callback<ReaderJobSnapshot | null, ReaderJobError>(
      (mailbox) =>
        Effect.gen(function* () {
          const { jobs, root } = yield* workspace(input);
          let initial = false;
          const off = jobs.subscribeJobs(
            { projectId: input.projectId, repoRoot: root, latestOnly: true },
            (snapshot) => {
              initial = true;
              Queue.offerUnsafe(mailbox, snapshot);
            },
          );
          if (!initial) Queue.offerUnsafe(mailbox, null);
          yield* Effect.addFinalizer(() => Effect.sync(off));
        }),
      { bufferSize: 1, strategy: "sliding" },
    );

  return {
    store: Option.getOrUndefined(runner)?.store,
    handlers: {
      [READER_JOB_METHODS.startJob]: startJob,
      [READER_JOB_METHODS.getJob]: getJob,
      [READER_JOB_METHODS.cancelJob]: cancelJob,
      [READER_JOB_METHODS.retryJob]: retryJob,
      [READER_JOB_METHODS.subscribeJobs]: subscribeJobs,
    },
  };
});
