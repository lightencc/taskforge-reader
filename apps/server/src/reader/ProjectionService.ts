import * as HostProcess from "@t3tools/shared/HostProcess";
import { readerWorkerEntry } from "./jobs/executors.ts";
import { projectChanges, type ProjectionInput } from "@taskforge-reader/core";
import { isPathWithinWorkspace } from "@taskforge/reader-relocation";
import {
  type ProjectId,
  type ReaderNarrativeInput,
  type ReaderProjectionDiffInput,
  type ReaderProjectionInput,
  type ReaderProjectionReport,
  ReaderRpcError,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { projectionNarrativeInput } from "./projectionNarrative.ts";

export class ProjectionService extends Context.Service<
  ProjectionService,
  {
    readonly get: (
      input: ReaderProjectionInput,
    ) => Effect.Effect<ReaderProjectionReport, ReaderRpcError>;
    readonly risk: (
      input: ReaderProjectionInput,
    ) => Effect.Effect<ReaderProjectionReport["level"], ReaderRpcError>;
    readonly diff: (input: ReaderProjectionDiffInput) => Effect.Effect<string, ReaderRpcError>;
    readonly narrate: (input: ReaderNarrativeInput) => Effect.Effect<string, ReaderRpcError>;
  }
>()("t3/reader/ProjectionService") {}

const decodeWorkerOutput = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const sha = /^[0-9a-f]{40}$/i;
const unavailable = new ReaderRpcError({
  code: "invalid_revision",
  message: "The comparison commits are unavailable locally. Fetch the branch and try again.",
});
class RevisionPair extends Data.Class<{ root: string; base: string; head: string }> {}

export const make = Effect.fn("ProjectionService.make")(function* (
  rootFor: (projectId: ProjectId) => Effect.Effect<string, ReaderRpcError>,
  generate: (
    report: ReaderProjectionReport,
    input: ReaderNarrativeInput,
  ) => Effect.Effect<string, ReaderRpcError>,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const executable = yield* HostProcess.ExecutablePath;
  const bundled = yield* HostProcess.IsExecutable;
  const permits = yield* Semaphore.make(2);
  const facts = yield* Cache.make({
    capacity: 16,
    timeToLive: "5 minutes",
    lookup: Effect.fn("ProjectionService.read")(function* ({ root, base, head }: RevisionPair) {
      // Parsing both revisions of a large repository can block the server heartbeat.
      const failed = new ReaderRpcError({
        code: "internal_error",
        message: "Could not analyze both Git revisions.",
      });
      const result = yield* permits
        .withPermits(1)(
          runner.run({
            command: executable,
            args: [
              ...(bundled ? [] : [readerWorkerEntry]),
              "__reader-job",
              "projection",
              root,
              base,
              head,
            ],
            env: { ELECTRON_RUN_AS_NODE: "1", GIT_NO_LAZY_FETCH: "1" },
            timeout: "3 minutes",
            maxOutputBytes: 32 * 1024 * 1024,
          }),
        )
        .pipe(
          Effect.tapError((error) =>
            Effect.logDebug("Reader comparison failed", { category: error._tag }),
          ),
          Effect.mapError(() => failed),
        );
      if (result.code !== 0 || result.stdoutTruncated) return yield* failed;
      const decoded = yield* decodeWorkerOutput(result.stdout).pipe(
        Effect.tapError(() => Effect.logDebug("Reader comparison returned invalid JSON")),
        Effect.mapError(() => failed),
      );
      if (
        !decoded ||
        typeof decoded !== "object" ||
        !("base" in decoded) ||
        decoded.base !== base ||
        !("head" in decoded) ||
        decoded.head !== head
      )
        return yield* failed;
      return decoded as ProjectionInput;
    }),
  });

  const git = Effect.fn("ProjectionService.git")(function* (cwd: string, args: string[]) {
    const result = yield* runner
      .run({
        command: "git",
        cwd,
        args: [
          "--no-lazy-fetch",
          "--no-optional-locks",
          "--no-replace-objects",
          "--literal-pathspecs",
          ...args,
        ],
        env: {
          GIT_NO_LAZY_FETCH: "1",
          GIT_DIR: undefined,
          GIT_WORK_TREE: undefined,
          GIT_INDEX_FILE: undefined,
          GIT_COMMON_DIR: undefined,
          GIT_OBJECT_DIRECTORY: undefined,
          GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
        },
        timeout: "10 seconds",
        maxOutputBytes: 1024 * 1024,
      })
      .pipe(
        Effect.tapError((error) =>
          Effect.logDebug("Projection Git read failed", { category: error._tag }),
        ),
        Effect.mapError(
          () =>
            new ReaderRpcError({
              code: "internal_error",
              message: "Git read failed or exceeded the size limit.",
            }),
        ),
      );
    return result.code === 0 ? result.stdout : null;
  });
  const resolve = Effect.fn("ProjectionService.resolve")(function* (
    root: string,
    ref: string,
    remoteFirst: boolean,
  ) {
    if (sha.test(ref)) return ref.toLowerCase();
    const relative = /^HEAD(?:\^|~\d{1,5})?$/.test(ref);
    if (
      (!relative && !/^[\p{L}\p{N}_][\p{L}\p{N}._/-]*$/u.test(ref)) ||
      ref.includes("..") ||
      ref.includes("//")
    )
      return yield* unavailable;
    const local = "refs/heads/" + ref;
    const remote = "refs/remotes/origin/" + ref;
    const names =
      relative || /^refs\/(heads|remotes|tags)\//.test(ref)
        ? [ref]
        : ref.startsWith("origin/")
          ? ["refs/remotes/" + ref]
          : remoteFirst
            ? [remote, local]
            : [local, remote, "refs/tags/" + ref, ...(/^[0-9a-f]{7,39}$/i.test(ref) ? [ref] : [])];
    for (const name of names) {
      const commit = (yield* git(root, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        name + "^{commit}",
      ]))?.trim();
      if (commit && sha.test(commit)) return commit;
    }
    return yield* unavailable;
  });
  const get = Effect.fn("ProjectionService.get")(function* (input: ReaderProjectionInput) {
    const root = yield* rootFor(input.projectId);
    const head = yield* resolve(root, input.head, false);
    const candidate =
      input.base === "" ? head : yield* resolve(root, input.base, !!input.mergeBase);
    const base =
      input.base === ""
        ? (yield* git(root, ["rev-parse", "--verify", head + "^1"]))?.trim()
        : input.mergeBase
          ? (yield* git(root, ["merge-base", candidate, head]))?.trim()
          : candidate;
    if (!base || !sha.test(base)) return yield* unavailable;
    const data = yield* Cache.get(facts, new RevisionPair({ root, base, head }));
    return projectChanges(data, {
      ranking: input.ranking ?? true,
      ...(input.weights ? { weights: input.weights } : {}),
    });
  });
  const risk = Effect.fn("ProjectionService.risk")(function* (input: ReaderProjectionInput) {
    return input.ranking === false ? null : (yield* get(input)).level;
  });
  const diff = Effect.fn("ProjectionService.diff")(function* (input: ReaderProjectionDiffInput) {
    const root = yield* rootFor(input.projectId);
    const paths = input.oldPath ? [input.oldPath, input.path] : [input.path];
    if (!sha.test(input.base) || !sha.test(input.head)) return yield* unavailable;
    if (
      paths.some((path) => !isPathWithinWorkspace(root, path) || /^(?:[\\/]|[a-z]:)/i.test(path))
    ) {
      return yield* new ReaderRpcError({
        code: "invalid_path",
        message: "Expected a relative path in this repository.",
      });
    }
    const patch = yield* git(root, [
      "-c",
      "core.quotepath=false",
      "--attr-source=" + input.base,
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
      "--find-renames",
      input.base,
      input.head,
      "--",
      ...paths,
    ]);
    if (patch === null) return yield* unavailable;
    return patch;
  });
  const narrate = Effect.fn("ProjectionService.narrate")(function* (input: ReaderNarrativeInput) {
    return yield* generate(yield* get(input), input);
  });
  return ProjectionService.of({ get, risk, diff, narrate });
});

