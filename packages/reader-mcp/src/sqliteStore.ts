/* oxlint-disable effecttsgo/global-date, effecttsgo/crypto-random-uuid -- standalone Node MCP server without Effect runtime */
/* oxlint-disable effecttsgo/node-builtin-import -- standalone Node MCP server without Effect runtime */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type {
  AnchorStatus,
  ArchitectureModel,
  ActualDependencyEdge,
  Proposal,
  ReaderJobSnapshot,
  WikiPageDraft,
  checkWikiQuality,
} from "@taskforge-reader/core";

type QualityReport = ReturnType<typeof checkWikiQuality>;
export interface SavedJob {
  snapshot: ReaderJobSnapshot;
  repoRoot: string;
  stageWeights: Record<string, number>;
}
function canonical(target: string): string {
  const stat = NodeFS.lstatSync(target, { throwIfNoEntry: false });
  return stat
    ? NodeFS.realpathSync.native(target)
    : NodePath.join(canonical(NodePath.dirname(target)), NodePath.basename(target));
}

export class ReaderSqliteStore {
  private readonly db: NodeSqlite.DatabaseSync;
  constructor(options: { homeDir?: string; readOnly?: boolean } = {}) {
    const home = NodePath.resolve(
      options.homeDir ??
        process.env.TASKFORGE_READER_HOME ??
        NodePath.join(NodeOS.homedir(), ".taskforge-reader"),
    );
    const live = NodePath.join(NodeOS.homedir(), ".t3", "userdata");
    for (const [candidate, protectedDir] of [
      [home, live],
      [canonical(home), canonical(live)],
    ] as const) {
      if (candidate.toLowerCase().split(NodePath.sep).includes(".reader"))
        throw new Error("Reader home must be outside repository model storage");
      const relative = NodePath.relative(protectedDir.toLowerCase(), candidate.toLowerCase());
      if (
        !relative ||
        (!relative.startsWith(".." + NodePath.sep) &&
          relative !== ".." &&
          !NodePath.isAbsolute(relative))
      )
        throw new Error("Reader home overlaps live T3 userdata");
    }
    if (!options.readOnly) NodeFS.mkdirSync(home, { recursive: true, mode: 0o700 });
    const file = NodePath.join(home, "reader.sqlite");
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const stat = NodeFS.lstatSync(file + suffix, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1))
        throw new Error("Unsafe Reader database file");
    }
    this.db = new NodeSqlite.DatabaseSync(file, { readOnly: !!options.readOnly });
    if (options.readOnly) return;
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS proposals(
        id TEXT PRIMARY KEY,
        repo_root TEXT NOT NULL,
        target_node_id TEXT,
        patch_json TEXT NOT NULL,
        rationale TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        proposed_by_json TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wiki_drafts(
        id TEXT PRIMARY KEY,
        repo_root TEXT NOT NULL,
        node_id TEXT NOT NULL,
        page_json TEXT NOT NULL,
        revision_count INTEGER NOT NULL,
        quality_report_json TEXT NOT NULL,
        needs_manual_attention INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        failed_revisions INTEGER NOT NULL,
        UNIQUE(repo_root,node_id)
      );
      CREATE TABLE IF NOT EXISTS anchor_registry(
        repo_root TEXT NOT NULL,
        path TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        node_id TEXT NOT NULL,
        sym TEXT NOT NULL,
        last_status TEXT NOT NULL,
        rev_commit TEXT,
        snippet_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(repo_root,path,start_line,end_line,node_id,sym)
      );
      CREATE TABLE IF NOT EXISTS jobs(
        job_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        repo_root TEXT NOT NULL,
        kind TEXT NOT NULL,
        phase TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        stage_weights_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS job_stage_cache(
        job_id TEXT REFERENCES jobs(job_id) ON DELETE CASCADE,
        stage_id TEXT NOT NULL,
        status TEXT NOT NULL,
        result_json TEXT,
        completed_at TEXT NOT NULL,
        PRIMARY KEY(job_id,stage_id)
      );
      CREATE TABLE IF NOT EXISTS reading_paths(
        id TEXT PRIMARY KEY,
        repo_root TEXT NOT NULL,
        at TEXT NOT NULL,
        node_id TEXT,
        anchors_json TEXT NOT NULL,
        thread_id TEXT,
        message_id TEXT,
        note TEXT
      );
      CREATE TABLE IF NOT EXISTS notes(
        id TEXT PRIMARY KEY,
        repo_root TEXT NOT NULL,
        schema_version INTEGER NOT NULL,
        anchor_json TEXT NOT NULL,
        body TEXT NOT NULL,
        display TEXT NOT NULL,
        visibility TEXT NOT NULL,
        node_id TEXT,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS content_cards(
        card_id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        after_message_id TEXT,
        ref_json TEXT NOT NULL,
        origin TEXT NOT NULL,
        created_at TEXT NOT NULL,
        snapshot_json TEXT
      );
    `);
  }
  transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  addProposal(root: string, p: Proposal) {
    this.db
      .prepare("INSERT INTO proposals VALUES(?,?,?,?,?,?,?,'pending',?)")
      .run(
        p.id,
        root,
        p.targetNodeId ?? null,
        JSON.stringify(p.patch),
        p.rationale,
        JSON.stringify(p.evidence),
        JSON.stringify(p.proposedBy),
        p.createdAt,
      );
  }
  listProposals(root: string) {
    return this.db.prepare("SELECT * FROM proposals WHERE repo_root=? ORDER BY rowid").all(root);
  }
  setProposalStatus(root: string, id: string, status: "accepted" | "rejected") {
    return this.db
      .prepare("UPDATE proposals SET status=? WHERE repo_root=? AND id=? AND status='pending'")
      .run(status, root, id).changes;
  }
  deleteProposal(root: string, id: string) {
    this.db.prepare("DELETE FROM proposals WHERE repo_root=? AND id=?").run(root, id);
  }
  saveDraft(root: string, page: WikiPageDraft, report: QualityReport) {
    const failed = Number(!report.passed);
    const row = this.db
      .prepare(`INSERT INTO wiki_drafts VALUES(?,?,?,?,1,?,?,?,?)
    ON CONFLICT(repo_root,node_id) DO UPDATE SET page_json=excluded.page_json,revision_count=revision_count+1,
    quality_report_json=excluded.quality_report_json,updated_at=excluded.updated_at,
    failed_revisions=(failed_revisions+1)*excluded.failed_revisions,needs_manual_attention=excluded.needs_manual_attention OR (failed_revisions+1)*excluded.failed_revisions>2
    RETURNING revision_count,needs_manual_attention`)
      .get(
        crypto.randomUUID(),
        root,
        page.id,
        JSON.stringify(page),
        JSON.stringify(report),
        Number(Boolean(page.audit?.issues.length)),
        new Date().toISOString(),
        failed,
      )!;
    return {
      nodeId: page.id,
      revisionCount: Number(row.revision_count),
      needsManualAttention: Boolean(row.needs_manual_attention),
    };
  }
  listDrafts(root: string): WikiPageDraft[] {
    return this.db
      .prepare("SELECT page_json FROM wiki_drafts WHERE repo_root=? ORDER BY node_id")
      .all(root)
      .map((row) => JSON.parse(String(row.page_json)));
  }
  draftViolations(root: string, id: string): QualityReport["violations"] {
    const row = this.db
      .prepare("SELECT quality_report_json FROM wiki_drafts WHERE repo_root=? AND node_id=?")
      .get(root, id);
    return row ? (JSON.parse(String(row.quality_report_json)) as QualityReport).violations : [];
  }
  latestAnalysis(root: string) {
    // An empty incremental update has no analysis of its own. Keep the last published graph.
    const row = this.db
      .prepare(`SELECT json_extract(d.result_json,'$.architecture') AS architecture,
        json_extract(d.result_json,'$.edges') AS edges,h.result_json AS hotspots
      FROM jobs j JOIN job_stage_cache d ON d.job_id=j.job_id AND d.stage_id='data:dependencies'
      LEFT JOIN job_stage_cache h ON h.job_id=j.job_id AND h.stage_id='data:hotspots'
      WHERE j.repo_root=? AND j.phase='done' AND j.kind IN ('wiki-full','wiki-incremental')
      ORDER BY j.updated_at DESC,j.rowid DESC LIMIT 1`)
      .get(root);
    if (!row?.architecture || !row.edges) return;
    return {
      architecture: JSON.parse(String(row.architecture)) as ArchitectureModel,
      edges: JSON.parse(String(row.edges)) as ActualDependencyEdge[],
      hotspots: JSON.parse(String(row.hotspots)) as unknown,
    };
  }
  archiveDrafts(root: string, jobId: string, ids: readonly string[]) {
    const row = this.db.prepare("SELECT * FROM wiki_drafts WHERE repo_root=? AND node_id=?");
    this.cacheStage(
      jobId,
      "data:superseded",
      ids.map((id) => row.get(root, id)),
    );
    for (const id of ids) this.deleteDraft(root, id);
  }
  deleteDraft(root: string, id: string) {
    this.db.prepare("DELETE FROM wiki_drafts WHERE repo_root=? AND node_id=?").run(root, id);
  }
  registerAnchor(
    root: string,
    anchor: {
      path: string;
      range: readonly [number, number];
      nodeId?: string;
      sym?: string;
      snippetHash: string;
    },
    rev: string | null,
    status: AnchorStatus,
  ) {
    this.db
      .prepare("INSERT OR REPLACE INTO anchor_registry VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(
        root,
        anchor.path,
        ...anchor.range,
        anchor.nodeId ?? "",
        anchor.sym ?? "",
        status,
        rev,
        anchor.snippetHash,
        new Date().toISOString(),
      );
  }
  listAnchors(root: string) {
    return this.db.prepare("SELECT * FROM anchor_registry WHERE repo_root=?").all(root);
  }
  deleteAnchors(root: string, file: string) {
    this.db.prepare("DELETE FROM anchor_registry WHERE repo_root=? AND path=?").run(root, file);
  }
  saveJob({ snapshot, repoRoot, stageWeights }: SavedJob) {
    this.db
      .prepare(
        `INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(job_id) DO UPDATE SET phase=excluded.phase,snapshot_json=excluded.snapshot_json,updated_at=excluded.updated_at`,
      )
      .run(
        snapshot.jobId,
        snapshot.projectId,
        repoRoot,
        snapshot.kind,
        snapshot.phase,
        JSON.stringify(snapshot),
        new Date().toISOString(),
        JSON.stringify(stageWeights),
      );
  }
  getJob(id: string): SavedJob | undefined {
    const row = this.db.prepare("SELECT * FROM jobs WHERE job_id=?").get(id);
    return (
      row && {
        snapshot: JSON.parse(String(row.snapshot_json)),
        repoRoot: String(row.repo_root),
        stageWeights: JSON.parse(String(row.stage_weights_json)),
      }
    );
  }
  listJobs(projectId?: string, repoRoot?: string, limit = -1): ReaderJobSnapshot[] {
    return this.db
      .prepare(
        "SELECT snapshot_json FROM jobs WHERE (? IS NULL OR project_id=?) AND (? IS NULL OR repo_root=?) ORDER BY updated_at DESC,rowid DESC LIMIT ?",
      )
      .all(projectId ?? null, projectId ?? null, repoRoot ?? null, repoRoot ?? null, limit)
      .map((row) => JSON.parse(String(row.snapshot_json)));
  }
  deleteJob(id: string) {
    this.db.prepare("DELETE FROM jobs WHERE job_id=?").run(id);
  }
  cacheStage(id: string, stage: string, result: unknown, status = "done") {
    this.db
      .prepare("INSERT OR REPLACE INTO job_stage_cache VALUES(?,?,?,?,?)")
      .run(id, stage, status, JSON.stringify(result ?? null), new Date().toISOString());
  }
  getStage(id: string, stage: string) {
    return this.db
      .prepare("SELECT * FROM job_stage_cache WHERE job_id=? AND stage_id=?")
      .get(id, stage);
  }
  clearStages(id: string) {
    this.db.prepare("DELETE FROM job_stage_cache WHERE job_id=?").run(id);
  }
  get isOpen() {
    return this.db.isOpen;
  }
  close() {
    this.db.close();
  }
}
