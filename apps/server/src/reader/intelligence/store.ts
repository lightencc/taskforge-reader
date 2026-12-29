import * as NodeSqlite from "node:sqlite";
import { computeSnippetHash, normalizeSnippet } from "@taskforge/reader-relocation";
import type {
  ReaderCodeEvidence,
  ReaderCodeIndexStatus,
  ReaderCodeOperation,
  ReaderCodeSnapshot,
} from "@t3tools/contracts";
import { digest, isTypeScriptFamily, type Source } from "./snapshot.ts";
import type { Mark } from "./syntax.ts";

export const pauseVersion = "reader-ci-3-ts6.0.3-graphify0.7.18";
export const engineVersion = "reader-ci-5-ts6.0.3-graphify0.7.18";

type Header = {
  snapshot: ReaderCodeSnapshot;
  checkedAt: number;
  skipped: number;
  partial: boolean;
  configs: string[];
  graph: ReaderCodeIndexStatus["graph"];
  graphRequested: boolean;
};

export type Candidate = Pick<
  ReaderCodeEvidence,
  "path" | "column" | "name" | "relation" | "provenance" | "confidence"
> & {
  line: number;
  callSite?: NonNullable<ReaderCodeEvidence["callSite"]>;
};

export function makeEvidence(
  source: Source & { text: string },
  candidate: Candidate,
  maxLines = 1,
  dirty?: boolean,
) {
  const lines = source.text.split(/\r\n?|\n/);
  if (candidate.line < 1 || candidate.line > lines.length) return null;
  if (candidate.provenance === "lsp" && candidate.column > lines[candidate.line - 1]!.length)
    return null;
  const text = lines.slice(candidate.line - 1, candidate.line - 1 + maxLines).join("\n");
  const fileHash = "sha256:" + source.hash;
  return {
    ...candidate,
    startLine: candidate.line,
    endLine: Math.min(lines.length, candidate.line - 1 + maxLines),
    fileHash,
    ...(dirty !== undefined ? { dirtyHash: dirty ? fileHash : null } : {}),
    snippetHash: computeSnippetHash(normalizeSnippet(text, source.path)),
    snippet: text.slice(0, 1024),
    preview: (lines[candidate.line - 1] ?? "").trim().slice(0, 220),
  } satisfies ReaderCodeEvidence;
}

export class IndexStore {
  private db: NodeSqlite.DatabaseSync;

