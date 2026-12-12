// oxlint-disable effecttsgo/node-builtin-import -- isolated CLI worker, outside the server Effect runtime.
import * as NodeCrypto from "node:crypto";
import {
  analyzeDependencies,
  analyzeHotspots,
  currentRevision,
  detectLanguage,
  extractSymbols,
  git,
  importDocument,
  importSpecifiers,
  isIntentDocument,
  readSource,
  readProjectionInput,
  resolveGitAnchor,
  scanRepository,
  supportsDependencies,
  type ScannedFile,
} from "@taskforge-reader/analyzer";
import {
  checkWikiQuality,
  deriveNodeStatus,
  hashNormalizedSnippet,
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

export interface StageSummary {
  status?: "done" | "warning" | "skipped";
  detail?: string;
  error?: "repository" | "changed" | "baseline" | "analysis";
  scope?: NonNullable<ReaderJobSnapshot["scope"]>;
}
interface Scan {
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

function analyze(store: ReaderSqliteStore, jobId: string, sequence: number): StageSummary {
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
  const finish = (data: unknown, summary: StageSummary) => {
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
    });
    return summary;
  };
  if (stage === "scan" || stage === "changes") {
    const config = parseReaderYaml(workspace.readFile(".reader/reader.yaml") ?? "{}") as {
      ignore?: string[];
    };
    const warnings: string[] = [];
    const files = scanRepository(root, config.ignore, warnings).filter(
      (f) => !f.path.startsWith(".reader/"),
    );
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
    const scan: Scan = { commit: rev.commit, files, dirty };
    const status = warnings.length ? "warning" : "done";
    if (!incremental) return finish(scan, { status, detail: String(files.length) });
    const previous = store
      .listJobs(snapshot.projectId, root)
      .find((s) => s.phase === "done" && s.kind !== "projection" && s.scope?.changedFiles !== 0);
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
    return finish(
      { ...scan, previous: previous.jobId, changed: [...changed] },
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
    const previous = scan.previous ? read<Dependencies>("dependencies", scan.previous) : null;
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
    const graph = analyzeDependencies(
      root,
      scan.files,
      imports,
      raw && "body" in raw ? raw.body : (raw ?? undefined),
    );
    return finish(
      { imports, architecture: graph.architecture, edges: graph.moduleEdges },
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
      files.map((f) => f.path),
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
  const protectedIds = new Set(
    [...nodes, ...existing.filter((p) => p.provenance.author !== "analyzer")].flatMap((n) => [
      n.id,
      ...(n.aliases ?? []),
    ]),
  );
  if (stage === "intent" || stage === "structure" || stage === "redraft") {
    const pages: WikiPageDraft[] = [];
    let partial = false;
    if (stage !== "structure") {
      for (const { path } of files.filter((f) => isIntentDocument(f.path))) {
        let content;
        try {
          content = readSource(root, path);
        } catch {
          partial = true;
          continue;
        }
        for (const n of importDocument(path, content, rev).nodes) {
          pages.push({
            ...n,
            status: "draft",
            provenance: { ...n.provenance, author: "analyzer" },
            relevantFiles: [path],
            body: n.summary + " [^1]",
          });
        }
      }
    }
    if (stage !== "intent") {
      const { architecture } = read<Dependencies>("dependencies");
      const byModule = new Map<string, ScannedFile[]>();
      for (const file of scan.files) {
        if (!supportsDependencies(file.language)) continue;
        const module = mapFileToModule(file.path, architecture.modules);
        if (!module) continue;
        const list = byModule.get(module) ?? [];
        list.push(file);
        byModule.set(module, list);
      }
      const affectedModules =
        changed && new Set([...changed].map((p) => mapFileToModule(p, architecture.modules)));
      for (const [name, members] of byModule) {
        if (affectedModules && !affectedModules.has(name)) continue;
        const anchors: CodeAnchor[] = [];
        for (const file of members) {
          if (anchors.length === 5) break;
          let source;
          try {
            source = readSource(root, file.path);
          } catch {
            partial = true;
            continue;
          }
          const symbol = extractSymbols(source, file.language)[0];
          const lines = source.split(/\r?\n/);
          const line = symbol?.startLine ?? lines.findIndex((l) => l.trim()) + 1;
          const snippet = lines[line - 1];
          if (!snippet || snippet.length > 4096) continue;
          anchors.push({
            type: "code",
            path: file.path,
            range: [line, line],
            snippet,
            snippetHash: hashNormalizedSnippet(snippet, detectLanguage(file.path)),
            rev: { commit: rev.commit, dirtyHash: scan.dirty[file.path] ?? null },
            ...(symbol && { sym: symbol.qualifiedName }),
          });
        }
        if (!anchors.length) continue;
        pages.push({
          schemaVersion: 1,
          id: "module." + NodeCrypto.createHash("sha256").update(name).digest("hex").slice(0, 16),
          title: name,
          kind: "module",
          layer: "L2",
          status: "draft",
          aliases: [],
          refs: {},
          summary: anchors.map((a) => a.sym ?? a.path).join(" · "),
          body: anchors
            .map((a, i) => `- \`${a.path}\`${a.sym ? " · `" + a.sym + "`" : ""} [^${i + 1}]`)
            .join("\n"),
          relevantFiles: anchors.map((a) => a.path),
          anchors,
          provenance: { author: "analyzer", atRevision: rev },
        });
      }
    }
    const allowed = pages.filter((page) => !protectedIds.has(page.id));
    return finish(allowed, {
      status: partial ? "warning" : allowed.length ? "done" : "skipped",
      detail: String(allowed.length),
    });
  }

  const drafted = () =>
    incremental
      ? read<WikiPageDraft[]>("redraft")
      : [...read<WikiPageDraft[]>("intent"), ...read<WikiPageDraft[]>("structure")];
  const check = (items: ReaderNode[]): Checks => {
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
        const status = resolveGitAnchor(root, a).status;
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
  const pages = drafted().filter((p) => !protectedIds.has(p.id));
  const checks = read<Checks>("anchors");
  if (incremental) {
    const next = check(pages);
    checks.anchors.push(...next.anchors);
    Object.assign(checks.resolutions, next.resolutions);
  }
  const report = checkWikiQuality(pages, { resolutions: checks.resolutions });
  const ids = new Set(pages.map((p) => p.id));
  const remove = existing
    .filter(
      (p) =>
        p.provenance.author === "analyzer" && p.relevantFiles?.some(affected) && !ids.has(p.id),
    )
    .map((p) => p.id);
  return finish({ pages, remove, anchors: checks.anchors, report } satisfies Publication, {
    status: !report.passed && pages.length ? "warning" : "done",
    detail: String(pages.length + checks.review.length),
  });
}

export async function runStage(args: string[]) {
  if (args[0] === "projection" && args.length === 4) {
    const facts = await readProjectionInput(args[1]!, args[2]!, args[3]!);
    process.stdout.write(JSON.stringify(facts));
    return;
  }

  const store = new ReaderSqliteStore({ homeDir: args[0]! });
  try {
    send(analyze(store, args[1]!, Number(args[2])));
  } catch {
    send({ error: "analysis" });
  } finally {
    store.close();
  }
}
