import {
  computeSnippetHash,
  isPathWithinWorkspace,
  isValidRevisionRef,
  normalizeSnippet,
} from "@taskforge/reader-relocation";
import { ReaderNote, ReaderRpcError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import { parse, stringify } from "yaml";

export interface Workspace {
  readonly key: string;
  readonly root: string;
}

interface LocalRow {
  readonly id: string;
  readonly personal: string | null;
  readonly shared_hash: string | null;
  readonly allow_ai: number;
}

const personalNote = Schema.fromJsonString(ReaderNote);
const decodePersonal = Schema.decodeUnknownOption(personalNote);
const encodePersonal = Schema.encodeEffect(personalNote);
const decode = Schema.decodeUnknownOption(ReaderNote);
const filename = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.yaml$/;
const invalid = new ReaderRpcError({
  code: "storage_error",
  message: "Note is unavailable or has changed.",
});
const storage = () =>
  new ReaderRpcError({ code: "storage_error", message: "Could not access Reader notes." });

function parseShared(source: string, id: string, root: string) {
  try {
    const decoded = decode(parse(source, { maxAliasCount: 0, logLevel: "silent" }));
    if (decoded._tag === "None") return null;
    const note = decoded.value;
    if (note.visibility !== "shared" || note.id !== id) return null;
    const a = note.anchor;
    if (
      a.kind === "page" &&
      a.quoteHash !== computeSnippetHash(a.quote.trim().replace(/\s+/g, " "))
    )
      return null;
    if (
      a.kind === "code" &&
      (!isPathWithinWorkspace(root, a.path) ||
        /^(?:[a-z]:|[/\\])/i.test(a.path) ||
        a.range[1] < a.range[0] ||
        a.snippetHash !== computeSnippetHash(normalizeSnippet(a.snippet, a.path)) ||
        (a.rev.commit !== null && !isValidRevisionRef(a.rev.commit)))
    )
      return null;
    return note;
  } catch {
    return null;
  }
}

export type Store = Effect.Success<ReturnType<typeof make>>;

export const make = Effect.fn("ReaderNoteStore.make")(function* (sql: SqlClient.SqlClient) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* sql`
    CREATE TABLE IF NOT EXISTS reader_notes (
      workspace TEXT NOT NULL, id TEXT NOT NULL, personal TEXT,
      shared_hash TEXT, allow_ai INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace, id)
    )
  `;

  const directory = Effect.fn("ReaderNoteStore.directory")(function* (
    ws: Workspace,
    create: boolean,
  ) {
    let dir = ws.root;
    for (const part of [".reader", "notes"]) {
      dir = path.join(dir, part);
      if (!(yield* fs.exists(dir))) {
        if (!create) return null;
        yield* fs.makeDirectory(dir);
      }
      if ((yield* fs.realPath(dir)) !== dir || (yield* fs.lstat(dir)).type !== "Directory") {
        return yield* invalid;
      }
    }
    return dir;
  });

  const readShared = Effect.fn("ReaderNoteStore.readShared")(
    function* (ws: Workspace, dir: string, id: string) {
      const file = path.join(dir, id + ".yaml");
      if ((yield* fs.realPath(file)) !== file) return null;
      const stat = yield* fs.lstat(file);
      if (stat.type !== "File" || Number(stat.size) > 256 * 1024) return null;
      const source = yield* fs.readFileString(file);
      const note = parseShared(source, id, ws.root);
      return note ? { note, hash: computeSnippetHash(source) } : null;
    },
    Effect.orElseSucceed(() => null),
  );

  const list = Effect.fn("ReaderNoteStore.list")(function* (ws: Workspace, aiOnly = false) {
    const rows = aiOnly
      ? yield* sql<LocalRow>`SELECT id, shared_hash, allow_ai, NULL AS personal FROM reader_notes
          WHERE workspace = ${ws.key} AND personal IS NULL AND allow_ai = 1`
      : yield* sql<LocalRow>`SELECT * FROM reader_notes WHERE workspace = ${ws.key}`;
    const local = new Map(rows.map((row) => [row.id, row]));
    const result: { note: ReaderNote; editable: boolean; sharedWithAI: boolean }[] = [];
    for (const row of rows) {
      if (!row.personal) continue;
      const parsed = decodePersonal(row.personal);
      if (parsed._tag === "Some")
        result.push({ note: parsed.value, editable: true, sharedWithAI: false });
    }
    if (aiOnly && !rows.length) return result;
    const dir = yield* directory(ws, false).pipe(Effect.orElseSucceed(() => null));
    if (dir) {
      const names = aiOnly ? rows.map((row) => row.id + ".yaml") : yield* fs.readDirectory(dir);
      for (const name of names) {
        if (!filename.test(name)) continue;
        const id = name.slice(0, -5);
        const row = local.get(id);
        if (row?.personal) continue;
        const shared = yield* readShared(ws, dir, id);
        if (!shared) continue;
        const editable = row?.shared_hash === shared.hash;
        const sharedWithAI = editable && row.allow_ai === 1;
        if (!aiOnly || sharedWithAI) result.push({ note: shared.note, editable, sharedWithAI });
      }
    }
    return result.sort((a, b) => b.note.updatedAt.localeCompare(a.note.updatedAt));
  }, Effect.mapError(storage));

  const owned = Effect.fn("ReaderNoteStore.owned")(function* (ws: Workspace, id: string) {
    const [row] =
      yield* sql<LocalRow>`SELECT * FROM reader_notes WHERE workspace = ${ws.key} AND id = ${id}`;
    if (!row) return yield* invalid;
    if (row.personal) {
      const value = decodePersonal(row.personal);
      if (value._tag === "Some") return value.value;
      return yield* invalid;
    }
    const dir = yield* directory(ws, false);
    const current = dir && (yield* readShared(ws, dir, id));
    if (!current || current.hash !== row.shared_hash) return yield* invalid;
    return current.note;
  }, Effect.mapError(storage));

  const write = Effect.fn("ReaderNoteStore.write")(
    function* (ws: Workspace, previous: ReaderNote | null, note: ReaderNote | null) {
      const id = note?.id ?? previous!.id;
      let sharedHash: string | null = null;
      if (note?.visibility === "shared") {
        const dir = yield* directory(ws, true);
        if (!dir) return yield* invalid;
        const file = path.join(dir, id + ".yaml");
        const source = stringify(
          note,
          (key, value) => (key === "contextBefore" || key === "contextAfter" ? undefined : value),
          { lineWidth: 0 },
        );
        const temp = path.join(dir, "." + SecureRandom.uuidV4Unsafe() + ".tmp");
        yield* fs.writeFileString(temp, source, { flag: "wx" });
        yield* (
          previous?.visibility === "shared" ? fs.rename(temp, file) : fs.link(temp, file)
        ).pipe(Effect.ensuring(fs.remove(temp, { force: true }).pipe(Effect.ignore)));
        sharedHash = computeSnippetHash(source);
      }
      if (note) {
        const personal = note.visibility === "personal" ? yield* encodePersonal(note) : null;
        yield* sql`INSERT OR REPLACE INTO reader_notes(workspace, id, personal, shared_hash)
        VALUES (${ws.key}, ${id}, ${personal}, ${sharedHash})`;
      } else {
        yield* sql`DELETE FROM reader_notes WHERE workspace = ${ws.key} AND id = ${id}`;
      }
      if (previous?.visibility === "shared" && note?.visibility !== "shared") {
        const dir = yield* directory(ws, false);
        if (!dir) return yield* invalid;
        yield* fs.remove(path.join(dir, id + ".yaml"));
      }
    },
    sql.withTransaction,
    Effect.mapError(storage),
  );

  const allowAI = Effect.fn("ReaderNoteStore.allowAI")(function* (
    ws: Workspace,
    id: string,
    allow: boolean,
  ) {
    yield* sql`UPDATE reader_notes SET allow_ai = ${allow ? 1 : 0}
      WHERE workspace = ${ws.key} AND id = ${id} AND personal IS NULL`;
  }, Effect.mapError(storage));

  return { list, owned, write, allowAI };
});
