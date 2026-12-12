// oxlint-disable effecttsgo/node-builtin-import -- isolated CLI worker, outside the server Effect runtime.
import * as NodeCrypto from "node:crypto";
import {
  analyzeDependencies,
  analyzeHotspots,
  currentRevision,
  git,
  importSpecifiers,
  readSource,
  readProjectionInput,
  resolveGitAnchor,
  scanRepository,
  supportsDependencies,
  wikiArchitecture,
  wikiIntent,
  wikiStructure,
  type WikiImport,
  type ScannedFile,
} from "@taskforge-reader/analyzer";
import {
  checkWikiQuality,
  deriveNodeStatus,
  mapFileToModule,
  parseReaderYaml,
  type AnchorStatus,
  type ArchitectureModel,
  type CodeAnchor,
  type ReaderJobSnapshot,
  type ReaderNode,
  type WikiPageDraft,
} from "@taskforge-reader/core";
import { ReaderSqliteStore, ReaderWorkspace } from "@taskforge-reader/mcp";
import { enrichWiki } from "./enrichWiki.ts";

export interface StageSummary {
  status?: "done" | "warning" | "skipped";
  detail?: string;
  error?: "repository" | "changed" | "baseline" | "analysis";
  scope?: NonNullable<ReaderJobSnapshot["scope"]>;
}
interface Scan {
  wikiVersion: number;
  commit: string;
  files: ScannedFile[];
  previous?: string;
  changed?: string[];
  dirty: Record<string, string>;
}
type Graph = ReturnType<typeof analyzeDependencies>;
interface Dependencies {
  imports: Record<string, string[]>;
  architecture: ArchitectureModel;
  edges: Graph["moduleEdges"];
  fileImports: WikiImport[];
}
interface Checks {
  resolutions: Record<string, AnchorStatus[]>;
  anchors: (CodeAnchor & { status: AnchorStatus })[];
  review: string[];
}
export interface Publication {
  pages: WikiPageDraft[];
  remove: string[];
  anchors: Checks["anchors"];
  report: ReturnType<typeof checkWikiQuality>;
}

function send(message: StageSummary | { processed: number; total: number }) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

type ManagedDrafts = Record<string, { input: string; published: string; statuses: AnchorStatus[] }>;
function digest(page: WikiPageDraft, staticInput = false) {
  const text = JSON.stringify(page, (key, value) =>
    staticInput && (key === "rev" || key === "atRevision") ? undefined : value,
  );
  return NodeCrypto.createHash("sha256").update(text).digest("hex");
}

