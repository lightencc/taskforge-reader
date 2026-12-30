/* oxlint-disable effecttsgo/node-builtin-import -- isolated CLI worker, outside the server Effect runtime. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeCrypto from "node:crypto";
import {
  analyzeDependencies,
  analyzeHotspots,
  createGitAnchorResolver,
  currentRevision,
  git,
  importSpecifiers,
  detectLanguage,
  generatedHeader,
  readPinnedSource,
  sourceCandidates,
  sourceIdentity,
  sourceTooLarge,
  readProjectionInput,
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
  extractLines,
  parseReaderYaml,
  wikiModelsForJob,
  type AnchorStatus,
  type ArchitectureModel,
  type CodeAnchor,
  type ReaderJobSnapshot,
  type ReaderNode,
  type WikiPageDraft,
} from "@taskforge-reader/core";
import { ReaderSqliteStore, ReaderWorkspace } from "@taskforge-reader/mcp";
import { validatePlan } from "./wikiArticle.ts";
import { evidenceCatalog, gatherEvidence, safeWikiText } from "./wikiEvidence.ts";
import { wikiRequest, type WikiPlan, type WikiRequest, type WriteWiki } from "./wikiWriting.ts";
import {
  type RevisionResume,
  type VersionedCheckpoint,
  type WikiProgressEvent,
  DEFAULT_WIKI_CONCURRENCY,
  MAX_WIKI_CONCURRENCY,
  decodePlan,
  enrichWiki,
  planWiki,
  preflightWiki,
  wikiDecodeFailure,
  WikiFailure,
} from "./enrichWiki.ts";

export type WorkerRequest = WikiRequest & {
  requestId?: number;
  recheck?: [string, string | null][];
};

function parseWikiConcurrency(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_WIKI_CONCURRENCY;
  return Math.max(1, Math.min(MAX_WIKI_CONCURRENCY, Math.floor(parsed)));
}

export interface StageSummary {
  review?: NonNullable<ReaderJobSnapshot["review"]>;
  status?: "done" | "warning" | "skipped";
  detail?: string;
  error?: string;
  scope?: NonNullable<ReaderJobSnapshot["scope"]>;
}
interface Scan {
  wikiVersion: number;
  commit: string;
  sourceStamp?: string;
  files: ScannedFile[];
  previous?: string;
  changed?: string[];
  dirty: Record<string, string>;
  replan?: boolean;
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
  managed: ManagedDrafts;
  previousDrafts: string;
}

function send(
  message:
    | StageSummary
    | WorkerRequest
    | { processed: number; total: number }
    | WikiProgressEvent
    | { phase: "anchors"; done: number; total: number; percent: number },
) {
  process.stdout.write(
    JSON.stringify(message)
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029") + "\n",
  );
}

type ManagedDrafts = Record<
  string,
  { input: string; published: string; facts?: string; statuses: AnchorStatus[] }
>;
function digest(page: unknown) {
  const text = JSON.stringify(page);
  return NodeCrypto.createHash("sha256").update(text).digest("hex");
}

function ignorePatterns(root: string) {
  const path = ".reader/reader.yaml";
  if (!NodeFS.lstatSync(NodePath.join(root, path), { throwIfNoEntry: false })) return [];
  const text = readPinnedSource(root, path, sourceIdentity(root, path));
  return (parseReaderYaml(text) as { ignore?: string[] }).ignore ?? [];
}

function checkScope(root: string, scan: Scan, paths?: readonly string[]) {
  try {
    if (
      NodeFS.realpathSync.native(root) !== root ||
      currentRevision(root).commit !== scan.commit ||
      git(root, ["rev-parse", "--show-toplevel"]).trim() !== root
    )
      throw new WikiFailure("changed");
    const eligible = new Set(sourceCandidates(root, ignorePatterns(root), paths));
    if ((paths ?? scan.files.map((file) => file.path)).some((path) => !eligible.has(path)))
      throw new WikiFailure("changed");
  } catch {
    throw new WikiFailure("changed");
  }
}

function sourceManifest(root: string, scan: Scan) {
  checkScope(root, scan);
  try {
    const ids = new Map<string, string>();
    for (const { path, language } of scan.files) {
      if (detectLanguage(path) !== language) throw new WikiFailure("changed");
      ids.set(path, sourceIdentity(root, path));
    }
    return ids;
  } catch {
    throw new WikiFailure("changed");
  }
}

function verifiedSource(root: string, scan: Scan) {
  const ids = sourceManifest(root, scan);
  const stamp = digest([...ids]);
  if (scan.sourceStamp !== undefined && stamp !== scan.sourceStamp)
    throw new WikiFailure("changed");
  const check = () => {
    if (digest([...sourceManifest(root, scan)]) !== stamp) throw new WikiFailure("changed");
  };
  const sources = new Map<string, string>();
  const read = (path: string) => {
    try {
      const id = ids.get(path);
      if (!id || sourceIdentity(root, path) !== id) throw new WikiFailure("changed");
      const cached = sources.get(path);
      if (cached !== undefined) return cached;
      let text: string;
      try {
        text = readPinnedSource(root, path, id);
      } catch (error) {
        // An oversized blob is excluded from evidence, never a substitute for a readable input.
        if (
          error === sourceTooLarge &&
          !Object.hasOwn(scan.dirty, path) &&
          Number(git(root, ["--no-replace-objects", "cat-file", "-s", scan.commit + ":" + path])) >
            2 * 1024 * 1024
        )
          return "";
        throw error;
      }
      const dirtyHash = Object.hasOwn(scan.dirty, path) ? scan.dirty[path] : undefined;
      const matches =
        dirtyHash !== undefined
          ? NodeCrypto.createHash("sha256").update(text).digest("hex") === dirtyHash
          : git(root, ["--no-replace-objects", "cat-file", "blob", scan.commit + ":" + path]) ===
            text;
      if (!matches || generatedHeader(Buffer.from(text).subarray(0, 1024).toString("utf8")))
        throw new WikiFailure("changed");
      sources.set(path, text);
      return text;
    } catch {
      throw new WikiFailure("changed");
    }
  };
  return { read, check, checkScope: (paths: readonly string[]) => checkScope(root, scan, paths) };
}

function wikiProtocol(scan: Scan, models: NonNullable<ReturnType<typeof wikiModelsForJob>>) {
  return digest([
    scan.wikiVersion,
    scan.commit,
    scan.sourceStamp,
    models,
    wikiRequest("plan", "complex", null),
    wikiRequest("article", "standard", null),
    wikiRequest("article", "complex", null, true),
    wikiRequest("audit", "complex", null),
  ]);
}

function inspectJob(
  store: ReaderSqliteStore,
  jobId: string,
  fresh?: ReturnType<typeof evidenceCatalog>,
) {
  const saved = store.getJob(jobId);
  const models = saved ? wikiModelsForJob(saved.snapshot) : undefined;
  if (
    !saved ||
    saved.snapshot.kind !== "wiki-full" ||
    saved.snapshot.phase !== "failed" ||
    saved.snapshot.currentStage !== "behavior" ||
    !models ||
    saved.snapshot.recovery
  )
    throw new WikiFailure("checkpoint");
  const root = saved.repoRoot;
  const model = models.standard;
  const read = <T>(key: string): T =>
    JSON.parse(String(store.getStage(jobId, "data:" + key)?.result_json));
  const scan = read<Scan>("scan");
  const protocol = store.getStage(jobId, "data:wiki-protocol");
  if (protocol && protocol.result_json !== JSON.stringify(wikiProtocol(scan, models)))
    throw new WikiFailure("changed");
  const rev = currentRevision(root);
  const workspace = new ReaderWorkspace(root);
  if (
    ![4, 5].includes(scan.wikiVersion) ||
    scan.commit !== rev.commit ||
    workspace.repoRoot !== root ||
    git(root, ["rev-parse", "--show-toplevel"]).trim() !== root ||
    Object.keys(scan.dirty).length ||
    git(root, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--name-only",
      "-z",
      "--no-renames",
      scan.commit,
      "--",
    ]) ||
    git(root, ["ls-files", "--others", "--exclude-standard", "-z"])
  )
    throw new WikiFailure("changed");
  const plan = read<WikiPlan>("plan");
  const { fileImports } = read<Dependencies>("dependencies");
  const source = verifiedSource(root, scan);
  const catalog = fresh ?? evidenceCatalog(root, scan.files, fileImports, source);
  validatePlan(decodePlan(plan), catalog.paths);
  if (!safeWikiText(JSON.stringify(plan))) throw new WikiFailure("checkpoint");
  const result = preflightWiki({
    jobId,
    plan,
    rev,
    dirty: scan.dirty,
    legacy: scan.wikiVersion === 4,
    model: [model.model, model.options?.[0]?.value].filter(Boolean).join(" · "),
    models,
    catalog: fresh
      ? {
          ...catalog,
          read: (path) => {
            const text = catalog.read(path);
            if (text && source.read(path) !== text) throw new WikiFailure("changed");
            return text;
          },
        }
      : catalog,
    readCheckpoint: <T>(key: string) => {
      try {
        return read<VersionedCheckpoint<T>>(key);
      } catch {
        return undefined;
      }
    },
  });
  source.check();
  return { ...result, plan };
}

async function analyze(
  store: ReaderSqliteStore,
  jobId: string,
  sequence: number,
  sendRequest: (request: WorkerRequest) => Promise<unknown>,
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
  const persist = (values: Record<string, unknown>) => {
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
      for (const [key, value] of Object.entries(values)) {
        store.cacheStage(jobId, "data:" + key, value);
      }
    });
  };
  const finish = (data: unknown, summary: StageSummary, extra?: Record<string, unknown>) => {
    persist({ [stage!]: data, ...extra });
    return summary;
  };
  if (stage === "scan" || stage === "changes") {
    const warnings: string[] = [];
    const ids = new Map<string, string>();
    const files = scanRepository(root, ignorePatterns(root), warnings, ids);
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
        dirty[path] = NodeCrypto.createHash("sha256")
          .update(readPinnedSource(root, path, ids.get(path)!))
          .digest("hex");
      } catch {
        throw new WikiFailure("changed");
      }
    }
    const previous = store
      .listJobs(snapshot.projectId, root)
      .find(
        (s) =>
          (s.phase === "done" || s.phase === "partial") &&
          s.kind !== "projection" &&
          s.scope?.changedFiles !== 0,
      );
    const scan: Scan = {
      wikiVersion: 5,
      sourceStamp: digest([...ids]),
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
      {
        ...scan,
        changed: [...changed],
        replan:
          before.wikiVersion !== scan.wikiVersion ||
          [...changed].some((p) => !paths.has(p) || !oldPaths.has(p)),
      },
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
    const ids = sourceManifest(root, scan);
    if (scan.sourceStamp !== undefined && digest([...ids]) !== scan.sourceStamp)
      return { error: "changed" };
    const readDependency = (path: string) => readPinnedSource(root, path, ids.get(path)!);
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
        imports[file.path] = importSpecifiers(readDependency(file.path), file.language);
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
        readSource: readDependency,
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
  const source = verifiedSource(root, scan);
  const { read: currentSource, check: checkSources } = source;
  const nodes = workspace.readNodes();
  const existing = store.listDrafts(root);
  const baseline = snapshot.recheck ? jobId : scan.previous;
  const managed: ManagedDrafts = baseline
    ? JSON.parse(String(store.getStage(baseline, "data:managed")?.result_json ?? "{}"))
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
  const linked: string[] = JSON.parse(
    String(store.getStage(jobId, "data:notes")?.result_json ?? "[]"),
  );
  for (const id of linked) protectedIds.add(id);
  const allowed = (p: ReaderNode) => !protectedIds.has(p.id);
  const facts = (n: ReaderNode) => digest([n.id, n.title, n.body, n.summary, n.anchors]);
  const protectedSnapshot = digest([...nodes, ...existing.filter((p) => !allowed(p))]);
  const unchangedConfirmation = (page: WikiPageDraft) => {
    const node = nodes.find((n) => n.id === page.id);
    return (
      snapshot.recheck &&
      !page.audit?.issues.length &&
      node?.status === "confirmed" &&
      node.title === page.title &&
      node.summary === page.summary &&
      node.body === page.body &&
      digest(node.anchors) === digest(page.anchors)
    );
  };
  if (stage === "intent" || stage === "structure" || stage === "behavior" || stage === "redraft") {
    if (!snapshot.ai) {
      const input = { files: scan.files, dirty: scan.dirty, rev, read: currentSource };
      const intent =
        incremental || stage === "intent" ? wikiIntent(input) : read<WikiPageDraft[]>("intent");
      if (stage === "intent") return finish(intent, { detail: String(intent.length) });
      const { architecture, fileImports } = read<Dependencies>("dependencies");
      const structure =
        stage === "behavior"
          ? read<WikiPageDraft[]>("structure")
          : wikiStructure(input, architecture, fileImports, intent);
      if (stage === "structure") return finish(structure, { detail: String(structure.length) });
      const drafts = [...structure, ...intent].filter(allowed);
      const inputs = Object.fromEntries(drafts.map((page) => [page.id, digest(page)]));
      const pages = drafts.filter(
        (page) => !incremental || managed[page.id]?.input !== inputs[page.id],
      );
      checkSources();
      return finish(
        pages,
        { detail: "0/" + pages.length },
        {
          inputs,
          protectedSnapshot,
          candidates: digest([jobId, scan.commit, pages]),
        },
      );
    }
    const models = wikiModelsForJob(snapshot);
    if (!models) throw new WikiFailure("model");
    const resumeRevision =
      !snapshot.recheck && store.getStage(jobId, "data:resume-revision")
        ? read<RevisionResume>("resume-revision")
        : undefined;
    if (
      resumeRevision &&
      (scan.wikiVersion !== 5 ||
        !scan.sourceStamp ||
        !store.getStage(jobId, "data:wiki-protocol") ||
        !/^[1-9]\d*$/.test(String(store.getStage(jobId, "data:cost")?.result_json)))
    )
      return { error: "checkpoint" };
    if (stage !== "intent") {
      const protocol = wikiProtocol(scan, models);
      const saved = store.getStage(jobId, "data:wiki-protocol");
      if (saved && saved.result_json !== JSON.stringify(protocol)) throw new WikiFailure("changed");
      if (!saved) persist({ "wiki-protocol": protocol });
    }
    const { fileImports } = read<Dependencies>("dependencies");
    const catalog = evidenceCatalog(root, scan.files, fileImports, source);
    // Only the sequential replay can establish which revisions and audits are reusable.
    const recheck = new Map<string, string | null>();
    let currentKey = "";
    // A transport retry must cross the same source boundary as the initial request.
    const write: WriteWiki = async (request) => {
      for (let attempt = 0; ; attempt++) {
        checkSources();
        try {
          if (snapshot.recheck && recheck.get(currentKey) !== null)
            throw new WikiFailure("checkpoint");
          const response = await sendRequest(
            snapshot.recheck ? { ...request, recheck: [...recheck] } : request,
          );
          checkSources();
          return response;
        } catch (error) {
          if (!(error instanceof WikiFailure) || error.message !== "transient" || attempt >= 2)
            throw error;
          await NodeTimersPromises.setTimeout(250 * (attempt + 1));
        }
      }
    };
    if (stage === "intent")
      return finish({ files: catalog.paths.length }, { detail: String(catalog.paths.length) });
    const cached = (id: string, key: string) => store.getStage(id, "data:" + key)?.result_json;
    if (resumeRevision?.failedPage) {
      const key = "revision:" + resumeRevision.round + ":" + resumeRevision.failedPage;
      if (cached(jobId, key) !== undefined && cached(jobId, "render-repair:" + key) === undefined)
        throw new WikiFailure("checkpoint");
    }
    const before =
      scan.previous && cached(scan.previous, "plan")
        ? read<WikiPlan>("plan", scan.previous)
        : undefined;
    if ((resumeRevision || snapshot.cacheOnly || snapshot.recheck) && !cached(jobId, "plan"))
      return { error: "checkpoint" };
    const recovery = snapshot.recovery;
    if (recovery) {
      const original = store.getJob(recovery.sourceJobId);
      if (
        original?.repoRoot !== root ||
        original.snapshot.projectId !== snapshot.projectId ||
        (!snapshot.recheck && (existing.length || protectedIds.size))
      )
        return { error: "changed" };
    }
    const plan = recovery
      ? read<WikiPlan>("plan", recovery.sourceJobId)
      : cached(jobId, "plan")
        ? read<WikiPlan>("plan")
        : incremental && before && !scan.replan
          ? before
          : await planWiki(catalog, before, write);
    if (stage === "structure") return finish(plan, { detail: String(plan.pages.length) }, { plan });
    try {
      validatePlan(decodePlan(plan), catalog.paths);
    } catch {
      return { error: "validation:plan" };
    }
    if (!cached(jobId, "plan")) persist({ plan });
    const previous = new Map(existing.map((p) => [p.id, p]));
    const inputs: Record<string, string> = Object.create(null);
    const targets = new Set<string>();
    for (const [index, topic] of plan.pages.entries()) {
      const old = previous.get(topic.key);
      const hash = NodeCrypto.createHash("sha256")
        .update(JSON.stringify([index, topic]))
        .digest("hex");
      inputs[topic.key] = hash;
      if (
        !incremental ||
        !old ||
        !!old.audit?.issues.length ||
        managed[topic.key]?.input !== hash ||
        topic.files.some(affected) ||
        old.relevantFiles?.some(affected) ||
        fileImports.some((edge) => affected(edge.to) && old.relevantFiles?.includes(edge.from))
      )
        targets.add(topic.key);
    }
    if (targets.size || scan.replan) targets.add("overview");
    for (const topic of [...plan.pages].reverse()) {
      if (targets.has(topic.key) && topic.parent) targets.add(topic.parent);
      if (protectedIds.has(topic.key)) targets.delete(topic.key);
    }
    if (snapshot.recheck) {
      const prior = read<WikiPageDraft[]>(stage);
      targets.clear();
      for (const page of prior) {
        if ((!allowed(page) || !previous.has(page.id)) && !unchangedConfirmation(page))
          return { error: "changed" };
        targets.add(page.id);
      }
    }
    const readOnly: ReaderNode[] = [];
    const confirmed = nodes.filter((n) => n.wikiOrder !== undefined);
    if (confirmed.some((n) => !Object.hasOwn(inputs, n.id))) return { error: "changed" };
    for (const topic of plan.pages) {
      if (targets.has(topic.key) && !protectedIds.has(topic.key)) continue;
      const node = nodes.find((n) => n.id === topic.key) ?? previous.get(topic.key);
      if (!node) return { error: "changed" };
      const { anchors } = gatherEvidence(catalog, topic, rev, scan.dirty);
      if (!anchors.length) return { error: "changed" };
      if (node.status === "draft" && !allowed(node)) {
        if (
          node.audit?.issues.length ||
          !node.anchors.length ||
          !node.anchors.every((a) => a.type === "code" && anchors.some((b) => b.path === a.path))
        )
          return { error: "changed" };
        // Unconfirmed human edits are not model inputs. Use only fresh, filtered source facts.
        const current = anchors.find((b) =>
          node.anchors.some((a) => a.type === "code" && a.path === b.path),
        )!;
        if (extractLines(currentSource(current.path), ...current.range) !== current.snippet)
          return { error: "changed" };
        readOnly.push({
          ...node,
          summary: "人工草稿未确认，仅核对当前源码",
          body: current.snippet,
        });
        continue;
      }
      const approved = node.status === "confirmed";
      if (
        (!approved && node.status !== "draft") ||
        (approved
          ? managed[node.id]?.facts !== facts(node)
          : managed[node.id]?.published !== digest(node)) ||
        !node.anchors.length ||
        typeof node.body !== "string" ||
        !safeWikiText(node.body) ||
        !safeWikiText(node.summary) ||
        !node.anchors.every(
          (a) =>
            a.type === "code" &&
            (!approved ||
              (a.rev.commit === scan.commit && a.rev.dirtyHash === (scan.dirty[a.path] ?? null))) &&
            anchors.some(
              (b) =>
                b.path === a.path &&
                b.snippet === a.snippet &&
                b.snippetHash === a.snippetHash &&
                b.range[0] === a.range[0] &&
                b.range[1] === a.range[1],
            ) &&
            extractLines(currentSource(a.path), ...a.range) === a.snippet,
        )
      )
        return { error: "changed" };
      if (!targets.has(topic.key)) readOnly.push(node);
    }
    const inspect = recovery && inspectJob(store, recovery.sourceJobId, catalog);
    if (
      recovery &&
      inspect &&
      (inspect.summary.receipt !== recovery.receipt ||
        inspect.summary.budget !== recovery.budget ||
        !inspect.summary.reusable.length ||
        digest(plan) !== digest(inspect.plan) ||
        digest(plan) !== digest(read("plan")) ||
        targets.size !== plan.pages.length)
    )
      return { error: "checkpoint" };
    const model = models.standard;
    const pages = await enrichWiki({
      jobId,
      ...(inspect && { reuse: inspect.lookup }),
      ...(resumeRevision && { resumeRevision }),
      readFailure: (key) => {
        try {
          const value = JSON.parse(String(cached(jobId, "wiki-diagnostic:" + key)));
          return value && typeof value === "object" ? value : undefined;
        } catch {
          return undefined;
        }
      },
      reserveRepair: (key, hash) => {
        const marker = "render-repair:" + key;
        if (cached(jobId, marker) !== undefined)
          throw new WikiFailure("checkpoint-input:" + key.split(":")[2]);
        persist({ [marker]: hash });
      },
      legacy: scan.wikiVersion === 4 && !!snapshot.cacheOnly,
      cacheOnly: !!snapshot.cacheOnly,
      ...(snapshot.recheck && snapshot.review && { recheck: snapshot.review.keys }),
      concurrency: parseWikiConcurrency(process.env.READER_WIKI_CONCURRENCY),
      plan,
      catalog,
      previous: readOnly,
      protectedIds,
      targets,
      rev,
      dirty: scan.dirty,
      write,
      model: [model.model, model.options?.[0]?.value].filter(Boolean).join(" · "),
      models,
      startRecheck: (keys) => {
        for (const key of keys) recheck.set(key, null);
      },
      readCheckpoint: <T>(key: string) => {
        const raw = cached(jobId, key);
        if (recheck.has(key)) {
          currentKey = key;
          if (raw !== undefined)
            recheck.set(key, NodeCrypto.createHash("sha256").update(String(raw)).digest("hex"));
        }
        if (raw === undefined) return undefined;
        try {
          const value = JSON.parse(String(raw)) as VersionedCheckpoint<T>;
          if (resumeRevision && !value) throw new WikiFailure("checkpoint");
          return value;
        } catch {
          if (resumeRevision) throw new WikiFailure("checkpoint");
          return undefined;
        }
      },
      writeCheckpoint: (key, value) => {
        persist({ [key]: value });
        if (recheck.has(key)) recheck.set(key, digest(value));
      },
      diagnostic: (value) => {
        const prefix =
          "requestFingerprint" in value ? "wiki-diagnostic:" : "wiki-checkpoint-diagnostic:";
        const key = prefix + value.checkpoint;
        if (resumeRevision && cached(jobId, key) !== undefined)
          persist({ [key + ":" + sequence]: value });
        else persist({ [key]: value });
      },
      progress: (event) => send(event),
    });
    checkSources();
    return finish(
      pages,
      {
        status: pages.some((p) => p.audit?.issues.length)
          ? "warning"
          : pages.length
            ? "done"
            : "skipped",
        detail: String(pages.length),
      },
      { inputs, plan, protectedSnapshot, candidates: digest([jobId, scan.commit, pages]) },
    );
  }

  const beforeRedraft = incremental && stage === "anchors";
  if (!beforeRedraft && read<string>("protectedSnapshot") !== protectedSnapshot)
    return { error: "changed" };
  const candidates = beforeRedraft
    ? []
    : read<WikiPageDraft[]>(incremental ? "redraft" : "behavior");
  if (!beforeRedraft && digest([jobId, scan.commit, candidates]) !== read<string>("candidates"))
    return { error: "checkpoint" };
  if (candidates.some((p) => !allowed(p) && !unchangedConfirmation(p))) return { error: "changed" };
  const pages = candidates.filter(allowed);
  const check = (items: ReaderNode[]): Checks => {
    const resolveCode = createGitAnchorResolver(root);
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
        const status = verified.get(key) ?? resolveCode(a).status;
        verified.set(key, status);
        anchors.push({ ...a, nodeId: n.id, status });
        return status;
      });
      if ((index + 1) % 5 === 0 || index + 1 === items.length) {
        send({
          phase: "anchors",
          done: index + 1,
          total: items.length,
          percent: Math.floor((100 * (index + 1)) / items.length),
        });
      }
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
        : [...nodes, ...pages],
    );
    const statuses = Object.values(checked.resolutions).flat();
    return finish(
      checked,
      {
        status: statuses.includes("lost") || statuses.includes("changed") ? "warning" : "done",
        detail: String(statuses.length),
      },
      { verification: digest([pages, checked]) },
    );
  }
  const checks = read<Checks>("anchors");
  if (!incremental && digest([pages, checks]) !== read<string>("verification"))
    return { error: "checkpoint" };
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
    if (protectedIds.has(id)) {
      if (managed[id]) next[id] = managed[id];
      continue;
    }
    const page = published.get(id);
    if (page)
      next[id] = {
        input,
        published: digest(page),
        facts: facts(page),
        statuses: checks.resolutions[id]!,
      };
    else if (managed[id]) next[id] = managed[id];
  }
  for (const node of nodes) {
    if (
      node.wikiOrder !== undefined &&
      node.anchors.some(
        (a) => a.type !== "code" || extractLines(currentSource(a.path), ...a.range) !== a.snippet,
      )
    )
      return { error: "changed" };
    if (typeof node.body !== "string") continue;
    qualityPages.push({ ...node, body: node.body, status: "draft" });
  }
  const unchecked = qualityPages.filter((p) => !Object.hasOwn(checks.resolutions, p.id));
  if (unchecked.length) Object.assign(checks.resolutions, check(unchecked).resolutions);
  const report = checkWikiQuality(qualityPages, {
    resolutions: checks.resolutions,
    requiredLayers: [],
    requiredSections: [],
  });
  for (const page of pages) {
    if (!snapshot.ai) continue;
    const statuses = checks.resolutions[page.id];
    if (
      !page.audit ||
      !page.anchors.length ||
      statuses?.length !== page.anchors.length ||
      statuses.some((s) => s !== "exact") ||
      !page.anchors.every(
        (a) =>
          a.type === "code" &&
          a.rev.commit === scan.commit &&
          a.rev.dirtyHash === (scan.dirty[a.path] ?? null) &&
          extractLines(currentSource(a.path), ...a.range) === a.snippet,
      )
    )
      return { error: "changed" };
    if (report.violations.some((v) => v.pageId === page.id && v.rule !== "Q8"))
      return { error: "validation:" + page.id };
  }
  checkSources();
  const blocked = pages.filter((p) => p.audit?.issues.length);
  const keys = [...new Set(blocked.flatMap((p) => p.audit!.issues.map((i) => i.key)))];
  if (
    blocked.some((p) => p.audit!.issues.some((i) => i.scope === "book")) &&
    qualityPages.some((p) => !published.has(p.id) && p.wikiOrder !== undefined)
  )
    return { error: "validation:audit" };
  return finish(
    {
      pages,
      remove,
      anchors: checks.anchors,
      report,
      managed: next,
      previousDrafts: digest(existing),
    } satisfies Publication,
    {
      review: {
        ready: pages.length - blocked.length,
        blocked: blocked.length,
        keys,
        ...(snapshot.review?.superseded && { superseded: snapshot.review.superseded }),
        ...(remove.length && { superseded: remove }),
      },
      status: blocked.length || (!report.passed && pages.length) ? "warning" : "done",
      detail: String(pages.length + checks.review.length),
    },
  );
}

export async function runStage(args: string[]) {
  if (args[0] === "projection" && args.length === 4) {
    const facts = await readProjectionInput(args[1]!, args[2]!, args[3]!);
    process.stdout.write(JSON.stringify(facts));
    return;
  }

  if (args[3] === "preflight") {
    const store = new ReaderSqliteStore({ homeDir: args[0]!, readOnly: true });
    try {
      const saved = store.getJob(args[1]!);
      if (saved?.snapshot.sequence !== Number(args[2])) throw new WikiFailure("changed");
      process.stdout.write(JSON.stringify(inspectJob(store, args[1]!).summary));
    } catch (error) {
      process.stdout.write(
        JSON.stringify({ error: error instanceof WikiFailure ? error.message : "checkpoint" }),
      );
    } finally {
      store.close();
    }
    return;
  }
  const store = new ReaderSqliteStore({ homeDir: args[0]! });
  const input = NodeReadline.createInterface({ input: process.stdin });
  let nextRequestId = 1;
  let closed = false;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  >();
  const failAllPending = () => {
    closed = true;
    for (const entry of pending.values()) entry.reject(new WikiFailure("model"));
    pending.clear();
  };
  input.on("line", (line) => {
    let reply: { requestId?: number; error?: string; value?: unknown };
    try {
      reply = JSON.parse(line) as { requestId?: number; error?: string; value?: unknown };
    } catch {
      failAllPending();
      return;
    }
    const id = reply.requestId ?? pending.keys().next().value;
    if (id === undefined) return;
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (reply.error === "invalid-structured-output") entry.resolve(wikiDecodeFailure);
    else if (reply.error) entry.reject(new WikiFailure(reply.error));
    else entry.resolve(reply.value);
  });
  input.on("close", failAllPending);
  const write = (request: WorkerRequest) =>
    new Promise<unknown>((resolve, reject) => {
      if (closed) {
        reject(new WikiFailure("model"));
        return;
      }
      const requestId = nextRequestId++;
      pending.set(requestId, { resolve, reject });
      send({ ...request, requestId });
    });
  try {
    send(await analyze(store, args[1]!, Number(args[2]), write));
  } catch (error) {
    send({ error: error instanceof WikiFailure ? error.message : "analysis" });
  } finally {
    input.close();
    process.stdin.destroy();
    store.close();
  }
}
