// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- standalone Node CLI without an Effect runtime
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  assertNodeMutationAllowed,
  checkWikiQuality,
  deriveNodeStatus,
  extractLines,
  generateMapMarkdown,
  hashNormalizedSnippet,
  parseCorrectionsJsonl,
  stringifyReaderYaml,
  validateReaderModel,
  type Anchor,
  type AnchorStatus,
  type CorrectionRecord,
  type JsonValue,
  type ReaderNode,
  type SymbolSpan,
  type WikiPageDraft,
} from "@taskforge-reader/core";
import { git, readSource, revision } from "./git.ts";
import {
  createGitAnchorResolver,
  currentRevision,
  keepConfirmedCommitRef,
  type GitAnchorResolution,
} from "./gitAnchors.ts";
import { analyzeDependencies, importSpecifiers, supportsDependencies } from "./dependencies.ts";
import { importDocument, isIntentDocument } from "./docImporter.ts";
import { analyzeHotspots } from "./hotspots.ts";
import { detectLanguage, scanRepository } from "./scanner.ts";
import { extractSymbols } from "./symbols.ts";
import {
  loadModel,
  commitDecision,
  readText,
  readerDirectory,
  readerPath,
  withReaderLock,
  writeNodes,
  writeText,
  type ReaderOptions,
} from "./store.ts";