export const layer = Layer.effect(
  ProjectionService,
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const fs = yield* FileSystem.FileSystem;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    const settings = yield* ServerSettings.ServerSettingsService;
    const generation = yield* TextGeneration.TextGeneration;
    const rootFor = Effect.fn("ProjectionService.rootFor")(function* (projectId: ProjectId) {
      const project = yield* projects
        .getShell(projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(project))
        return yield* new ReaderRpcError({
          code: "workspace_not_found",
          message: "Project unavailable.",
        });
      return project.value.workspaceRoot;
    });
    const generate = Effect.fn("ProjectionService.generate")(function* (
      report: ReaderProjectionReport,
      input: ReaderNarrativeInput,
    ) {
      const fail = new ReaderRpcError({
        code: "internal_error",
        message: "The architecture summary is unavailable. Check the review model and retry.",
      });
      const projectSettings = resolveProjectSettings(
        yield* settings.getSettings.pipe(Effect.mapError(() => fail)),
        input.projectId,
      ).settings;
      const modelSelection = ServerSettings.resolveReviewGuideModelSelection(
        projectSettings,
        yield* providers.getProviders,
        input.projectId,
      );
      const cwd = yield* fs
        .makeTempDirectoryScoped({ prefix: "reader-narrative-" })
        .pipe(Effect.mapError(() => fail));
      const result = yield* generation
        .generatePrContent({
          cwd,
          modelSelection,
          projectId: input.projectId,
          ...projectionNarrativeInput(report, input.description),
        })
        .pipe(
          Effect.timeout("60 seconds"),
          Effect.mapError(() => fail),
        );
      if (!result.body.trim()) return yield* fail;
      return result.body.trim().slice(0, 2000);
    }, Effect.scoped);
    return yield* make(rootFor, generate);
  }),
);