  constructor(path: string, readOnly = false) {
    this.db = new NodeSqlite.DatabaseSync(path, { readOnly, enableForeignKeyConstraints: true });
    if (readOnly) return;
    try {
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA secure_delete = ON;
        CREATE TABLE IF NOT EXISTS header (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS files (
          id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, language TEXT NOT NULL, hash TEXT NOT NULL,
          fingerprint TEXT NOT NULL, bytes INTEGER NOT NULL, text TEXT NOT NULL
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(text, content='files', content_rowid='id', tokenize='trigram');
        CREATE TABLE IF NOT EXISTS marks (
          fileId INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE, line INTEGER NOT NULL,
          column INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, relation TEXT NOT NULL,
          origin TEXT NOT NULL, confidence TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS marks_by_path ON marks(fileId, kind);
        CREATE INDEX IF NOT EXISTS marks_by_name ON marks(kind, name COLLATE NOCASE);
        CREATE INDEX IF NOT EXISTS marks_by_owner ON marks(relation COLLATE NOCASE) WHERE kind='call';
        CREATE INDEX IF NOT EXISTS graphify_by_file ON marks(fileId) WHERE origin='graphify';
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  header(): Header | undefined {
    const value = this.db.prepare("SELECT value FROM header WHERE id=1").get()?.value;
    return typeof value === "string" ? JSON.parse(value) : undefined;
  }

  paths() {
    return this.db
      .prepare("SELECT path, language, hash, fingerprint, bytes FROM files ORDER BY path")
      .all() as unknown as Source[];
  }

  languageCounts(counts: Map<string, number>) {
    const rows = this.db
      .prepare(`
      SELECT language, count(*) AS files,
        sum(EXISTS(SELECT 1 FROM marks WHERE fileId = files.id)) AS markedFiles
      FROM files GROUP BY language
    `)
      .all();
    return [...counts].map(([id, candidates]) => {
      const row = rows.find((item) => item.language === id);
      const markedFiles = Number(row?.markedFiles ?? 0);
      return {
        id,
        candidates,
        files: Number(row?.files ?? 0),
        markedFiles,
        syntax: isTypeScriptFamily(id) || markedFiles > 0,
      };
    });
  }

  source(path: string) {
    return this.db.prepare("SELECT * FROM files WHERE path = ?").get(path) as
      | (Source & { text: string })
      | undefined;
  }

  sources() {
    return this.db.prepare("SELECT * FROM files ORDER BY path").iterate() as IterableIterator<
      Source & { text: string }
    >;
  }

  begin() {
    this.db.exec("BEGIN IMMEDIATE");
  }

  rollback() {
    this.db.exec("ROLLBACK");
  }

  remove(path: string) {
    this.db
      .prepare(
        "INSERT INTO search(search,rowid,text) SELECT 'delete', id, text FROM files WHERE path=?",
      )
      .run(path);
    this.db.prepare("DELETE FROM files WHERE path=?").run(path);
  }

  put(source: Source, text: string) {
    this.remove(source.path);
    const { lastInsertRowid } = this.db
      .prepare("INSERT INTO files (path,language,hash,fingerprint,bytes,text) VALUES (?,?,?,?,?,?)")
      .run(source.path, source.language, source.hash, source.fingerprint, source.bytes, text);
    this.db.prepare("INSERT INTO search (rowid,text) VALUES (?,?)").run(lastInsertRowid, text);
  }

  touch(source: Source) {
    this.db
      .prepare("UPDATE files SET fingerprint=? WHERE path=?")
      .run(source.fingerprint, source.path);
  }

  marks(marks: Iterable<Mark>) {
    const ids = new Map<string, number>();
    const file = this.db.prepare("SELECT id FROM files WHERE path=?");
    const insert = this.db.prepare("INSERT INTO marks VALUES (?,?,?,?,?,?,?,?)");
    const syntax = this.db.prepare(
      "SELECT 1 FROM marks WHERE fileId=? AND line=? AND kind=? AND name=? AND origin='typescript-ast' LIMIT 1",
    );
    for (const mark of marks) {
      const id = ids.get(mark.path) ?? file.get(mark.path)?.id;
      if (typeof id !== "number") continue;
      ids.set(mark.path, id);
      // Graphify only supplies a line. Keep each more precise AST occurrence on that line.
      if (mark.origin === "graphify" && syntax.get(id, mark.line, mark.kind, mark.name)) continue;
      insert.run(
        id,
        mark.line,
        mark.column,
        mark.name,
        mark.kind,
        mark.relation,
        mark.origin,
        mark.confidence,
      );
    }
  }

  removeGraphify() {
    this.db.exec("DELETE FROM marks WHERE origin='graphify'");
  }

  publish(header: Header) {
    this.db.prepare("INSERT OR REPLACE INTO header VALUES (1, ?)").run(JSON.stringify(header));
    this.db.exec("COMMIT");
  }

  query(operation: ReaderCodeOperation, query: string, offset: number, limit: number) {
    if (operation === "text" || operation === "references")
      return this.text(query, offset, limit, operation === "references");
    const like = "%" + query.replace(/[\\%_]/g, "\\$&") + "%";
    const lookup =
      operation === "definition"
        ? "kind = 'definition' AND name LIKE ? ESCAPE '\\'"
        : operation === "dependencies"
          ? "kind = 'module' AND path = ?"
          : operation === "impact"
            ? "(kind IN ('call','type') AND name = ? COLLATE NOCASE) OR (kind='module' AND name IN (?, ?, ?))"
            : operation === "outgoingCalls"
              ? "kind = 'call' AND relation = ? COLLATE NOCASE"
              : operation === "incomingCalls"
                ? "kind = 'call' AND name = ? COLLATE NOCASE"
                : operation === "typeDefinition"
                  ? "kind='definition' AND relation IN ('ClassDeclaration','InterfaceDeclaration','TypeAliasDeclaration','EnumDeclaration') AND name=? COLLATE NOCASE"
                  : "kind='reference' AND name = ? COLLATE NOCASE";
    const moduleName = query.replace(/\.(?:[cm]?[jt]sx?)$/, "");
    const params =
      operation === "impact"
        ? [query, query, moduleName, moduleName.replace(/\/index$/, "")]
        : [operation === "definition" ? like : query];
    const matches = this.db
      .prepare(`
      WITH matches AS (
        SELECT path, line, column, name, kind, relation, origin AS provenance, confidence,
          row_number() OVER (PARTITION BY fileId, line, column, name, kind, relation
            ORDER BY origin = 'typescript-ast' DESC, column, relation, origin) AS duplicate
        FROM marks JOIN files ON fileId=files.id
        WHERE ${lookup}
      )
      SELECT path, line, column, name, relation, provenance, confidence FROM matches
      WHERE duplicate = 1 OR provenance = 'typescript-ast'
      ORDER BY (name = ? COLLATE NOCASE) DESC, kind = 'call' DESC, path, line, column, name, kind, relation
      LIMIT ? OFFSET ?
    `)
      .all(
        ...params,
        query,
        operation === "impact" ? offset + limit : limit,
        operation === "impact" ? 0 : offset,
      ) as unknown as Candidate[];
    if (operation !== "impact") return matches;
    const unique = new Map(
      matches.map((match) => [JSON.stringify([match.path, match.line, match.column]), match]),
    );
    if (unique.size < offset + limit) {
      for (const match of this.text(query, 0, offset + limit, true)) {
        const key = JSON.stringify([match.path, match.line, match.column]);
        if (!unique.has(key)) unique.set(key, match);
      }
    }
    return [...unique.values()].slice(offset, offset + limit);
  }

  private text(query: string, offset: number, limit: number, identifier = false) {
    const shortQuery = Array.from(query).length < 3;
    if (shortQuery && !identifier) return [];
    if (!query || /[\r\n\0]/.test(query)) return [];
    const term = '"' + query.replaceAll('"', '""') + '"';
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const token = identifier
      ? new RegExp("(?:^|[^$\\p{ID_Continue}])(" + escaped + ")(?![$\\p{ID_Continue}])", "gu")
      : new RegExp(escaped, "giu");
    const matches: Candidate[] = [];
    const rows = shortQuery
      ? this.db
          .prepare(`
      SELECT path, text FROM files
      WHERE instr(text, ?) > 0 ORDER BY path LIMIT 600
    `)
          .iterate(query)
      : this.db
          .prepare(`
      SELECT path, files.text FROM search JOIN files ON search.rowid=files.rowid
      WHERE search MATCH ? ORDER BY rank, path LIMIT 600
    `)
          .iterate(term);
    let seen = 0;
    for (const row of rows) {
      if (typeof row.path !== "string" || typeof row.text !== "string") continue;
      const lines = row.text.split(/\r\n?|\n/);
      for (const [index, line] of lines.entries()) {
        for (const match of line.matchAll(token)) {
          const column = match.index + match[0].length - (match[1] ?? match[0]).length;
          if (seen++ < offset) continue;
          matches.push({
            path: row.path,
            line: index + 1,
            column: column + 1,
            name: query,
            relation: "",
            provenance: "full-text",
            confidence: "text",
          });
          if (matches.length >= limit) return matches;
        }
      }
    }
    return matches;
  }

  close() {
    this.db.close();
  }
}

export function snapshotId(
  root: string,
  commit: string,
  sources: readonly Source[],
  graph: Header["graph"],
  configs: readonly string[],
) {
  const contentHash = digest(JSON.stringify(sources.map(({ path, hash }) => [path, hash])));
  return {
    id: digest(JSON.stringify([root, commit, contentHash, engineVersion, graph, configs])),
    workspaceRoot: root,
    commit,
    contentHash,
    engine: engineVersion,
  };
}
