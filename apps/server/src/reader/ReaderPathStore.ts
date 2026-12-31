import { ReaderAction, ReaderTour, type ReaderPathEdit, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const actionJson = Schema.fromJsonString(ReaderAction);
const decodeAction = Schema.decodeEffect(actionJson);
const encodeAction = Schema.encodeEffect(actionJson);
const tourJson = Schema.fromJsonString(ReaderTour);
const decodeTourJson = Schema.decodeUnknownEffect(tourJson);
const encodeTourJson = Schema.encodeEffect(tourJson);

export const makePathStore = Effect.fn("ReaderDatabase.makePathStore")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS reader_path (
    id INTEGER PRIMARY KEY AUTOINCREMENT, workspace TEXT NOT NULL, thread_id TEXT,
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), action TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS reader_path_workspace ON reader_path(workspace, id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS reader_node_threads (
    workspace TEXT NOT NULL, node_id TEXT NOT NULL, thread_id TEXT NOT NULL,
    PRIMARY KEY(workspace, node_id, thread_id)
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS reader_codemaps (
    tour_id TEXT PRIMARY KEY,
    workspace_root TEXT NOT NULL,
    thread_id TEXT,
    title TEXT NOT NULL,
    question TEXT NOT NULL,
    record TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS reader_codemaps_workspace
    ON reader_codemaps(workspace_root, updated_at DESC)`;

  const list = Effect.fn("ReaderDatabase.getPath")(function* (workspace: string) {
    const rows = yield* sql<{ id: number; at: string; thread_id: ThreadId | null; action: string }>`
      SELECT id, at, thread_id, action FROM reader_path WHERE workspace = ${workspace} ORDER BY id`;
    return yield* Effect.forEach(rows, ({ id, at, thread_id, action }) =>
      decodeAction(action).pipe(Effect.map((item) => ({ ...item, at, id, threadId: thread_id }))),
    );
  });

  const nodeThreads = Effect.fn("ReaderDatabase.nodeThreads")(function* (
    workspace: string,
    nodeId: string,
  ) {
    const rows = yield* sql<{ thread_id: ThreadId }>`
      SELECT thread_id FROM reader_node_threads WHERE workspace = ${workspace} AND node_id = ${nodeId}`;
    return rows.map((row) => row.thread_id);
  });

  const edit = Effect.fn("ReaderDatabase.editPath")(function* (
    workspace: string,
    { threadId, action }: ReaderPathEdit,
  ) {
    if (action.kind === "remove") {
      yield* sql`DELETE FROM reader_path WHERE workspace = ${workspace} AND id = ${action.id}`;
      return;
    }
    if (action.kind === "unlink") {
      yield* sql`DELETE FROM reader_node_threads WHERE workspace = ${workspace} AND node_id = ${action.nodeId} AND thread_id = ${threadId}`;
      return;
    }
    if (action.kind === "link" || (action.kind === "ask" && action.nodeId)) {
      yield* sql`INSERT OR IGNORE INTO reader_node_threads VALUES (${workspace}, ${action.nodeId}, ${threadId})`;
    }
    if (action.kind === "link") return;
    const json = yield* encodeAction(action);
    yield* sql`INSERT INTO reader_path(workspace, thread_id, action) VALUES (${workspace}, ${threadId}, ${json})`;
  }, sql.withTransaction);

  const saveCachedCodemap = Effect.fn("ReaderDatabase.saveCachedCodemap")(function* (
    workspaceRoot: string,
    threadId: ThreadId,
    tour: ReaderTour,
  ) {
    if (!tour.codemap) return;
    const record = yield* encodeTourJson(tour);
    yield* sql`INSERT INTO reader_codemaps (tour_id, workspace_root, thread_id, title, question, record)
      VALUES (${tour.id}, ${workspaceRoot}, ${threadId}, ${tour.title}, ${tour.codemap.question}, ${record})
      ON CONFLICT(tour_id) DO UPDATE SET
        workspace_root = excluded.workspace_root,
        thread_id = excluded.thread_id,
        title = excluded.title,
        question = excluded.question,
        record = excluded.record,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
  });

  const getCachedCodemap = Effect.fn("ReaderDatabase.getCachedCodemap")(function* (
    workspaceRoot: string,
    tourId: string,
  ) {
    const [row] = yield* sql<{ record: string }>`
      SELECT record FROM reader_codemaps
      WHERE tour_id = ${tourId} AND workspace_root = ${workspaceRoot}`;
    if (!row) return null;
    return yield* decodeTourJson(row.record).pipe(Effect.orElseSucceed(() => null));
  });

  const listCachedCodemaps = Effect.fn("ReaderDatabase.listCachedCodemaps")(function* (
    workspaceRoot: string,
  ) {
    const rows = yield* sql<{ tour_id: string; title: string; question: string }>`
      SELECT tour_id, title, question FROM reader_codemaps
      WHERE workspace_root = ${workspaceRoot}
      ORDER BY updated_at DESC, rowid DESC`;
    return rows.map((row) => ({
      id: row.tour_id,
      title: row.title,
      question: row.question,
      temporary: true,
    }));
  });

  const deleteCachedCodemap = Effect.fn("ReaderDatabase.deleteCachedCodemap")(function* (
    tourId: string,
  ) {
    yield* sql`DELETE FROM reader_codemaps WHERE tour_id = ${tourId}`;
  });

  const detach = Effect.fn("ReaderDatabase.detachThread")(function* (threadId: ThreadId) {
    yield* sql`DELETE FROM reader_node_threads WHERE thread_id = ${threadId}`;
    yield* sql`UPDATE reader_path SET thread_id = NULL WHERE thread_id = ${threadId}`;
    yield* sql`UPDATE reader_codemaps SET thread_id = NULL WHERE thread_id = ${threadId}`;
  }, sql.withTransaction);

  return {
    list,
    nodeThreads,
    edit,
    detach,
    saveCachedCodemap,
    getCachedCodemap,
    listCachedCodemaps,
    deleteCachedCodemap,
  };
});