async function analyze(
  store: ReaderSqliteStore,
  jobId: string,
  sequence: number,
): Promise<StageSummary> {
  const saved = store.getJob(jobId);
  if (!saved || saved.snapshot.sequence !== sequence || saved.snapshot.phase !== "running")
    throw new Error();
  const { repoRoot: root, snapshot } = saved;
  const stage = snapshot.currentStage;
  const incremental = snapshot.kind === "wiki-incremental";
  const workspace = new ReaderWorkspace(root);
  if (workspace.repoRoot !== root) return { error: "repository" };
  let rev;
  try {
    if (git(root, ["rev-parse", "--show-toplevel"]).trim() !== root) return { error: "repository" };
    rev = currentRevision(root);
  } catch {
    return { error: "repository" };
  }
  const read = <A>(key: string, id = jobId): A =>
    JSON.parse(String(store.getStage(id, "data:" + key)?.result_json));
  const finish = (data: unknown, summary: StageSummary, extra?: Record<string, unknown>) => {
    store.transaction(() => {
      const current = store.getJob(jobId)?.snapshot;
      if (
        current?.phase !== "running" ||
        current.currentStage !== stage ||
        current.stages.find((s) => s.id === stage)?.startedAt !==
          snapshot.stages.find((s) => s.id === stage)?.startedAt
      ) {
        throw new Error();
      }
      store.cacheStage(jobId, "data:" + stage, data);
      for (const [key, value] of Object.entries(extra ?? {})) {
        store.cacheStage(jobId, "data:" + key, value);
      }
    });
    return summary;
  };
  if (stage === "scan" || stage === "changes") {
    const config = parseReaderYaml(workspace.readFile(".reader/reader.yaml") ?? "{}") as {
      ignore?: string[];
    };
    const warnings: string[] = [];
    const files = scanRepository(root, config.ignore, warnings);
    const diff = (commit: string) =>
      git(root, [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--name-only",
        "-z",
        "--no-renames",
        commit,
        "--",
      ])
        .split("\0")
        .filter(Boolean);
    const modified = new Set([
      ...diff(rev.commit),
      ...git(root, ["ls-files", "--others", "--exclude-standard", "-z"]).split("\0"),
    ]);
    const dirty: Record<string, string> = Object.create(null);
    for (const { path } of files) {
      if (!modified.has(path)) continue;
      try {
        dirty[path] = NodeCrypto.createHash("sha256").update(readSource(root, path)).digest("hex");
      } catch {
        warnings.push(path);
      }
    }
    const previous = store
      .listJobs(snapshot.projectId, root)
      .find((s) => s.phase === "done" && s.kind !== "projection" && s.scope?.changedFiles !== 0);
    const scan: Scan = {
      wikiVersion: 3,
      commit: rev.commit,
      files,
      dirty,
      ...(previous && { previous: previous.jobId }),
    };
    const status = warnings.length ? "warning" : "done";
    if (!incremental) return finish(scan, { status, detail: String(files.length) });
    if (!previous) return { error: "baseline" };
    const before = read<Scan>(previous.kind === "wiki-full" ? "scan" : "changes", previous.jobId);
    const oldPaths = new Set(before.files.map((f) => f.path));
    const paths = new Set(files.map((f) => f.path));
    const changed = new Set(diff(before.commit).filter((p) => paths.has(p) || oldPaths.has(p)));
    for (const path of paths) {
      if (!oldPaths.has(path) || before.dirty[path] !== dirty[path]) changed.add(path);
      else if (dirty[path]) changed.delete(path);
    }
    for (const path of oldPaths) if (!paths.has(path)) changed.add(path);
    // Older jobs could publish a single generated bundle even when every source file was unchanged.
    if (before.wikiVersion !== scan.wikiVersion) for (const path of paths) changed.add(path);
    return finish(
      { ...scan, changed: [...changed] },
      {
        status,
        detail: String(changed.size),
        scope: { sinceCommit: before.commit, changedFiles: changed.size },
      },
    );
  }
  const scan = read<Scan>(incremental ? "changes" : "scan");
  if (scan.commit !== rev.commit) return { error: "changed" };
  const changed = scan.changed && new Set(scan.changed);
  const affected = (path: string) => !changed || changed.has(path);
  const files = scan.files.filter((f) => affected(f.path));
  if (stage === "dependencies") {
    const previous =
      incremental && scan.previous ? read<Dependencies>("dependencies", scan.previous) : null;
    const imports: Record<string, string[]> = Object.create(null);
    const warnings: string[] = [];
    let processed = 0;
    const total = files.filter((file) => supportsDependencies(file.language)).length;
    for (const file of scan.files) {
      if (!supportsDependencies(file.language)) continue;
      if (!affected(file.path) && previous) {
        imports[file.path] = previous.imports[file.path] ?? [];
        continue;
      }
      try {
        imports[file.path] = importSpecifiers(readSource(root, file.path), file.language);
      } catch {
        warnings.push(file.path);
      }
      if (++processed % 100 === 0) send({ processed, total });
    }
    const raw = parseReaderYaml(
      workspace.readFile(".reader/structure/architecture.yaml") ?? "null",
    ) as ArchitectureModel | { body: ArchitectureModel } | null;
    const configured = raw && "body" in raw ? raw.body : raw;
    const fileImports: WikiImport[] = [];
    const graph = analyzeDependencies(
      {
        readSource: (file) => readSource(root, file),
        onFileEdge: (from, to, specifier) => fileImports.push({ from, to, specifier }),
      },
      scan.files,
      imports,
      configured?.modules.length ? configured : wikiArchitecture(scan.files),
    );
    return finish(
      {
        imports,
        architecture: graph.architecture,
        edges: graph.moduleEdges,
        fileImports,
      } satisfies Dependencies,
      {
        status: warnings.length || graph.warnings.length ? "warning" : "done",
        detail: `${processed}/${graph.moduleEdges.length}`,
      },
    );
  }
  if (stage === "hotspots") {
    const warnings: string[] = [];
    const results = analyzeHotspots(
      root,
      scan.files.map((f) => f.path),
      50,
      warnings,
    );
    return finish(results, {
      status: results.disabled ? "skipped" : warnings.length ? "warning" : "done",
      detail: String(results.hotspots.length),
    });
  }
  const nodes = workspace.readNodes();
  const existing = store.listDrafts(root);
  const managed: ManagedDrafts = scan.previous
    ? JSON.parse(String(store.getStage(scan.previous, "data:managed")?.result_json ?? "{}"))
    : {};
  const protectedIds = new Set(
    [
      ...nodes,
      ...existing.filter((p) => {
        const previous = managed[p.id];
        return (
          p.provenance.author === "human" ||
          (previous ? previous.published !== digest(p) : p.provenance.author !== "analyzer")
        );
      }),
    ].flatMap((n) => [n.id, ...(n.aliases ?? [])]),
  );
  const allowed = (p: WikiPageDraft) => !protectedIds.has(p.id);
  if (stage === "intent" || stage === "structure" || stage === "behavior" || stage === "redraft") {
    let partial = false;
    const input = {
      files: scan.files,
      dirty: scan.dirty,
      rev,
      read(path: string) {
        try {
          return readSource(root, path);
        } catch {
          partial = true;
          return null;
        }
      },
    };
    const summary = (pages: WikiPageDraft[]): StageSummary => ({
      status: partial ? "warning" : pages.length ? "done" : "skipped",
      detail: String(pages.length),
    });
    const intent =
      stage === "intent" || incremental ? wikiIntent(input) : read<WikiPageDraft[]>("intent");
    if (stage === "intent") {
      const pages = intent.filter(allowed);
      return finish(pages, summary(pages));
    }
    const { architecture, fileImports } = read<Dependencies>("dependencies");
    const structure =
      stage === "behavior"
        ? [...read<WikiPageDraft[]>("structure"), ...read<WikiPageDraft[]>("flows")]
        : wikiStructure(input, architecture, fileImports, intent);
    if (stage === "structure") {
      const pages = structure.filter((p) => p.kind !== "flow" && allowed(p));
      return finish(pages, summary(pages), {
        flows: structure.filter((p) => p.kind === "flow" && allowed(p)),
      });
    }
    const drafts = [...structure, ...intent].filter(allowed);
    const inputs = Object.fromEntries(drafts.map((p) => [p.id, digest(p, true)]));
    const affectedModules =
      changed && new Set([...changed].map((file) => mapFileToModule(file, architecture.modules)));
    const candidates = drafts.filter(
      (p) =>
        !incremental ||
        managed[p.id]?.input !== inputs[p.id] ||
        p.relevantFiles?.some(
          (file) =>
            affected(file) ||
            (p.kind === "module" &&
              affectedModules?.has(mapFileToModule(file, architecture.modules))),
        ),
    );
    const pages = candidates.length ? await enrichWiki(root, candidates) : [];
    const ai = pages.filter((p) => p.provenance.author === "ai").length;
    return finish(pages, { ...summary(pages), detail: `${ai}/${pages.length}` }, { inputs });
  }

  const drafted = () => read<WikiPageDraft[]>(incremental ? "redraft" : "behavior").filter(allowed);
  const check = (items: ReaderNode[]): Checks => {
    const verified = new Map<string, AnchorStatus>();
    const resolutions: Checks["resolutions"] = Object.create(null);
    const anchors: Checks["anchors"] = [],
      review: string[] = [];
    for (const [index, n] of items.entries()) {
      const statuses = n.anchors.map((a): AnchorStatus => {
        if (a.type === "external") return "lost";
        if (a.type === "doc") {
          const doc = workspace.readFile(a.path);
          return doc &&
            (!a.section ||
              doc
                .split(/\r?\n/)
                .some((line) => line.replace(/^#{1,6}\s+/, "").trim() === a.section))
            ? "exact"
            : "lost";
        }
        const key = JSON.stringify(a);
        const status = verified.get(key) ?? resolveGitAnchor(root, a).status;
        verified.set(key, status);
        anchors.push({ ...a, nodeId: n.id, status });
        return status;
      });
      if ((index + 1) % 10 === 0) send({ processed: index + 1, total: items.length });
      resolutions[n.id] = statuses;
      const state = deriveNodeStatus(n.status, statuses);
      if (state === "needs-review" || state === "stale") review.push(n.id);
    }
    return { resolutions, anchors, review };
  };
  if (stage === "anchors") {
    const checked = check(
      incremental
        ? nodes.filter((n) => n.anchors.some((a) => a.type !== "external" && affected(a.path)))
        : [...nodes, ...drafted()],
    );
    const statuses = Object.values(checked.resolutions).flat();
    return finish(checked, {
      status: statuses.includes("lost") || statuses.includes("changed") ? "warning" : "done",
      detail: String(statuses.length),
    });
  }
  const pages = drafted();
  const checks = read<Checks>("anchors");
  if (incremental) {
    const next = check(pages);
    checks.anchors.push(...next.anchors);
    Object.assign(checks.resolutions, next.resolutions);
  }
  const inputs = read<Record<string, string>>("inputs");
  const remove = existing
    .filter((p) => allowed(p) && !Object.hasOwn(inputs, p.id))
    .map((p) => p.id);
  const published = new Map(pages.map((page) => [page.id, page]));
  const next: ManagedDrafts = Object.create(null);
  const qualityPages = [...pages];
  // Keep the original fingerprint across later runs even if an edit retained its analyzer author.
  for (const p of existing) {
    const original = managed[p.id];
    if (!allowed(p) && original) next[p.id] = original;
    if (!published.has(p.id) && !remove.includes(p.id)) {
      qualityPages.push(p);
      if (original?.published === digest(p)) checks.resolutions[p.id] = original.statuses;
    }
  }
  for (const [id, input] of Object.entries(inputs)) {
    if (protectedIds.has(id)) continue;
    const page = published.get(id);
    if (page) next[id] = { input, published: digest(page), statuses: checks.resolutions[id]! };
    else if (managed[id]) next[id] = managed[id];
  }
  for (const node of nodes) {
    if (typeof node.body !== "string") continue;
    qualityPages.push({ ...node, body: node.body, status: "draft" });
  }
  const unchecked = qualityPages.filter((p) => !Object.hasOwn(checks.resolutions, p.id));
  if (unchecked.length) Object.assign(checks.resolutions, check(unchecked).resolutions);
  const report = checkWikiQuality(qualityPages, { resolutions: checks.resolutions });
  return finish(
    { pages, remove, anchors: checks.anchors, report } satisfies Publication,
    {
      status: !report.passed && pages.length ? "warning" : "done",
      detail: String(pages.length + checks.review.length),
    },
    { managed: next },
  );
}

export async function runStage(args: string[]) {
  if (args[0] === "projection" && args.length === 4) {
    const facts = await readProjectionInput(args[1]!, args[2]!, args[3]!);
    process.stdout.write(JSON.stringify(facts));
    return;
  }

  const store = new ReaderSqliteStore({ homeDir: args[0]! });
  try {
    send(await analyze(store, args[1]!, Number(args[2])));
  } catch {
    send({ error: "analysis" });
  } finally {
    store.close();
  }
}
