import {
  parseReaderYaml,
  stringifyReaderYaml,
  validateRepoRelativePath,
  validateRevision,
} from "@taskforge-reader/core";
import {
  ReaderRpcError,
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
import * as ProjectService from "../project/ProjectService.ts";
import * as ReaderDatabase from "./ReaderDatabase.ts";

const storageError = () =>
  new ReaderRpcError({
    code: "storage_error",
    message: "Could not access the reading path or tour.",
  });
const invalidPath = () =>
  new ReaderRpcError({ code: "invalid_path", message: "Invalid Reader tour or code location." });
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

export const makeReaderPaths = Effect.fn("ReaderPaths.make")(function* () {
  const store = (yield* ReaderDatabase.ReaderDatabase).paths;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const temporary = new Map<string, { threadId: ThreadId; tour: ReaderTour }>();

  const workspace = Effect.fn("ReaderPaths.workspace")(function* (threadId: ThreadId) {
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(storageError));
    const missing = new ReaderRpcError({
      code: "workspace_not_found",
      message: "No active Reader workspace.",
    });
    if (!shell || shell.archivedAt != null || shell.deletedAt != null) return yield* missing;
    const root =
      shell.worktreePath ??
      Option.getOrUndefined(
        yield* projects.getById(shell.projectId).pipe(Effect.mapError(storageError)),
      )?.workspaceRoot;
    if (!root) return yield* missing;
    return {
      key: yield* encodeWorkspace([shell.projectId, root]).pipe(Effect.mapError(storageError)),
      root,
      shell,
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

  const saveTour = Effect.fn("ReaderPaths.saveTour")(function* (
    threadId: ThreadId,
    input: ReaderTourInput,
    createdBy: ReaderTour["createdBy"],
  ) {
    const { root, shell } = yield* workspace(threadId);
    for (const step of input.steps) yield* checkAnchors(step.anchors);
    const tour: ReaderTour = {
      ...input,
      id: SecureRandom.uuidV4Unsafe(),
      schemaVersion: 1,
      createdBy,
    };
    const contents = stringifyReaderYaml(tour);
    if (new TextEncoder().encode(contents).length > maxBytes) return yield* invalidPath();
    if (
      createdBy === "ai" &&
      (shell.interactionMode !== "default" ||
        !["auto-accept-edits", "auto", "full-access"].includes(shell.runtimeMode))
    ) {
      if (temporary.size >= 64) temporary.delete(temporary.keys().next().value!);
      temporary.set(tour.id, { threadId, tour });
      return { tourId: tour.id, temporary: true };
    }
    const dir = yield* directory(root, true);
    yield* Effect.scoped(
      Effect.gen(function* () {
        const staging = yield* fs.makeTempDirectoryScoped({ directory: dir });
        const file = path.join(staging, "tour.yaml");
        yield* fs.writeFileString(file, contents, { flag: "wx" });
        yield* fs.rename(file, path.join(dir, tour.id + ".yaml"));
      }),
    ).pipe(Effect.mapError(storageError));
    return { tourId: tour.id, temporary: false };
  });

  const getTour = Effect.fn("ReaderPaths.getTour")(
    function* (threadId: ThreadId, tourId: string) {
      const { root } = yield* workspace(threadId);
      const pending = temporary.get(tourId);
      if (pending) {
        if (pending.threadId !== threadId) return yield* invalidPath();
        return pending.tour;
      }
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(tourId)) return yield* invalidPath();
      const file = path.join(yield* directory(root, false), tourId + ".yaml");
      if ((yield* fs.realPath(file)) !== file) return yield* invalidPath();
      const info = yield* fs.stat(file);
      if (info.type !== "File" || info.size > maxBytes) return yield* invalidPath();
      const contents = yield* fs.readFileString(file);
      const data = yield* Effect.try({ try: () => parseReaderYaml(contents), catch: invalidPath });
      const tour = yield* decodeTour(data).pipe(Effect.mapError(invalidPath));
      if (tour.id !== tourId) return yield* invalidPath();
      for (const step of tour.steps) yield* checkAnchors(step.anchors);
      return tour;
    },
    Effect.mapError((error) => (error._tag === "ReaderRpcError" ? error : storageError())),
  );

  return { getPath, editPath, nodeThreads, detach, saveTour, getTour };
});
