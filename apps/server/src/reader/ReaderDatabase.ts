import { MessageId, ReaderCard, ReaderLayout, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makePathStore } from "./ReaderPathStore.ts";
import * as ReaderNoteStore from "./ReaderNoteStore.ts";
import * as ServerConfig from "../config.ts";

export class ReaderDatabaseError extends Schema.TaggedError<ReaderDatabaseError>()(
  "ReaderDatabaseError",
  {
    operation: Schema.Literals(["open", "init", "upsert", "list", "delete"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Reader database operation '${this.operation}' failed.`;
  }
}

export interface ReaderStoredCodeRef {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly linkIndex: number;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly commitSha: string | null;
  readonly dirtyHash: string | null;
  readonly snippetHash: string;
  readonly snippet: string;
  readonly contextBefore: string | null;
  readonly contextAfter: string | null;
  readonly sym: string | null;
  readonly nodeId: string | null;
  readonly updatedAt: string;
}

interface ReaderCodeRefRow {
  readonly thread_id: string;
  readonly message_id: string;
  readonly link_index: number;
  readonly path: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly commit_sha: string | null;
  readonly dirty_hash: string | null;
  readonly snippet_hash: string;
  readonly snippet: string;
  readonly context_before: string | null;
  readonly context_after: string | null;
  readonly sym: string | null;
  readonly node_id: string | null;
  readonly updated_at: string;
}

export class ReaderDatabase extends Context.Service<
  ReaderDatabase,
  {
    readonly saveLayout: (
      threadId: ThreadId,
      clientId: string,
      layout: ReaderLayout,
    ) => Effect.Effect<void, ReaderDatabaseError>;
    readonly getLayout: (
      threadId: ThreadId,
      clientId: string,
    ) => Effect.Effect<ReaderLayout | null, ReaderDatabaseError>;
    readonly saveCard: (
      threadId: ThreadId,
      card: ReaderCard,
    ) => Effect.Effect<boolean, ReaderDatabaseError>;
    readonly listCards: (
      threadId: ThreadId,
    ) => Effect.Effect<readonly ReaderCard[], ReaderDatabaseError>;
    readonly stateDir: string | undefined;
    readonly paths: Effect.Success<ReturnType<typeof makePathStore>>;
    readonly notes: ReaderNoteStore.Store;
    readonly upsertCodeRefs: (
      refs: ReadonlyArray<ReaderStoredCodeRef>,
    ) => Effect.Effect<void, ReaderDatabaseError>;
    readonly listCodeRefs: (
      threadId: ThreadId,
      messageIds?: ReadonlyArray<MessageId>,
    ) => Effect.Effect<ReadonlyArray<ReaderStoredCodeRef>, ReaderDatabaseError>;
    readonly deleteThreadData: (
      threadId: ThreadId,
      reason: "thread.deleted" | "thread.archived",
    ) => Effect.Effect<void, ReaderDatabaseError>;
  }
>()("t3/reader/ReaderDatabase") {}

const toStoredCodeRef = (row: ReaderCodeRefRow): ReaderStoredCodeRef => ({
  threadId: ThreadId.make(row.thread_id),
  messageId: MessageId.make(row.message_id),
  linkIndex: Number(row.link_index),
  path: row.path,
  startLine: Number(row.start_line),
  endLine: Number(row.end_line),
  commitSha: row.commit_sha,
  dirtyHash: row.dirty_hash,
  snippetHash: row.snippet_hash,
  snippet: row.snippet,
  contextBefore: row.context_before,
  contextAfter: row.context_after,
  sym: row.sym,
  nodeId: row.node_id,
  updatedAt: row.updated_at,
});

const makeForFilename = Effect.fn("ReaderDatabase.makeForFilename")(function* (filename: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (filename !== ":memory:") {
    yield* fs
      .makeDirectory(path.dirname(filename), { recursive: true })
      .pipe(Effect.mapError((cause) => new ReaderDatabaseError({ operation: "open", cause })));
  }

  const sqlContext = yield* Layer.build(
    NodeSqliteClient.layer({
      filename,
      ...(filename === ":memory:" ? {} : { spanAttributes: { "db.name": "reader.sqlite" } }),
    }),
  ).pipe(Effect.mapError((cause) => new ReaderDatabaseError({ operation: "open", cause })));
  const sql = Context.get(sqlContext, SqlClient.SqlClient);

  yield* Effect.gen(function* () {
    yield* sql`PRAGMA busy_timeout = 5000;`;
    if (filename !== ":memory:") {
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* sql`PRAGMA synchronous = NORMAL;`;
    }
    yield* sql`
      CREATE TABLE IF NOT EXISTS reader_layouts (
        thread_id TEXT NOT NULL,
        client_id TEXT NOT NULL,
        record TEXT NOT NULL,
        PRIMARY KEY (thread_id, client_id)
      );
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS reader_cards (
        thread_id TEXT NOT NULL,
        card_id TEXT NOT NULL,
        record TEXT NOT NULL,
        PRIMARY KEY (thread_id, card_id)
      );
    `;
    yield* sql`
      CREATE TABLE IF NOT EXISTS reader_code_refs (
        thread_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        link_index INTEGER NOT NULL,
        path TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        commit_sha TEXT,
        dirty_hash TEXT,
        snippet_hash TEXT NOT NULL,
        snippet TEXT NOT NULL,
        context_before TEXT,
        context_after TEXT,
        sym TEXT,
        node_id TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (thread_id, message_id, link_index)
      );
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS idx_reader_code_refs_thread_id
        ON reader_code_refs (thread_id);
    `;
  }).pipe(Effect.mapError((cause) => new ReaderDatabaseError({ operation: "init", cause })));

  const layoutJson = Schema.fromJsonString(ReaderLayout);
  const saveLayout = Effect.fn("ReaderDatabase.saveLayout")(
    function* (threadId: ThreadId, clientId: string, layout: ReaderLayout) {
      const record = yield* Schema.encodeEffect(layoutJson)(layout);
      yield* sql`INSERT INTO reader_layouts(thread_id,client_id,record)
    VALUES (${threadId},${clientId},${record})
    ON CONFLICT(thread_id,client_id) DO UPDATE SET record=excluded.record`;
    },
    Effect.mapError((cause) => new ReaderDatabaseError({ operation: "upsert", cause })),
  );
  const getLayout = Effect.fn("ReaderDatabase.getLayout")(
    function* (threadId: ThreadId, clientId: string) {
      const [row] = yield* sql<{
        record: string;
      }>`SELECT record FROM reader_layouts WHERE thread_id=${threadId} AND client_id=${clientId}`;
      return row ? yield* Schema.decodeEffect(layoutJson)(row.record) : null;
    },
    Effect.mapError((cause) => new ReaderDatabaseError({ operation: "list", cause })),
  );

  const cardJson = Schema.fromJsonString(ReaderCard);
  const encodeCard = Schema.encodeEffect(cardJson);
  const decodeCard = Schema.decodeUnknownEffect(cardJson);
  const saveCard = Effect.fn("ReaderDatabase.saveCard")(
    function* (threadId: ThreadId, card: ReaderCard) {
      const record = yield* encodeCard(card);
      const rows = yield* sql`INSERT INTO reader_cards(thread_id, card_id, record)
      VALUES (${threadId}, ${card.cardId}, ${record}) ON CONFLICT DO NOTHING RETURNING card_id`;
      return rows.length > 0;
    },
    Effect.mapError((cause) => new ReaderDatabaseError({ operation: "upsert", cause })),
  );
  const listCards = Effect.fn("ReaderDatabase.listCards")(
    function* (threadId: ThreadId) {
      const rows = yield* sql<{
        record: string;
      }>`SELECT record FROM reader_cards WHERE thread_id = ${threadId} ORDER BY rowid`;
      return yield* Effect.forEach(rows, ({ record }) => decodeCard(record));
    },
    Effect.mapError((cause) => new ReaderDatabaseError({ operation: "list", cause })),
  );

  const upsertCodeRefs: ReaderDatabase["Service"]["upsertCodeRefs"] = Effect.fn(
    "ReaderDatabase.upsertCodeRefs",
  )(function* (refs) {
    if (refs.length === 0) return;
    yield* sql
      .withTransaction(
        Effect.forEach(
          refs,
          (ref) => sql`
            INSERT INTO reader_code_refs (
              thread_id,
              message_id,
              link_index,
              path,
              start_line,
              end_line,
              commit_sha,
              dirty_hash,
              snippet_hash,
              snippet,
              context_before,
              context_after,
              sym,
              node_id,
              updated_at
            )
            VALUES (
              ${ref.threadId},
              ${ref.messageId},
              ${ref.linkIndex},
              ${ref.path},
              ${ref.startLine},
              ${ref.endLine},
              ${ref.commitSha},
              ${ref.dirtyHash},
              ${ref.snippetHash},
              ${ref.snippet},
              ${ref.contextBefore},
              ${ref.contextAfter},
              ${ref.sym},
              ${ref.nodeId},
              ${ref.updatedAt}
            )
            ON CONFLICT(thread_id, message_id, link_index) DO UPDATE SET
              path = excluded.path,
              start_line = excluded.start_line,
              end_line = excluded.end_line,
              commit_sha = excluded.commit_sha,
              dirty_hash = excluded.dirty_hash,
              snippet_hash = excluded.snippet_hash,
              snippet = excluded.snippet,
              context_before = excluded.context_before,
              context_after = excluded.context_after,
              sym = COALESCE(excluded.sym, reader_code_refs.sym),
              node_id = COALESCE(excluded.node_id, reader_code_refs.node_id),
              updated_at = excluded.updated_at;
          `,
          { discard: true },
        ),
      )
      .pipe(Effect.mapError((cause) => new ReaderDatabaseError({ operation: "upsert", cause })));
  });

  const listCodeRefs: ReaderDatabase["Service"]["listCodeRefs"] = Effect.fn(
    "ReaderDatabase.listCodeRefs",
  )(function* (threadId, messageIds) {
    if (messageIds !== undefined && messageIds.length === 0) return [];
    const rows = yield* sql<ReaderCodeRefRow>`
      SELECT
        thread_id,
        message_id,
        link_index,
        path,
        start_line,
        end_line,
        commit_sha,
        dirty_hash,
        snippet_hash,
        snippet,
        context_before,
        context_after,
        sym,
        node_id,
        updated_at
      FROM reader_code_refs
      WHERE thread_id = ${threadId}
      ORDER BY message_id ASC, link_index ASC;
    `.pipe(Effect.mapError((cause) => new ReaderDatabaseError({ operation: "list", cause })));
    const stored = rows.map(toStoredCodeRef);
    if (messageIds === undefined) return stored;
    const allowed = new Set<string>(messageIds);
    return stored.filter((row) => allowed.has(row.messageId));
  });

  const deleteThreadData: ReaderDatabase["Service"]["deleteThreadData"] = Effect.fn(
    "ReaderDatabase.deleteThreadData",
  )(function* (threadId, reason) {
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM reader_code_refs WHERE thread_id = ${threadId};`;
          if (reason === "thread.deleted") {
            yield* sql`DELETE FROM reader_layouts WHERE thread_id = ${threadId};`;
            yield* sql`DELETE FROM reader_cards WHERE thread_id = ${threadId};`;
          }
        }),
      )
      .pipe(Effect.mapError((cause) => new ReaderDatabaseError({ operation: "delete", cause })));
  });

  const paths = yield* makePathStore(sql).pipe(
    Effect.mapError((cause) => new ReaderDatabaseError({ operation: "init", cause })),
  );
  const notes = yield* ReaderNoteStore.make(sql).pipe(
    Effect.mapError((cause) => new ReaderDatabaseError({ operation: "init", cause })),
  );
  return ReaderDatabase.of({
    saveLayout,
    getLayout,
    saveCard,
    listCards,
    stateDir: filename === ":memory:" ? undefined : path.dirname(filename),
    paths,
    notes,
    upsertCodeRefs,
    listCodeRefs,
    deleteThreadData,
  });
});

export const layerFromPath = (filename: string) =>
  Layer.effect(ReaderDatabase, makeForFilename(filename));

export const layerMemory = layerFromPath(":memory:");

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return layerFromPath(path.join(config.stateDir, "reader.sqlite"));
  }),
);
