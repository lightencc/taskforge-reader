import {
  parseReaderYaml,
  stringifyReaderYaml,
  validateRepoRelativePath,
  validateRevision,
} from "@taskforge-reader/core";
import {
  type ProjectId,
  ReaderRpcError,
  type ReaderResolveCodeRefInput,
  type ReaderResolveCodeRefResult,
  ReaderTour,
  type ReaderPathAnchor,
  type ReaderPathEdit,
  type ReaderTourInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import { resolveHeadCommit } from "./readerGit.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ReaderDatabase from "./ReaderDatabase.ts";

const storageError = () =>
  new ReaderRpcError({
    code: "storage_error",
    message: "Could not access the reading path or tour.",
  });
const invalidPath = () =>
  new ReaderRpcError({ code: "invalid_path", message: "Invalid Reader tour or code location." });
const invalidTour = (message: string) => new ReaderRpcError({ code: "invalid_path", message });
const decodeTour = Schema.decodeUnknownEffect(ReaderTour);
const encodeWorkspace = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const maxBytes = 1024 * 1024;

const checkAnchors = Effect.fn("ReaderPaths.checkAnchors")(function* (
  anchors: readonly ReaderPathAnchor[],
) {
  for (const anchor of anchors) {
    if (
      !validateRepoRelativePath(anchor.path).ok ||
      (anchor.endLine !== undefined && anchor.endLine < anchor.startLine)
    )
      return yield* invalidPath();
    const commit = anchor.rev?.commit;
    if (commit != null && !validateRevision(commit))
      return yield* new ReaderRpcError({
        code: "invalid_revision",
        message: "Invalid anchor revision.",
      });
  }
});

function codemapValidationError(tour: ReaderTourInput): string | null {
  const map = tour.codemap;
  if (!map) return null;
  if (tour.steps.length > 50) return `Codemap allows at most 50 steps (got ${tour.steps.length}).`;
  const ids = new Set<string>();
  for (const step of tour.steps) {
    if (!step.id) return "Every Codemap step requires a unique non-empty id.";
    if (ids.has(step.id)) return `Duplicate Codemap step id "${step.id}".`;
    ids.add(step.id);
    if (step.anchors.length !== 1)
      return `Codemap step "${step.id}" must have exactly 1 anchor (got ${step.anchors.length}).`;
    if (!step.summary.trim()) return `Codemap step "${step.id}" requires a non-empty summary.`;
  }
  const seenRefs = new Set<string>();
  for (const [index, chapter] of map.chapters.entries()) {
    if (!chapter.branches.some((branch) => branch.refs.length > 0))
      return `Codemap chapter ${index + 1} must reference at least one step id in branches[].refs.`;
    for (const branch of chapter.branches) {
      if (branch.refs.length === 0 && !branch.path.some((segment) => segment.trim().length > 0))
        return `Codemap chapter ${index + 1} has an empty branch with no path segments or refs.`;
      for (const ref of branch.refs) {
        if (!ids.has(ref)) return `Codemap branch references unknown step id "${ref}".`;
        if (seenRefs.has(ref))
          return `Codemap step id "${ref}" appears in branches[].refs more than once (must appear once).`;
        seenRefs.add(ref);
      }
    }
  }
  for (const id of ids) {
    if (!seenRefs.has(id))
      return `Codemap step id "${id}" is missing from chapters[].branches[].refs.`;
  }
  for (const item of map.answer) {
    for (const ref of item.refs) {
      if (!ids.has(ref)) return `Codemap answer references unknown step id "${ref}".`;
    }
  }
  return null;
}

function validMap(tour: ReaderTourInput) {
  return codemapValidationError(tour) === null;
}

export const makeReaderPaths = Effect.fn("ReaderPaths.make")(function* (
  resolve: (
    input: ReaderResolveCodeRefInput,
  ) => Effect.Effect<ReaderResolveCodeRefResult, ReaderRpcError>,
) {
  const store = (yield* ReaderDatabase.ReaderDatabase).paths;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const runner = yield* ProcessRunner.ProcessRunner;
  const temporary = new Map<string, { threadId: ThreadId; root: string; tour: ReaderTour }>();

  const workspace = Effect.fn("ReaderPaths.workspace")(function* (
    threadId: ThreadId,
    projectId?: ProjectId,
  ) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(storageError));
    const missing = new ReaderRpcError({
      code: "workspace_not_found",
      message: "No active Reader workspace.",
    });
    const activeShell = shell && shell.archivedAt == null && shell.deletedAt == null ? shell : null;
    const resolvedProjectId = activeShell?.projectId ?? projectId;
    if (!resolvedProjectId) return yield* missing;
    const root =
      activeShell?.worktreePath ??
      Option.getOrUndefined(
        yield* projects.getById(resolvedProjectId).pipe(Effect.mapError(storageError)),
      )?.workspaceRoot;
    if (!root) return yield* missing;
    const realRoot = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root));
    return {
      key: yield* encodeWorkspace([resolvedProjectId, root]).pipe(Effect.mapError(storageError)),
      root,
      realRoot,
      shell: activeShell,
    };
  });

  const getPath = Effect.fn("ReaderPaths.getPath")(function* (threadId: ThreadId) {
    return yield* store.list((yield* workspace(threadId)).key).pipe(Effect.mapError(storageError));
  });

  const nodeThreads = Effect.fn("ReaderPaths.nodeThreads")(function* (
    threadId: ThreadId,
    nodeId: string,
  ) {
    return yield* store
      .nodeThreads((yield* workspace(threadId)).key, nodeId)
      .pipe(Effect.mapError(storageError));
  });

  const editPath = Effect.fn("ReaderPaths.editPath")(function* (input: ReaderPathEdit) {
    if ("anchors" in input.action) yield* checkAnchors(input.action.anchors ?? []);
    return yield* store
      .edit((yield* workspace(input.threadId)).key, input)
      .pipe(Effect.mapError(storageError));
  });

  const detach = Effect.fn("ReaderPaths.detach")(function* (threadId: ThreadId) {
    for (const [id, entry] of temporary) if (entry.threadId === threadId) temporary.delete(id);
    yield* store.detach(threadId).pipe(Effect.mapError(storageError));
  });

  const directory = Effect.fn("ReaderPaths.directory")(
    function* (root: string, create: boolean) {
      let dir = yield* fs.realPath(root);
      for (const name of [".reader", "tours"]) {
        dir = path.join(dir, name);
        if (create && !(yield* fs.exists(dir)))
          yield* fs.makeDirectory(dir).pipe(
            Effect.catchIf(
              (error) => error.reason._tag === "AlreadyExists",
              () => Effect.void,
            ),
          );
        if ((yield* fs.realPath(dir)) !== dir) return yield* invalidPath();
      }
      return dir;
    },
    Effect.mapError((error) => (error._tag === "ReaderRpcError" ? error : storageError())),
  );

  const writeTour = Effect.fn("ReaderPaths.writeTour")(function* (root: string, tour: ReaderTour) {
    const contents = stringifyReaderYaml(tour);
    if (new TextEncoder().encode(contents).length > maxBytes) return yield* invalidPath();
    const dir = yield* directory(root, true);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const staging = yield* fs.makeTempDirectoryScoped({ directory: dir });
        const file = path.join(staging, "tour.yaml");
        yield* fs.writeFileString(file, contents, { flag: "wx" });
        yield* fs.rename(file, path.join(dir, tour.id + ".yaml"));
      }),
    ).pipe(Effect.mapError(storageError));
  });

  const saveTour = Effect.fn("ReaderPaths.saveTour")(function* (
    threadId: ThreadId,
    input: ReaderTourInput,
    createdBy: ReaderTour["createdBy"],
  ) {
    const { root, realRoot, shell } = yield* workspace(threadId);
    if (!shell)
      return yield* new ReaderRpcError({
        code: "workspace_not_found",
        message: "No active Reader workspace.",
      });
    for (const step of input.steps) yield* checkAnchors(step.anchors);
    const mapError = codemapValidationError(input);
    if (mapError) return yield* invalidTour(mapError);
    const commit = input.codemap ? yield* resolveHeadCommit(runner, root) : null;
    const steps = !input.codemap
      ? input.steps
      : yield* Effect.forEach(input.steps, (step) =>
          Effect.gen(function* () {
            const anchor = step.anchors[0]!;
            const { codeRef } = yield* resolve({
              threadId,
              cwd: root,
              path: anchor.path,
              startLine: anchor.startLine,
              endLine: anchor.endLine ?? anchor.startLine,
            });
            if (codeRef.status !== "exact" || !codeRef.snippet.trim())
              return yield* invalidTour(
                `Codemap step "${step.id}" anchor ${anchor.path}:${anchor.startLine}-${anchor.endLine ?? anchor.startLine} could not be resolved in current source (status: ${codeRef.status}).`,
              );
            if (anchor.snippet?.trim() !== codeRef.snippet.trim())
              return yield* invalidTour(
                `Codemap step "${step.id}" snippet does not match ${anchor.path}:${codeRef.startLine}-${codeRef.endLine}. Re-read those exact lines and retry.`,
              );
            if (anchor.snippetHash !== undefined && anchor.snippetHash !== codeRef.snippetHash)
              return yield* invalidTour(
                `Codemap step "${step.id}" snippetHash does not match ${anchor.path}:${codeRef.startLine}-${codeRef.endLine}.`,
              );
            return {
              ...step,
              anchors: [
                {
                  path: codeRef.path,
                  rev: { commit, dirtyHash: null },
                  startLine: codeRef.startLine,
                  endLine: codeRef.endLine,
                  snippet: codeRef.snippet,
                  snippetHash: codeRef.snippetHash,
                  ...(codeRef.contextBefore ? { contextBefore: codeRef.contextBefore } : {}),
                  ...(codeRef.contextAfter ? { contextAfter: codeRef.contextAfter } : {}),
                  sym: codeRef.sym ?? null,
                },
              ],
            };
          }),
        );
    const tour: ReaderTour = {
      ...input,
      steps,
      id: SecureRandom.uuidV4Unsafe(),
      schemaVersion: 1,
      createdBy,
    };
    if (createdBy === "ai" && input.codemap) {
      if (new TextEncoder().encode(stringifyReaderYaml(tour)).length > maxBytes)
        return yield* invalidPath();
      // Persist generated codemaps in local reader.sqlite so they survive restarts without dirtying git.
      yield* store.saveCachedCodemap(realRoot, threadId, tour).pipe(Effect.mapError(storageError));
      return { tourId: tour.id, temporary: true };
    }
    if (
      createdBy === "ai" &&
      (shell.interactionMode !== "default" ||
        !["auto-accept-edits", "auto", "full-access"].includes(shell.runtimeMode))
    ) {
      if (new TextEncoder().encode(stringifyReaderYaml(tour)).length > maxBytes)
        return yield* invalidPath();
      if (temporary.size >= 64) temporary.delete(temporary.keys().next().value!);
      temporary.set(tour.id, { threadId, root: realRoot, tour });
      return { tourId: tour.id, temporary: true };
    }
    yield* writeTour(root, tour);
    return { tourId: tour.id, temporary: false };
  });

  const readTour = Effect.fn("ReaderPaths.readTour")(
    function* (dir: string, tourId: string) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(tourId)) return yield* invalidPath();
      const file = path.join(dir, tourId + ".yaml");
      if ((yield* fs.realPath(file)) !== file) return yield* invalidPath();
      const info = yield* fs.stat(file);
      if (info.type !== "File" || info.size > maxBytes) return yield* invalidPath();
      const contents = yield* fs.readFileString(file);
      const data = yield* Effect.try({ try: () => parseReaderYaml(contents), catch: invalidPath });
      const tour = yield* decodeTour(data).pipe(Effect.mapError(invalidPath));
      if (tour.id !== tourId || !validMap(tour)) return yield* invalidPath();
      for (const step of tour.steps) yield* checkAnchors(step.anchors);
      return tour;
    },
    Effect.mapError((error) => (error._tag === "ReaderRpcError" ? error : storageError())),
  );

  const getTour = Effect.fn("ReaderPaths.getTour")(function* (
    threadId: ThreadId,
    tourId: string,
    projectId?: ProjectId,
  ) {
    const { root, realRoot } = yield* workspace(threadId, projectId);
    const pending = temporary.get(tourId);
    if (pending) {
      if (pending.threadId !== threadId || pending.root !== realRoot) return yield* invalidPath();
      return pending.tour.codemap ? { ...pending.tour, temporary: true } : pending.tour;
    }
    const cached = yield* store
      .getCachedCodemap(realRoot, tourId)
      .pipe(Effect.mapError(storageError));
    if (cached && validMap(cached)) {
      for (const step of cached.steps) yield* checkAnchors(step.anchors);
      return cached.codemap ? { ...cached, temporary: true } : cached;
    }
    return yield* readTour(yield* directory(root, false), tourId);
  });

  const listCodemaps = Effect.fn("ReaderPaths.listCodemaps")(function* (
    threadId: ThreadId,
    projectId?: ProjectId,
  ) {
    const { root, realRoot } = yield* workspace(threadId, projectId);
    const mapsById = new Map<
      string,
      { id: string; title: string; question: string; temporary: boolean }
    >();
    for (const item of yield* store
      .listCachedCodemaps(realRoot)
      .pipe(Effect.mapError(storageError))) {
      mapsById.set(item.id, item);
    }
    if (yield* fs.exists(path.join(root, ".reader", "tours")).pipe(Effect.mapError(storageError))) {
      const dir = yield* directory(root, false);
      for (const file of yield* fs.readDirectory(dir).pipe(Effect.mapError(storageError))) {
        if (!file.endsWith(".yaml")) continue;
        const tour = yield* readTour(dir, file.slice(0, -5)).pipe(Effect.orElseSucceed(() => null));
        if (tour?.codemap && !tour.temporary)
          mapsById.set(tour.id, {
            id: tour.id,
            title: tour.title,
            question: tour.codemap.question,
            temporary: false,
          });
      }
    }
    return Array.from(mapsById.values());
  });

  const saveCodemap = Effect.fn("ReaderPaths.saveCodemap")(function* (
    threadId: ThreadId,
    tourId: string,
    title: string,
    projectId?: ProjectId,
  ) {
    const { root } = yield* workspace(threadId, projectId);
    const tour = yield* getTour(threadId, tourId, projectId);
    if (!tour.codemap) return yield* invalidPath();
    const { temporary: _temporary, ...cleanTour } = tour;
    yield* writeTour(root, { ...cleanTour, title });
    temporary.delete(tourId);
    yield* store.deleteCachedCodemap(tourId).pipe(Effect.mapError(storageError));
  });

  return { listCodemaps, saveCodemap, getPath, editPath, nodeThreads, detach, saveTour, getTour };
});
