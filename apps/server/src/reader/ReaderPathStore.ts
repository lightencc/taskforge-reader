import { ReaderAction, type ReaderPathEdit, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const actionJson = Schema.fromJsonString(ReaderAction);
const decodeAction = Schema.decodeEffect(actionJson);
const encodeAction = Schema.encodeEffect(actionJson);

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

  const detach = Effect.fn("ReaderDatabase.detachThread")(function* (threadId: ThreadId) {
    yield* sql`DELETE FROM reader_node_threads WHERE thread_id = ${threadId}`;
    yield* sql`UPDATE reader_path SET thread_id = NULL WHERE thread_id = ${threadId}`;
  }, sql.withTransaction);

  return { list, nodeThreads, edit, detach };
});
