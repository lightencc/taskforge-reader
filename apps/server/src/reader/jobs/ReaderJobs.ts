import type { Notes } from "../ReaderNotes.ts";
import { ReaderWikiModel } from "./ReaderWikiModel.ts";
import { wikiModelsForJob } from "@taskforge-reader/core";
import { ReaderJobRunner, ReaderSqliteStore } from "@taskforge-reader/mcp";
import {
  ModelSelection,
  READER_JOB_METHODS,
  ReaderJobError,
  ReaderWikiPreflight,
  type ReaderJobSnapshot,
  type ReaderJobTarget,
  type ReaderJobWorkspace,
  type ReaderRetryJobInput,
  type ReaderStartJobInput,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { wikiJobModelFields } from "@t3tools/shared/serverSettings";
import * as Equal from "effect/Equal";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { makeExecutors, runPreflight } from "./executors.ts";

const invalidStorage = new ReaderJobError({ code: "storage" });
const invalidModel = new ReaderJobError({ code: "model" });
const decodePreflight = Schema.decodeUnknownEffect(ReaderWikiPreflight);
const decodeRevision = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      round: Schema.Number,
      done: Schema.Number,
      total: Schema.Number,
      failedPage: Schema.optional(Schema.String),
      renderIssue: Schema.optional(Schema.String),
    }),
  ),
);
const decodeModels = Schema.decodeUnknownEffect(
  Schema.Struct({ simple: ModelSelection, standard: ModelSelection, complex: ModelSelection }),
);
export const makeReaderJobs = Effect.fn("ReaderService.makeJobs")(function* (
  stateDir: string | undefined,
  listNotes: Notes["listNotes"],
) {
  const wiki = Option.getOrUndefined(yield* Effect.serviceOption(ReaderWikiModel));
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

  const protectedPages = Effect.fn("ReaderService.protectedPages")(function* (
    input: ReaderJobWorkspace,
  ) {
    const entries = yield* listNotes(input).pipe(Effect.mapError(() => invalidStorage));
    return entries.flatMap((n) => (n.anchor.nodeId ? [n.anchor.nodeId] : []));
  });
  const startJob = Effect.fn("ReaderService.startJob")(function* (input: ReaderStartJobInput) {
    const { jobs, root } = yield* workspace(input);
    if (input.ai && !wiki) return yield* invalidModel;
    const models = input.ai && wiki ? yield* wiki.select(input.projectId) : undefined;
    if (
      (input.wikiModel || input.wikiSimpleModel || input.wikiComplexModel) &&
      (!models || !Equal.equals(wikiModelsForJob(input), models))
    )
      return yield* invalidModel;
    const linked = yield* protectedPages(input);
    const latest = jobs.store.listJobs(input.projectId, root, 1)[0];
    if (latest?.phase === "running" || latest?.phase === "queued") {
      return yield* new ReaderJobError({ code: "active" });
    }
    const started = jobs.startJob({
      projectId: input.projectId,
      repoRoot: root,
      kind: input.kind,
      ...(models && { ai: true, ...wikiJobModelFields(models) }),
      executors: makeExecutors(
        host,
        jobs.store,
        models && wiki
          ? (request, signal) => wiki.write(models[request.tier], request, signal)
          : undefined,
      ),
    });
    jobs.store.cacheStage(started.jobId, "data:notes", linked);
    return started;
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
    if (snapshot.ai && (!wiki || !snapshot.wikiModel)) return yield* invalidModel;
    const linked = yield* protectedPages(input);
    const saved =
      snapshot.ai && snapshot.wikiModel
        ? yield* decodeModels(wikiModelsForJob(snapshot)).pipe(Effect.mapError(() => invalidModel))
        : undefined;
    const models = saved && wiki ? yield* wiki.select(input.projectId, saved) : undefined;
    if (!Equal.equals(saved, models)) return yield* invalidModel;
    if (input.mode === "preflight" || input.mode === "hybrid") {
      if (!wiki || !saved || !models) return yield* invalidModel;
      const latest = () => jobs.store.listJobs(input.projectId, root, 1)[0];
      const unavailable = new ReaderJobError({ code: "unavailable" });
      if (
        snapshot.kind !== "wiki-full" ||
        snapshot.phase !== "failed" ||
        snapshot.recovery ||
        snapshot.recheck ||
        snapshot.currentStage !== "behavior" ||
        latest()?.jobId !== input.jobId ||
        saved.standard.instanceId !== "codex" ||
        saved.standard.model !== "gpt-6.3-astra" ||
        !Equal.equals(saved.simple, saved.standard) ||
        !Equal.equals(saved.complex, saved.standard) ||
        linked.length ||
        jobs.store.listDrafts(root).length
      )
        return yield* unavailable;
      const candidate = yield* Effect.tryPromise({
        try: (signal) => runPreflight(host, root, input.jobId, snapshot.sequence, signal),
        catch: () => unavailable,
      });
      const summary = yield* decodePreflight(candidate).pipe(Effect.mapError(() => unavailable));
      if (
        summary.sourceJobId !== input.jobId ||
        latest()?.jobId !== input.jobId ||
        latest()?.sequence !== snapshot.sequence
      )
        return yield* unavailable;
      if (input.mode === "preflight") return { ...snapshot, preflight: summary };
      const approval = input.approval;
      const requested = { ...saved.standard, options: [{ id: "reasoningEffort", value: "high" }] };
      if (
        !approval ||
        !summary.reusable.length ||
        approval.receipt !== summary.receipt ||
        approval.budget !== summary.budget ||
        !Equal.equals(requested, approval.model)
      )
        return yield* unavailable;
      const requestedModels = { simple: requested, standard: requested, complex: requested };
      const high = yield* wiki.select(input.projectId, requestedModels);
      if (!Equal.equals(requestedModels, high)) return yield* invalidModel;
      if (
        (yield* protectedPages(input)).length ||
        latest()?.jobId !== input.jobId ||
        latest()?.sequence !== snapshot.sequence ||
        jobs.store.listDrafts(root).length
      )
        return yield* unavailable;
      const { sourceJobId, receipt, budget } = summary;
      return jobs.startJob({
        projectId: input.projectId,
        repoRoot: root,
        kind: "wiki-full",
        ai: true,
        ...wikiJobModelFields(high),
        recovery: { sourceJobId, receipt, budget },
        executors: makeExecutors(host, jobs.store, (request, signal) =>
          wiki.write(high[request.tier], request, signal),
        ),
      });
    }
    const revision =
      snapshot.ai &&
      !snapshot.recovery &&
      !snapshot.recheck &&
      /^revising:(\d+):(\d+)\/(\d+)$/.exec(
        snapshot.stages.find((s) => s.id === snapshot.currentStage)?.detail ?? "",
      );
    const recoverable =
      !snapshot.recheck &&
      !snapshot.recovery &&
      snapshot.stages.some(
        (s) =>
          s.status === "failed" &&
          s.detail?.startsWith("group-audit:3:") &&
          s.error?.startsWith("validation:"),
      );
    if (
      jobs.store.listJobs(input.projectId, root, 1)[0]?.jobId !== input.jobId ||
      (input.mode === "from-start" &&
        (snapshot.cacheOnly ||
          snapshot.recheck ||
          snapshot.recovery ||
          recoverable ||
          revision ||
          jobs.store.getStage(input.jobId, "data:resume-revision"))) ||
      (input.mode === "recover" &&
        (snapshot.recheck ||
          snapshot.recovery ||
          !["behavior", "redraft"].includes(snapshot.currentStage) ||
          !jobs.store.getStage(input.jobId, "data:audit:book:2"))) ||
      (input.mode === "recheck"
        ? snapshot.phase !== "partial" || snapshot.recheck || !snapshot.review?.keys.length
        : input.mode === "resume"
          ? snapshot.phase !== "interrupted"
          : snapshot.phase !== "failed" && snapshot.phase !== "cancelled")
    ) {
      return yield* new ReaderJobError({ code: "unavailable" });
    }
    const executors = makeExecutors(
      host,
      jobs.store,
      models && wiki
        ? (request, signal) => wiki.write(models[request.tier], request, signal)
        : undefined,
    );
    const current = jobs.getJob(input.jobId);
    if (current?.sequence !== snapshot.sequence)
      return yield* new ReaderJobError({ code: "unavailable" });
    const mode = input.mode === "from-failed" && recoverable ? "recover" : input.mode;
    const renderFailure = /^validation:([a-z][a-z0-9._-]{0,79}):render(?::([a-z]+))?$/.exec(
      snapshot.currentStep,
    );
    if (revision) {
      const round = Number(revision[1]) - 1;
      const done = Number(revision[2]);
      const saved = jobs.store.getStage(input.jobId, "data:resume-revision");
      const previous = saved && Option.getOrUndefined(decodeRevision(saved.result_json));
      if (
        saved &&
        (!previous || (previous.round === round && previous.total !== Number(revision[3])))
      )
        return yield* invalidStorage;
      if (
        !previous ||
        round > previous.round ||
        (round === previous.round && done >= previous.done)
      )
        jobs.store.cacheStage(input.jobId, "data:resume-revision", {
          round,
          done,
          total: Number(revision[3]),
          ...(renderFailure
            ? { failedPage: renderFailure[1], renderIssue: renderFailure[2] }
            : previous?.round === round && previous.failedPage
              ? { failedPage: previous.failedPage, renderIssue: previous.renderIssue }
              : {}),
        });
    }
    const restarted =
      mode === "resume"
        ? jobs.resumeJob(input.jobId, executors)
        : jobs.retryJob(input.jobId, mode, executors);
    jobs.store.cacheStage(input.jobId, "data:notes", linked);
    return restarted;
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