function resolveAnchor(
  root: string,
  anchor: Anchor,
  resolveCode: (anchor: Extract<Anchor, { type: "code" }>) => GitAnchorResolution,
) {
  if (anchor.type === "code") return resolveCode(anchor);
  let valid = false;
  if (anchor.type === "doc") {
    try {
      const text = readSource(root, anchor.path);
      valid =
        !anchor.section ||
        text
          .split(/\r?\n/)
          .filter((l) => /^#{1,6}\s/.test(l))
          .some(
            (l) =>
              l
                .replace(/^#{1,6}\s+/, "")
                .replace(/\s+#+$/, "")
                .trim() === anchor.section,
          );
    } catch {
      /* Missing source. */
    }
  } else valid = /^https?:\/\/[^/]+/.test(anchor.url);
  return { status: valid ? ("exact" as const) : ("lost" as const) };
}
function assess(root: string, nodes: ReaderNode[]) {
  const resolveCode = createGitAnchorResolver(root);
  const resolutions = Object.fromEntries(
    nodes.map((n) => [n.id, n.anchors.map((a) => resolveAnchor(root, a, resolveCode))]),
  );
  const statuses: Record<string, AnchorStatus[]> = Object.fromEntries(
    Object.entries(resolutions).map(([id, rr]) => [id, rr.map((r) => r.status)]),
  );
  return {
    resolutions,
    statuses,
    nodes: nodes.map((n) => ({ ...n, status: deriveNodeStatus(n.status, statuses[n.id]!) })),
  };
}
export function validateRepository(options: ReaderOptions) {
  let model: ReturnType<typeof loadModel>;
  try {
    model = loadModel(readerDirectory(options));
  } catch (error) {
    return { ok: false, errors: [String(error)] };
  }
  const result = validateReaderModel(model.nodes, model.config);
  if (
    !Array.isArray(model.architecture?.modules) ||
    !Array.isArray(model.architecture.rules) ||
    model.architecture.modules.some(
      (m) =>
        !m?.id || !Array.isArray(m.paths) || m.paths.some((p: unknown) => typeof p !== "string"),
    ) ||
    model.architecture.rules.some(
      (r) =>
        !r ||
        typeof r !== "object" ||
        !/^[^>]+->\s*[^>]+$/.test(("allow" in r ? r.allow : r.forbid) ?? ""),
    )
  )
    result.errors.push("Invalid architecture modules or dependency rules");
  if (result.ok) {
    const resolveCode = createGitAnchorResolver(options.repoRoot);
    for (const n of model.nodes)
      for (const a of n.anchors)
        if (resolveAnchor(options.repoRoot, a, resolveCode).status === "lost")
          result.errors.push(n.id + ": unresolved " + a.type + " anchor");
  }
  return { ok: result.errors.length === 0, errors: result.errors };
}
function renderMap(
  nodes: ReaderNode[],
  statuses: Record<string, AnchorStatus[]>,
  maxTokens = 8192,
) {
  return generateMapMarkdown({ nodes, anchorStatuses: statuses, maxTokens });
}
export function compileMap(options: ReaderOptions) {
  const dir = readerDirectory(options);
  return withReaderLock(dir, () => {
    const model = loadModel(dir),
      review = assess(options.repoRoot, model.nodes);
    const map = renderMap(review.nodes, review.statuses, model.config.map?.maxTokens);
    writeText(dir, ".cache/MAP.md", map);
    return map;
  });
}
interface FileFacts {
  digest: string;
  symbols: SymbolSpan[];
  imports: string[];
}
export function analyzeRepository(
  options: ReaderOptions & {
    since?: string;
    cargoMetadata?: boolean;
    onProgress?: (stage: string, percent: number) => void;
  },
) {
  const dir = readerDirectory(options),
    root = options.repoRoot;
  return withReaderLock(dir, () => {
    const model = loadModel(dir),
      validation = validateReaderModel(model.nodes, model.config);
    if (!validation.ok) throw new Error(validation.errors.join("\n"));
    const rev = currentRevision(root);
    const changed = options.since
      ? git(root, ["diff", "--name-only", "-z", "--no-renames", revision(options.since), "--"])
          .split("\0")
          .filter(Boolean)
      : [];
    const previous: Record<string, FileFacts> = Object.create(null);
    if (options.since && NodeFS.existsSync(readerPath(dir, ".cache/facts.json"))) {
      try {
        const cached = JSON.parse(readText(dir, ".cache/facts.json"));
        if (cached.commit === options.since) Object.assign(previous, cached.fileFacts);
      } catch {
        /* A partial cache is rebuilt. */
      }
    }
    const warnings: string[] = [],
      failed: string[] = [];
    const exclude = NodePath.relative(root, dir).split(NodePath.sep).join("/");
    const files = scanRepository(root, model.config.ignore, warnings).filter(
      (f) => exclude.startsWith("../") || !f.path.startsWith(exclude + "/"),
    );
    options.onProgress?.("scan", 15);
    const fileFacts: Record<string, FileFacts> = Object.create(null),
      drafts: ReaderNode[] = [],
      invariants = [];
    for (const f of files) {
      if (!supportsDependencies(f.language) && !isIntentDocument(f.path)) continue;
      try {
        const content = readSource(root, f.path);
        if (isIntentDocument(f.path)) {
          const doc = importDocument(f.path, content, rev);
          drafts.push(...doc.nodes);
          invariants.push(...doc.invariants);
        }
        if (supportsDependencies(f.language)) {
          const digest = NodeCrypto.createHash("sha256").update(content).digest("hex");
          fileFacts[f.path] =
            previous[f.path]?.digest === digest
              ? previous[f.path]!
              : {
                  digest,
                  imports: importSpecifiers(content, f.language),
                  symbols: extractSymbols(content, f.language),
                };
        }
      } catch (error) {
        failed.push(f.path);
        warnings.push(f.path + ": " + String(error));
      }
    }
    const dependencies = analyzeDependencies(
      root,
      files,
      Object.fromEntries(Object.entries(fileFacts).map(([p, f]) => [p, f.imports])),
      model.architecture,
      options.cargoMetadata === true && !options.readOnlyRepo,
    );
    options.onProgress?.("dependencies", 55);
    const hotspots = analyzeHotspots(
      root,
      files.map((f) => f.path),
      50,
      warnings,
    );
    if (hotspots.disabled) warnings.push("Insufficient Git history: shallow-clone");
    options.onProgress?.("hotspots", 85);
    const anchors = assess(root, model.nodes);
    const { drift, ...graph } = dependencies;
    const facts = {
      commit: rev.commit,
      files,
      fileFacts,
      drafts,
      invariants,
      intent: model.intent,
      ...graph,
      uncovered: [...graph.uncovered, ...failed],
      warnings: [...warnings, ...graph.warnings],
    };
    const symbols = Object.fromEntries(Object.entries(fileFacts).map(([p, f]) => [p, f.symbols]));
    for (const [name, data] of Object.entries({
      facts,
      drift,
      hotspots,
      anchors: anchors.resolutions,
      symbols,
    }))
      writeText(dir, ".cache/" + name + ".json", JSON.stringify(data, null, 2) + "\n");
    writeText(
      dir,
      ".cache/MAP.md",
      renderMap(anchors.nodes, anchors.statuses, model.config.map?.maxTokens),
    );
    options.onProgress?.("anchors", 100);
    return {
      facts,
      drift,
      hotspots,
      anchors: anchors.resolutions,
      changedFiles: options.since
        ? [
            ...new Set([
              ...changed,
              ...git(root, ["ls-files", "--others", "--exclude-standard", "-z"])
                .split("\0")
                .filter((p) => files.some((f) => f.path === p)),
            ]),
          ].sort()
        : [],
      reviewQueue: anchors.nodes.filter((n) => n.status === "needs-review").map((n) => n.id),
    };
  });
}
export function wikiCheck(options: ReaderOptions) {
  const model = loadModel(readerDirectory(options));
  const pages = model.nodes.filter(
    (n): n is ReaderNode & { body: string } => typeof n.body === "string",
  );
  const drafts: WikiPageDraft[] = pages.map((p) => ({ ...p, status: "draft" }));
  return checkWikiQuality(drafts, {
    resolutions: assess(options.repoRoot, pages).statuses,
    modules: model.architecture.modules.map((m) => m.id),
  });
}
export function migrateReaderDir(options: ReaderOptions) {
  const dir = readerDirectory(options);
  return withReaderLock(dir, () => {
    const model = loadModel(dir);
    for (const obj of [model.config, ...model.nodes])
      if (![undefined, 0, 1].includes(obj.schemaVersion)) throw new Error("Unknown schemaVersion");
    const upgraded = model.nodes.map((n) => ({
      ...n,
      schemaVersion: 1 as const,
      aliases: n.aliases ?? [],
      refs: n.refs ?? {},
    }));
    const config = { ...model.config, schemaVersion: 1 };
    const result = validateReaderModel(upgraded, config);
    if (!result.ok) throw new Error(result.errors.join("\n"));
    for (const [file, group] of model.groups)
      writeNodes(
        dir,
        file,
        upgraded.filter((n) => group.some((old) => old.id === n.id)),
      );
    writeText(dir, "reader.yaml", stringifyReaderYaml(config));
    return result;
  });
}
interface Decision extends ReaderOptions {
  nodeId: string;
  summary?: string;
  durationMs?: number;
}
interface Audit extends CorrectionRecord {
  durationMs: number;
  editCount: number;
  action: string;
}
function decide(options: Decision, action: "confirm" | "refresh" | "edit" | "dispute") {
  const start = performance.now(),
    dir = readerDirectory(options),
    root = options.repoRoot;
  return withReaderLock(dir, () => {
    const model = loadModel(dir);
    let group = [...model.groups].find(([, nodes]) => nodes.some((n) => n.id === options.nodeId));
    let node = group?.[1].find((n) => n.id === options.nodeId);
    if (!node && action === "confirm" && NodeFS.existsSync(readerPath(dir, ".cache/facts.json"))) {
      const cached = JSON.parse(readText(dir, ".cache/facts.json")).drafts as ReaderNode[];
      node = cached.find((n) => n.id === options.nodeId);
      if (node) {
        const file =
          node.kind === "invariant" ? "intent/invariants.yaml" : "pages/" + node.id + ".yaml";
        group = [file, model.groups.get(file) ?? []];
      }
    }
    if (!node || !group) throw new Error("Unknown node: " + options.nodeId);
    const resolveCode = createGitAnchorResolver(root);
    const states = node.anchors.map((a) => resolveAnchor(root, a, resolveCode).status),
      status = deriveNodeStatus(node.status, states);
    if (action === "confirm" ? status !== "draft" : status !== "needs-review")
      throw new Error("Node is not eligible for " + action);
    const nextStatus = action === "dispute" ? "disputed" : "confirmed";
    const permission = assertNodeMutationAllowed(status, nextStatus, "human");
    if (!permission.ok) throw new Error(permission.reason);
    if (action === "edit" && !options.summary?.trim())
      throw new Error("Expected an edited summary");
    if (
      nextStatus === "confirmed" &&
      (!states.length ||
        states.includes("lost") ||
        (action === "confirm" && states.includes("changed")))
    )
      throw new Error("Confirmation requires resolvable evidence");
    const author =
      git(root, ["config", "user.name"]).trim() +
      " <" +
      git(root, ["config", "user.email"]).trim() +
      ">";
    const createdAt = new Date().toISOString();
    const rev = currentRevision(root);
    const anchors = node.anchors.map((a) => {
      if (a.type !== "code" || action === "dispute") return a;
      const result = resolveCode(a);
      if (!result.resolvedPath || !result.resolvedRange) throw new Error("Unresolved code anchor");
      const path = result.resolvedPath,
        range = result.resolvedRange,
        snippet = extractLines(readSource(root, path), ...range)!;
      return {
        ...a,
        path,
        range,
        snippet: snippet.slice(0, 4096),
        snippetHash: hashNormalizedSnippet(snippet, detectLanguage(path)),
        rev: currentRevision(root, path),
      };
    });
    const next: ReaderNode = {
      ...node,
      status: nextStatus,
      summary: options.summary ?? node.summary,
      anchors,
      provenance:
        nextStatus === "confirmed"
          ? { ...node.provenance, confirmedBy: author, confirmedAt: createdAt, atRevision: rev }
          : node.provenance,
    };
    const nodes = [...group[1].filter((n) => n.id !== next.id), next];
    const valid = validateReaderModel(
      [...model.nodes.filter((n) => n.id !== next.id), next],
      model.config,
    );
    if (!valid.ok) throw new Error(valid.errors.join("\n"));
    const editCount = Number(next.summary !== node.summary),
      durationMs = options.durationMs ?? Math.round(performance.now() - start);
    if (!Number.isFinite(durationMs) || durationMs < 0) throw new Error("Invalid duration");
    const record: Audit = {
      id: NodeCrypto.randomUUID(),
      nodeId: node.id,
      author,
      createdAt,
      patch: [{ op: "replace", path: "", value: JSON.parse(JSON.stringify(next)) as JsonValue }],
      durationMs,
      editCount,
      action,
    };
    const log = parseCorrectionsJsonl(readText(dir, "corrections.jsonl")) as Audit[];
    if (nextStatus === "confirmed")
      for (const commit of new Set([
        rev.commit,
        ...anchors.flatMap((a) => (a.type === "code" ? [a.rev.commit] : [])),
      ]))
        keepConfirmedCommitRef(root, commit, options);
    const pending = { file: group[0], nodes, record };
    commitDecision(dir, pending);
    const history = [...log, record];
    const confirmations = history.filter((r) => ["confirm", "edit", "refresh"].includes(r.action));
    return {
      nodeId: node.id,
      status: nextStatus,
      durationMs,
      editCount,
      editRate: confirmations.filter((r) => r.editCount > 0).length / (confirmations.length || 1),
      samplingAlert:
        history.length > 10 &&
        history.slice(-11).every((r) => r.action !== "dispute" && r.editCount === 0),
    };
  });
}
export function confirmNode(options: Decision) {
  return decide(options, "confirm");
}
export function reviewNode(options: Decision & { action: "refresh" | "edit" | "dispute" }) {
  return decide(options, options.action);
}
