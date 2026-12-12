import { computeSnippetHash, normalizeSnippet } from "@taskforge/reader-relocation";
import {
  ReaderNote,
  type ReaderCheckAnchorsInput,
  type ReaderCheckAnchorsResult,
  type ReaderResolveCodeRefInput,
  type ReaderResolveCodeRefResult,
  type ReaderNoteEntry,
  type ReaderNoteSelection,
  type ReaderNotesScope,
  type ReaderSaveNoteInput,
  type ReaderShareNoteInput,
  type ReaderDeleteNoteInput,
  ReaderRpcError,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ReaderDatabase from "./ReaderDatabase.ts";
import type { Workspace } from "./ReaderNoteStore.ts";
import { isFileDirtyInGit, resolveHeadCommit, runGit } from "./readerGit.ts";

const missing = new ReaderRpcError({
  code: "workspace_not_found",
  message: "Notes require an active workspace.",
});
const invalid = new ReaderRpcError({ code: "invalid_path", message: "Invalid note or selection." });
const valid = Schema.is(ReaderNote);

export type Notes = Effect.Success<ReturnType<typeof make>>;

export const make = Effect.fn("ReaderNotes.make")(function* (refs: {
  checkAnchors: (
    input: ReaderCheckAnchorsInput,
  ) => Effect.Effect<ReaderCheckAnchorsResult, ReaderRpcError>;
  resolveCodeRef: (
    input: ReaderResolveCodeRefInput,
  ) => Effect.Effect<ReaderResolveCodeRefResult, ReaderRpcError>;
}) {
  const store = (yield* ReaderDatabase.ReaderDatabase).notes;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const changes = yield* PubSub.unbounded<{ key?: string; threadId?: ThreadId }>();
  const mutations = yield* Semaphore.make(1);

  const workspace = Effect.fn("ReaderNotes.workspace")(
    function* (scope: ReaderNotesScope | { threadId: ThreadId }) {
      const thread = scope.threadId ? yield* threads.getThreadShell(scope.threadId) : null;
      if (scope.threadId && !thread) return yield* missing;
      const projectId = "projectId" in scope ? scope.projectId : thread?.projectId;
      if (!projectId || (thread && thread.projectId !== projectId)) return yield* missing;
      const project = Option.getOrNull(yield* projects.getById(projectId));
      if (!project) return yield* missing;
      const root = yield* fs.realPath(thread?.worktreePath ?? project.workspaceRoot);
      if ("workspaceRoot" in scope && (yield* fs.realPath(scope.workspaceRoot)) !== root)
        return yield* missing;
      const repo = yield* runGit(runner, root, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]);
      const repository = repo.ok ? yield* fs.realPath(repo.stdout.trim()) : root;
      return { key: computeSnippetHash(projectId.length + ":" + projectId + repository), root };
    },
    Effect.mapError(() => missing),
  );

  const capture = Effect.fn("ReaderNotes.capture")(function* (
    ws: Workspace,
    selection: ReaderNoteSelection,
    scope: ReaderNotesScope,
  ): Effect.fn.Return<ReaderNote["anchor"], ReaderRpcError> {
    if (selection.kind === "page") {
      if (selection.messageThread && selection.messageThread !== scope.threadId)
        return yield* invalid;
      return {
        ...selection,
        quoteHash: computeSnippetHash(selection.quote.trim().replace(/\s+/g, " ")),
      };
    }
    const [startLine, endLine] = selection.range;
    if (endLine < startLine) return yield* invalid;
    const { codeRef, fileContent } = yield* refs.resolveCodeRef({
      cwd: ws.root,
      path: selection.path,
      startLine,
      endLine,
    });
    const commit = yield* resolveHeadCommit(runner, ws.root);
    const dirty = !commit || (yield* isFileDirtyInGit(runner, ws.root, codeRef.path));
    const snippetHash = computeSnippetHash(normalizeSnippet(selection.snippet, codeRef.path));
    const same = fileContent !== null && codeRef.snippetHash === snippetHash;
    return {
      ...selection,
      path: codeRef.path,
      snippetHash,
      rev: {
        commit,
        dirtyHash: dirty && fileContent !== null ? computeSnippetHash(fileContent) : null,
      },
      ...(same && codeRef.sym ? { sym: codeRef.sym } : {}),
      ...(same && codeRef.contextBefore ? { contextBefore: codeRef.contextBefore } : {}),
      ...(same && codeRef.contextAfter ? { contextAfter: codeRef.contextAfter } : {}),
    };
  });

  const read = Effect.fn("ReaderNotes.read")(function* (ws: Workspace) {
    const rows = yield* store.list(ws);
    const code = rows.flatMap(({ note: { id, anchor: a } }) => {
      if (a.kind === "page") return [];
      if (a.diff && (!/^@@ -\d+,\d+ \+\d+,[1-9]\d* @@/.test(a.diff) || a.diff.includes("\n@@ ")))
        return [];
      return [{ id, anchor: { ...a, startLine: a.range[0], endLine: a.range[1] } }];
    });
    const anchors = code.map((entry) => entry.anchor);
    const results = anchors.length
      ? yield* refs.checkAnchors({ cwd: ws.root, anchors }).pipe(
          Effect.map((batch) => batch.results),
          // One inaccessible path must not invalidate other notes in the batch.
          Effect.catch(() =>
            Effect.forEach(anchors, (anchor) =>
              refs.checkAnchors({ cwd: ws.root, anchors: [anchor] }).pipe(
                Effect.map((batch) => batch.results[0]),
                Effect.orElseSucceed(() => undefined),
              ),
            ),
          ),
        )
      : [];
    const checked = new Map(code.map(({ id }, i) => [id, results[i]]));
    return rows.map(({ note, editable, sharedWithAI }): ReaderNoteEntry => {
      const entry = { ...note, editable, sharedWithAI };
      if (note.anchor.kind === "page") return { ...entry, status: null };
      const result = checked.get(note.id);
      return {
        ...entry,
        status: result?.status ?? "lost",
        ...(result?.resolvedRange && result.resolvedPath
          ? { resolvedRange: result.resolvedRange, resolvedPath: result.resolvedPath }
          : {}),
      };
    });
  });

  const list = Effect.fn("ReaderNotes.list")(function* (scope: ReaderNotesScope) {
    return yield* read(yield* workspace(scope));
  });

  const subscribe = (scope: ReaderNotesScope) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* PubSub.subscribe(changes);
        const ws = yield* workspace(scope);
        return Stream.concat(
          Stream.fromEffect(read(ws)),
          Stream.fromSubscription(queue).pipe(
            Stream.filter(
              (event) =>
                event.key === ws.key ||
                (event.threadId !== undefined && event.threadId === scope.threadId),
            ),
            Stream.mapEffect(() => list(scope)),
          ),
        );
      }),
    );

  const save = Effect.fn("ReaderNotes.save")(function* (input: ReaderSaveNoteInput) {
    const ws = yield* workspace(input);
    const previous = input.id ? yield* store.owned(ws, input.id) : null;
    const anchor = input.selection ? yield* capture(ws, input.selection, input) : previous?.anchor;
    if (!anchor || !input.body.trim()) return yield* invalid;
    const now = DateTime.formatIso(yield* DateTime.now);
    const author =
      previous?.author ??
      (yield* runGit(runner, ws.root, ["var", "GIT_AUTHOR_IDENT"])).stdout
        .replace(/> .*/s, ">")
        .trim();
    const note: ReaderNote = {
      schemaVersion: 1,
      id: previous?.id ?? SecureRandom.uuidV4Unsafe(),
      body: input.body.trim(),
      anchor,
      author: author || "Local",
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      visibility: previous?.visibility ?? "personal",
    };
    if (!valid(note)) return yield* invalid;
    yield* store.write(ws, previous, note);
    yield* PubSub.publish(changes, { key: ws.key });
    return note.id;
  }, mutations.withPermits(1));

  const remove = Effect.fn("ReaderNotes.remove")(function* (input: ReaderDeleteNoteInput) {
    const ws = yield* workspace(input);
    const note = yield* store.owned(ws, input.id);
    yield* store.write(ws, note, null);
    yield* PubSub.publish(changes, { key: ws.key });
  }, mutations.withPermits(1));

  const share = Effect.fn("ReaderNotes.share")(function* (input: ReaderShareNoteInput) {
    const ws = yield* workspace(input);
    const note = yield* store.owned(ws, input.id);
    if (input.action === "share" || input.action === "withdraw") {
      const visibility = input.action === "share" ? "shared" : "personal";
      if (note.visibility === visibility) return;
      yield* store.write(ws, note, {
        ...note,
        visibility,
        updatedAt: DateTime.formatIso(yield* DateTime.now),
      });
    } else {
      if (note.visibility !== "shared") return yield* invalid;
      yield* store.allowAI(ws, note.id, input.action === "allowAI");
    }
    yield* PubSub.publish(changes, { key: ws.key });
  }, mutations.withPermits(1));

  const listForAI = Effect.fn("ReaderNotes.listForAI")(function* (
    threadId: ThreadId,
    offset: number,
  ) {
    const ws = yield* workspace({ threadId });
    const rows = yield* store.list(ws, true);
    const notes = [];
    let remaining = 8000;
    for (const { note } of rows.slice(offset)) {
      const a = note.anchor;
      const source =
        a.kind === "code"
          ? { path: a.path, range: a.range, quote: a.diff ?? a.snippet }
          : { quote: a.quote };
      const item = { id: note.id, body: note.body, nodeId: a.nodeId ?? null, ...source };
      const bytes =
        Buffer.byteLength(item.body + item.quote + (item.nodeId ?? "") + (source.path ?? "")) + 160;
      if (notes.length && bytes > remaining) break;
      remaining -= bytes;
      notes.push(item);
    }
    const next = offset + notes.length;
    return { notes, nextOffset: next < rows.length ? next : null };
  });

  return {
    listNotes: list,
    subscribeNotes: subscribe,
    saveNote: save,
    shareNote: share,
    deleteNote: remove,
    listNotesForAI: listForAI,
    refreshNotes: (threadId: ThreadId) => PubSub.publish(changes, { threadId }),
  };
});
