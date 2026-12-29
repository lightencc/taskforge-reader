import {
  ReaderMemory,
  type ReaderAtlas,
  type ReaderAtlasInput,
  type ReaderAtlasSourceInput,
  type ReaderModelInput,
  type ReaderPublishInput,
  type ReaderRpcError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Semaphore from "effect/Semaphore";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { atlasGit, readBlobs, snapshot } from "./atlasScanGit.ts";
import { safeText, scanAtlas } from "./atlasScan.ts";
import { modelError } from "./readerModelFiles.ts";
import { resolveHeadCommit } from "./readerGit.ts";
import * as ProcessRunner from "../processRunner.ts";

type Workspace = (input: ReaderModelInput) => Effect.Effect<{ root: string }, ReaderRpcError>;
type Snapshot = { atlas: ReaderAtlas; shared: readonly ReaderMemory[] };
export interface AtlasMethods {
  getAtlasSource: (input: ReaderAtlasSourceInput) => Effect.Effect<string, ReaderRpcError>;
  getAtlas: (input: ReaderAtlasInput) => Effect.Effect<Snapshot, ReaderRpcError>;
  publishMemory: (input: ReaderPublishInput) => Effect.Effect<void, ReaderRpcError>;
}

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ReaderMemory));
const encode = Schema.encodeEffect(Schema.fromJsonString(ReaderMemory));
const unsafe = () => modelError("Project memory directory is not accessible.");
const memoryFile = /^([a-zA-Z0-9_-]{1,90})\.json$/;

export const checkAtlasWorkspace = Effect.fn("ReaderService.checkAtlasWorkspace")(function* (
  input: ReaderAtlasInput,
  root: string,
  fs: FileSystem.FileSystem,
) {
  const mismatch = () =>
    modelError("This worktree does not match the active project. Reopen the project.");
  const selected = yield* fs.realPath(input.workspaceRoot).pipe(Effect.mapError(mismatch));
  if (selected === root) return { root };
  if (input.threadId) return yield* mismatch();
  // A draft has no server thread yet. Its path must be registered by the project itself.
  const paths = yield* Effect.tryPromise({
    try: async (signal) =>
      (
        await atlasGit(
          root,
          AbortSignal.any([signal, AbortSignal.timeout(4000)]),
        )(["worktree", "list", "--porcelain", "-z"])
      )
        .toString()
        .split("\0\0"),
    catch: mismatch,
  });
  if (
    !paths.some(
      (entry) => entry.split("\0")[0] === "worktree " + selected && !entry.includes("\0prunable "),
    )
  )
    return yield* mismatch();
  return { root: selected };
});

export const makeAtlas = Effect.fn("ReaderService.makeAtlas")(function* (
  resolveWorkspace: Workspace,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;

  const writes = yield* Semaphore.make(1);
  const workspace = Effect.fnUntraced(function* (input: ReaderAtlasInput) {
    const { root } = yield* resolveWorkspace(input);
    return yield* checkAtlasWorkspace(input, root, fs);
  });
  const directory = Effect.fnUntraced(function* (root: string, create: boolean) {
    let dir = root;
    for (const part of [".taskforge-reader", "memory"]) {
      dir = path.join(dir, part);
      if (!(yield* fs.exists(dir))) {
        if (!create) return null;
        yield* fs.makeDirectory(dir);
      }
      if ((yield* fs.lstat(dir)).type !== "Directory" || (yield* fs.realPath(dir)) !== dir)
        return yield* unsafe();
    }
    return dir;
  }, Effect.mapError(unsafe));

  const maximumRecords = 300;
  const maximumBytes = 2_000_000;
  const readShared = Effect.fnUntraced(function* (root: string, reserve = 0) {
    const dir = yield* directory(root, false);
    const shared: ReaderMemory[] = [];
    if (!dir) return shared;
    const names = (yield* fs.readDirectory(dir)).filter((name) => memoryFile.test(name)).sort();
    const capacity = () =>
      modelError("Project memory is full. Archive older entries before sharing.");
    if (reserve && names.length >= maximumRecords) return yield* capacity();
    let bytes = reserve;
    for (const name of names.slice(0, maximumRecords)) {
      const file = path.join(dir, name);
      const record = yield* Effect.gen(function* () {
        const info = yield* fs.lstat(file);
        if (
          info.type !== "File" ||
          Number(info.size) > 512000 ||
          (yield* fs.realPath(file)) !== file
        )
          return;
        bytes += Number(info.size);
        if (bytes > maximumBytes || reserve) return;
        return yield* decode(yield* fs.readFileString(file));
      }).pipe(Effect.orElseSucceed(() => undefined));
      if (record && record.id + ".json" === name) shared.push(record);
    }
    if (reserve && bytes > maximumBytes) return yield* capacity();
    return shared.sort((a, b) => b.createdAt - a.createdAt);
  }, Effect.mapError(unsafe));

  // Only expose files already accepted by the scanner for this exact repository revision.
  const indexed = new Map<string, Map<string, ReaderAtlas["sources"][number]["kind"]>>();
  const remember = (root: string, atlas: ReaderAtlas) => {
    const key = root + "\0" + atlas.head;
    indexed.set(key, new Map(atlas.sources.map((s) => [s.path, s.kind])));
    if (indexed.size > 8) indexed.delete(indexed.keys().next().value!);
  };
  const getAtlasSource = Effect.fn("ReaderService.getAtlasSource")(function* (
    input: ReaderAtlasSourceInput,
  ) {
    const { root } = yield* workspace(input);
    return yield* Effect.tryPromise({
      try: async (signal) => {
        const git = atlasGit(root, AbortSignal.any([signal, AbortSignal.timeout(8000)]));
        const key = root + "\0" + input.head;
        if (!indexed.has(key)) remember(root, await scanAtlas(root, signal));
        const kind = indexed.get(key)?.get(input.path);
        if (!kind) throw new Error("unindexed");
        const { head, entries } = await snapshot(git);
        const file = entries.find((e) => e.path === input.path);
        if (head !== input.head || !file) throw new Error("stale");
        const raw = (await readBlobs(git, [file])).get(file.path);
        const safe = raw && safeText(kind, raw);
        if (!safe) throw new Error("unavailable");
        return safe;
      },
      catch: () => modelError("Cannot read this source at the selected revision."),
    });
  });
  const getAtlas = Effect.fn("ReaderService.getAtlas")(function* (input: ReaderAtlasInput) {
    const { root } = yield* workspace(input);
    const atlas = yield* Effect.tryPromise({
      try: (signal) => scanAtlas(root, signal),
      catch: () => modelError("Could not read the local Git snapshot."),
    });
    remember(root, atlas);
    const shared = yield* readShared(root);
    return { atlas, shared };
  });
  const publishMemory = Effect.fn("ReaderService.publishMemory")(function* (
    input: ReaderPublishInput,
  ) {
    const { root } = yield* workspace(input);
    if ((yield* resolveHeadCommit(runner, root)) !== input.item.head)
      return yield* modelError("Reload the map before publishing across revisions.");
    const text = yield* encode(input.item).pipe(Effect.mapError(unsafe));
    const dir = yield* directory(root, true);
    if (!dir) return yield* unsafe();
    yield* readShared(root, new TextEncoder().encode(text + "\n").length);
    yield* fs
      .writeFileString(path.join(dir, input.item.id + ".json"), text + "\n", { flag: "wx" })
      .pipe(
        Effect.mapError(() => modelError("Memory already exists or the workspace is read-only.")),
      );
  }, writes.withPermits(1));
  return { getAtlas, getAtlasSource, publishMemory } satisfies AtlasMethods;
});
