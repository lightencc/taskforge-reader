import {
  ReaderRpcError,
  type ReaderAtlasInput,
  type ReaderCodeIndexAction,
  type ReaderCodeQuery,
  type ReaderCodeRead,
  type ReaderSymbolWikiInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { checkAtlasWorkspace } from "../ReaderAtlas.ts";
import { CodeIntelligence } from "./engine.ts";
import { makeSymbolWikiGenerator } from "./symbolWikiArticle.ts";

const unavailable = () =>
  new ReaderRpcError({
    code: "workspace_not_found",
    message: "请在已登记的 Git 工作区中打开 Reader。",
  });
const storage = () =>
  new ReaderRpcError({
    code: "storage_error",
    message: "无法访问本地代码索引，请检查工作区和索引状态。",
  });

export const makeCodeIntelligence = Effect.fn("ReaderService.makeCodeIntelligence")(function* (
  stateDir: string | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const home = stateDir ?? (yield* fs.makeTempDirectoryScoped().pipe(Effect.orDie));
  const index = yield* Effect.acquireRelease(
    Effect.sync(() => new CodeIntelligence(path.join(home, "code-index"))),
    (value) => Effect.promise(() => value.close()).pipe(Effect.ignoreCause),
  );
  const generateLiveSymbolWiki = yield* makeSymbolWikiGenerator(index);
  const rootFor = Effect.fnUntraced(function* (
    projectId: ReaderAtlasInput["projectId"],
    threadId?: ThreadId,
  ) {
    const shell = threadId
      ? yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable))
      : null;
    if (threadId && (!shell || shell.deletedAt != null || shell.projectId !== projectId))
      return yield* unavailable();
    const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) return yield* unavailable();
    return yield* fs
      .realPath(shell?.worktreePath ?? project.value.workspaceRoot)
      .pipe(Effect.mapError(unavailable));
  });
  const target = Effect.fnUntraced(function* (input: ReaderAtlasInput) {
    return yield* checkAtlasWorkspace(input, yield* rootFor(input.projectId, input.threadId), fs);
  });
  const threadRoot = Effect.fnUntraced(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
    if (!shell || shell.deletedAt != null) return yield* unavailable();
    return yield* rootFor(shell.projectId, threadId);
  });
  let topology: number | undefined;
  const onboard = Effect.fn("ReaderService.onboardCodeIndex")(function* () {
    const next = yield* projects.topologyRevision;
    if (topology === next) return;
    const shells = yield* projects.listShells();
    const roots = yield* Effect.forEach(
      shells,
      (shell) => fs.realPath(shell.workspaceRoot).pipe(Effect.option),
      { concurrency: 4 },
    );
    index.onboard(roots.flatMap((root) => (Option.isSome(root) ? [root.value] : [])));
    topology = next;
  });
  return {
    startCodeIndexOnboarding: () =>
      onboard().pipe(
        Effect.ignore,
        Effect.repeat(Schedule.spaced("10 seconds")),
        Effect.forkScoped,
      ),
    codeIndexStatus: Effect.fn("ReaderService.codeIndexStatus")(function* (
      input: ReaderAtlasInput,
    ) {
      return index.status((yield* target(input)).root);
    }),
    codeIndexAction: Effect.fn("ReaderService.codeIndexAction")(function* (
      input: ReaderCodeIndexAction,
    ) {
      const { root } = yield* target(input);
      return yield* Effect.tryPromise({
        try: () => index.action(root, input.action),
        catch: storage,
      });
    }),
    queryThreadCode: Effect.fn("ReaderService.queryThreadCode")(function* (
      threadId: ThreadId,
      input: ReaderCodeQuery,
      references: "exact" | "allow-text" = "exact",
    ) {
      const root = yield* threadRoot(threadId);
      return yield* Effect.tryPromise({
        try: (signal) => index.query(root, input, signal, references),
        catch: storage,
      });
    }),
    queryWorkspaceCode: Effect.fn("ReaderService.queryWorkspaceCode")(function* (
      input: ReaderAtlasInput & { query: ReaderCodeQuery },
    ) {
      const { root } = yield* target(input);
      return yield* Effect.tryPromise({
        try: (signal) => index.query(root, input.query, signal),
        catch: storage,
      });
    }),
    generateSymbolWiki: Effect.fn("ReaderService.generateSymbolWiki")(function* (
      input: ReaderSymbolWikiInput,
    ) {
      const { root } = yield* target(input);
      return yield* generateLiveSymbolWiki(root, input);
    }),
    readThreadCode: Effect.fn("ReaderService.readThreadCode")(function* (
      threadId: ThreadId,
      input: ReaderCodeRead,
    ) {
      const root = yield* threadRoot(threadId);
      return yield* Effect.tryPromise({
        try: (signal) => index.read(root, input, signal),
        catch: storage,
      });
    }),
  };
});
