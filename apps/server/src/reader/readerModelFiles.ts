import {
  computeArchitectureDrift,
  parseCorrectionsJsonl,
  parseReaderYaml,
  validateReaderModel,
  validateRepoRelativePath,
  type ReaderNode,
} from "@taskforge-reader/core";
import type { ReaderSqliteStore } from "@taskforge-reader/mcp";
import { ReaderModel, ReaderModelNode, ReaderRpcError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

export function modelError(message: string) {
  return new ReaderRpcError({ code: "storage_error", message });
}
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface Entry {
  node: ReaderNode;
  file: string;
  source?: boolean;
}

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const isModules = Schema.is(ReaderModel.fields.modules);
const isHotspots = Schema.is(ReaderModel.fields.hotspots);
const isTemporalCouplings = Schema.is(ReaderModel.fields.temporalCouplings);
const anchorSchema = ReaderModelNode.fields.evidence.value.fields.anchor;
const isNode = Schema.is(
  Schema.Struct({
    schemaVersion: Schema.Literal(1),
    id: Schema.NonEmptyString,
    aliases: Schema.Array(Schema.String),
    refs: Schema.Record(Schema.String, Schema.Array(Schema.String)),
    title: Schema.String,
    kind: ReaderModelNode.fields.kind,
    summary: Schema.String,
    status: Schema.Literals(["draft", "confirmed", "needs-review", "disputed", "stale"]),
    provenance: Schema.Struct({
      confirmedBy: Schema.optionalKey(Schema.String),
      confirmedAt: Schema.optionalKey(Schema.String),
      atRevision: Schema.Struct({ commit: Schema.String, dirtyHash: Schema.NullOr(Schema.String) }),
    }),
    body: Schema.Json,
    call: ReaderModelNode.fields.call,
    anchors: Schema.Array(anchorSchema),
    relevantFiles: Schema.optionalKey(Schema.Array(Schema.String)),
    parentId: Schema.optionalKey(Schema.String),
  }),
);

export function groupRows(data: unknown): unknown[] {
  return Array.isArray(data)
    ? data
    : record(data) && Array.isArray(data.nodes)
      ? data.nodes
      : [data];
}

export function flowSteps(node: ReaderNode): Record<string, unknown>[] {
  return node.kind === "flow" && record(node.body) && Array.isArray(node.body.steps)
    ? node.body.steps.flatMap((step) => (record(step) ? [step] : []))
    : [];
}

function sourceNode(
  kind: ReaderNode["kind"],
  id: string,
  title: string,
  summary: string,
  body: ReaderNode["body"],
): ReaderNode {
  return {
    schemaVersion: 1,
    kind,
    id,
    title,
    summary,
    body,
    aliases: [],
    anchors: [],
    refs: {},
    status: "draft",
    layer: kind === "module" ? "L2" : "L1",
    provenance: { author: "human", atRevision: { commit: "", dirtyHash: null } },
  };
}

const factsFile = ".cache/facts.json";
const invalid = () =>
  modelError("Invalid Reader model. Check the model files and run reader validate.");

export const makeModelFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  // A new page can have missing parents. Reject symlinks even on the .reader directory itself.
  const checked = Effect.fnUntraced(function* (root: string, name: string) {
    const safe = validateRepoRelativePath(name);
    if (!safe.ok)
      return yield* new ReaderRpcError({ code: "invalid_path", message: "Invalid Reader path." });
    let target = root;
    for (const part of safe.path.split("/")) {
      target = path.join(target, part);
      const stat = yield* fs.lstat(target).pipe(
        Effect.catchIf(
          (e) => e.reason._tag === "NotFound",
          () => Effect.succeed(null),
        ),
      );
      if (stat && stat.type !== "File" && stat.type !== "Directory") {
        return yield* new ReaderRpcError({
          code: "invalid_path",
          message: "Reader files cannot use symbolic links or special files.",
        });
      }
    }
    return target;
  });

  const read = Effect.fnUntraced(function* (root: string, name: string, limit = 2 * 1024 * 1024) {
    const target = yield* checked(root, name);
    if (!(yield* fs.exists(target))) return null;
    const info = yield* fs.stat(target);
    if (info.type !== "File" || Number(info.size) > limit) return yield* invalid();
    return yield* fs.readFileString(target);
  });
  const readModelFile = (root: string, file: string) =>
    read(
      root,
      ".reader/" + file,
      file.startsWith(".cache/") || file === "corrections.jsonl"
        ? 64 * 1024 * 1024
        : 4 * 1024 * 1024,
    );
  const parse = Effect.fnUntraced(function* (root: string, file: string) {
    const text = yield* readModelFile(root, file);
    if (text === null) return null;
    if (file.endsWith(".json")) return yield* decodeJson(text).pipe(Effect.mapError(invalid));
    return yield* Effect.try({
      try: () => parseReaderYaml(text),
      catch: invalid,
    });
  });

  const load = Effect.fn("ReaderModel.load")(function* (
    root: string,
    drafts: readonly unknown[],
    store?: ReaderSqliteStore,
  ) {
    const entries = new Map<string, Entry>();
    const sources: Entry[] = [];
    const config = yield* parse(root, "reader.yaml");
    if (config !== null && (!record(config) || config.schemaVersion !== 1)) return yield* invalid();
    const files: string[] = [];
    const folders = ["pages", "drafts", "intent", "structure", "behavior"];
    for (const dir of folders) {
      const folder = yield* checked(root, ".reader/" + dir);
      if (!(yield* fs.exists(folder))) continue;
      for (const item of yield* fs.readDirectoryEntries(folder)) {
        if (item.name.startsWith(".")) continue;
        const file = dir + "/" + item.name;
        if (item.type === "Directory") folders.push(file);
        else if (
          /\.ya?ml$/i.test(file) ||
          file === "intent/intent.md" ||
          /^intent\/decisions\/.*\.md$/i.test(file)
        )
          files.push(file);
      }
    }
    files.sort();
    const groups = yield* Effect.forEach(
      files,
      Effect.fnUntraced(function* (file) {
        return {
          file,
          data: file.endsWith(".md") ? yield* readModelFile(root, file) : yield* parse(root, file),
        };
      }),
      { concurrency: 16 },
    );
    const modules: ReaderModel["modules"][number][] = [];
    for (const { file, data } of groups) {
      if (data == null) continue;
      if (file.endsWith(".md") && typeof data === "string") {
        const title = data.match(/^#\s+(.+)$/m)?.[1] ?? path.basename(file, ".md");
        const id = path.basename(file, ".md");
        if (data.trim() && data.trim() !== "# Intent")
          sources.push({
            file,
            source: true,
            node: sourceNode(id === "intent" ? "intent" : "decision", id, title, "", data),
          });
        continue;
      }
      if (file === "structure/architecture.yaml") {
        const body = record(data) && record(data.body) ? data.body : data;
        if (!record(body) || !isModules(body.modules)) return yield* invalid();
        for (const mod of body.modules) {
          modules.push({ id: mod.id, title: mod.title });
          const summary = "summary" in mod && typeof mod.summary === "string" ? mod.summary : "";
          sources.push({
            file,
            source: true,
            node: sourceNode("module", mod.id, mod.title, summary, mod),
          });
        }
        if (!record(data) || !data.id) continue;
      }
      for (const raw of groupRows(data)) {
        if (!isNode(raw) || entries.has(raw.id)) return yield* invalid();
        entries.set(raw.id, { file, node: raw as ReaderNode });
      }
    }
    const corrections = yield* readModelFile(root, "corrections.jsonl");
    const history = yield* Effect.try({
      try: () => parseCorrectionsJsonl(corrections ?? ""),
      catch: invalid,
    });
    const edited = new Set<string>();
    const stats = { confirmed: 0, edited: 0, consecutive: 0 };
    for (const entry of history) {
      if (!("action" in entry)) continue;
      if (entry.action === "edit") edited.add(entry.nodeId);
      if (entry.action === "confirm") {
        stats.confirmed++;
        if (edited.delete(entry.nodeId)) {
          stats.edited++;
          stats.consecutive = 0;
        } else stats.consecutive++;
      } else if (entry.action === "reject" || entry.action === "edit") stats.consecutive = 0;
    }
    const rejected = new Set(
      history.filter((r) => "action" in r && r.action === "reject").map((r) => r.nodeId),
    );
    const facts = yield* parse(root, factsFile);
    const cached = record(facts) && Array.isArray(facts.drafts) ? facts.drafts : [];
    for (const raw of [...drafts, ...cached]) {
      if (!isNode(raw) || raw.status !== "draft") return yield* invalid();
      if (!entries.has(raw.id) && !rejected.has(raw.id))
        entries.set(raw.id, { file: factsFile, node: raw as ReaderNode });
    }
    const nodes = Array.from(entries.values(), (e) => e.node);
    const validation = validateReaderModel(nodes);
    // References can point at imported Markdown, architecture modules or a page not generated yet.
    if (validation.errors.some((e) => !e.includes(": unknown reference "))) return yield* invalid();
    const names = new Set(nodes.flatMap((n) => [n.id, ...n.aliases]));
    for (const source of sources)
      if (!names.has(source.node.id)) entries.set(source.node.id, source);
    const analysis = yield* Effect.try({ try: () => store?.latestAnalysis(root), catch: invalid });
    const inferred = !modules.length && !!analysis?.architecture.modules.length;
    if (inferred && analysis)
      for (const mod of analysis.architecture.modules)
        modules.push({ id: mod.id, title: mod.title || mod.id });
    const drift = analysis
      ? inferred
        ? { convergent: analysis.edges }
        : computeArchitectureDrift(analysis.architecture, analysis.edges)
      : yield* parse(root, ".cache/drift.json");
    const edges: ReaderModel["edges"][number][] = [];
    if (record(drift)) {
      for (const kind of ["divergent", "absent", "convergent"] as const) {
        const rows = drift[kind];
        if (!Array.isArray(rows)) continue;
        for (const edge of rows) {
          if (!record(edge) || typeof edge.from !== "string" || typeof edge.to !== "string")
            return yield* invalid();
          const rule = edge.violatedRule ?? edge.rule;
          edges.push({
            kind,
            from: edge.from,
            to: edge.to,
            ...(typeof rule === "string" ? { rule } : {}),
          });
        }
      }
    }
    const changes = analysis?.hotspots ?? (yield* parse(root, ".cache/hotspots.json"));
    const hotspots =
      record(changes) && isHotspots(changes.hotspots)
        ? changes.hotspots.filter((h) => validateRepoRelativePath(h.path).ok).slice(0, 100)
        : [];
    const temporalCouplings =
      record(changes) && isTemporalCouplings(changes.temporalCouplings)
        ? changes.temporalCouplings
            .filter(
              (pair) =>
                validateRepoRelativePath(pair.from).ok && validateRepoRelativePath(pair.to).ok,
            )
            .slice(0, 100)
        : [];
    return {
      entries,
      corrections,
      modules,
      ...(stats.confirmed ? { reviewStats: stats } : {}),
      ...(inferred ? { inferred: true } : {}),
      edges,
      hotspots,
      temporalCouplings,
      historyDisabled: record(changes) && changes.disabled === true,
    };
  });

  const replace = Effect.fnUntraced(function* (root: string, file: string, text: string | null) {
    const target = yield* checked(root, ".reader/" + file);
    if (text === null) return yield* fs.remove(target, { force: true });
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    const tmp = target + "." + (yield* random.uuidV4()) + ".tmp";
    yield* Effect.acquireUseRelease(
      fs.writeFileString(tmp, text, { flag: "wx" }),
      () => fs.rename(tmp, target),
      () => fs.remove(tmp, { force: true }).pipe(Effect.ignore),
    );
  });
  const acquire = Effect.fnUntraced(function* (root: string) {
    const dir = yield* checked(root, ".reader/.cache/locks");
    yield* fs.makeDirectory(dir, { recursive: true });
    const own = process.pid + "." + (yield* random.uuidV4());
    const file = path.join(dir, own);
    yield* fs.writeFileString(file, "", { flag: "wx" });
    return { dir, own, file };
  });
  const lock = Effect.fn("ReaderModel.lock")(function* (root: string) {
    const { dir, own } = yield* Effect.acquireRelease(acquire(root), ({ file }) =>
      fs.remove(file, { force: true }).pipe(Effect.ignore),
    );
    if (
      (yield* fs.readDirectory(dir)).some(
        (name) => name !== own && /^\d+\.[a-f\d-]+$/.test(name),
      ) ||
      (yield* fs.exists(path.join(dir, "../pending.json")))
    )
      return yield* modelError("Another Reader operation is pending.");
  });
  return { load, read, readModelFile, replace, lock };
});
