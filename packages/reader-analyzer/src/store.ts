// oxlint-disable effecttsgo/node-builtin-import -- standalone Node CLI without an Effect runtime
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  parseReaderYaml,
  parseCorrectionsJsonl,
  type CorrectionRecord,
  stringifyReaderYaml,
  validateRepoRelativePath,
  type ReaderConfig,
  type ArchitectureModel,
  type ReaderNode,
} from "@taskforge-reader/core";
import { stringify } from "yaml";
import { wikiPrompt, wikiSpec } from "./templates.ts";
export interface ReaderOptions {
  repoRoot: string;
  readerDir?: string;
  readOnlyRepo?: boolean;
}
function canonical(file: string): string {
  if (NodeFS.lstatSync(file, { throwIfNoEntry: false })) return NodeFS.realpathSync(file);
  return NodePath.join(canonical(NodePath.dirname(file)), NodePath.basename(file));
}
function inside(parent: string, child: string) {
  const p = NodePath.relative(parent, child);
  return p !== ".." && !p.startsWith(".." + NodePath.sep) && !NodePath.isAbsolute(p);
}
export function readerDirectory(options: ReaderOptions) {
  const root = NodeFS.realpathSync(options.repoRoot),
    dir = canonical(NodePath.resolve(options.readerDir ?? NodePath.join(root, ".reader")));
  if (inside(dir, root) || (options.readOnlyRepo && inside(root, dir)))
    throw new Error("Choose an external --reader-dir for a read-only repository");
  return dir;
}
export function readerPath(dir: string, name: string) {
  const safe = validateRepoRelativePath(name);
  if (!safe.ok) throw new Error(safe.reason);
  let target = dir;
  for (const part of safe.path.split("/")) {
    target = NodePath.join(target, part);
    if (NodeFS.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error("Symbolic link in Reader directory: " + name);
  }
  return target;
}
export function readText(dir: string, name: string) {
  return NodeFS.readFileSync(readerPath(dir, name), "utf8");
}
export function writeText(dir: string, name: string, content: string) {
  const file = readerPath(dir, name);
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  const temp = file + "." + NodeCrypto.randomUUID() + ".tmp";
  try {
    NodeFS.writeFileSync(temp, content, { flag: "wx" });
    NodeFS.renameSync(temp, file);
  } finally {
    if (NodeFS.existsSync(temp)) NodeFS.unlinkSync(temp);
  }
}
export function withReaderLock<T>(dir: string, fn: () => T): T {
  const locks = readerPath(dir, ".cache/locks");
  NodeFS.mkdirSync(locks, { recursive: true });
  // A unique filename lets concurrent writers reclaim a dead owner without unlinking its successor.
  const own = process.pid + "." + NodeCrypto.randomUUID();
  const file = NodePath.join(locks, own);
  NodeFS.writeFileSync(file, "", { flag: "wx" });
  try {
    for (const entry of NodeFS.readdirSync(locks)) {
      if (entry === own) continue;
      const match = entry.match(/^(\d+)\.[a-f\d-]+$/);
      if (!match) continue;
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          NodeFS.rmSync(NodePath.join(locks, entry), { force: true });
          continue;
        }
        throw error;
      }
      throw new Error("Another Reader operation is active");
    }
    if (NodeFS.existsSync(readerPath(dir, ".cache/pending.json")))
      finishDecision(dir, JSON.parse(readText(dir, ".cache/pending.json")));
    return fn();
  } finally {
    NodeFS.unlinkSync(file);
  }
}
export function initReader(options: ReaderOptions) {
  const dir = readerDirectory(options);
  const initial: Record<string, string> = {
    "reader.yaml": stringifyReaderYaml({ schemaVersion: 1, ignore: [], map: { maxTokens: 8192 } }),
    "README.md":
      "# TaskForge Reader\n\nEdit intent, architecture and flows here. Run reader analyze to rebuild .cache/MAP.md. Use reader confirm --node ID to confirm one draft.\n",
    "wiki-spec.md": wikiSpec,
    "wiki-prompt.md": wikiPrompt,
    ".gitattributes": "corrections.jsonl merge=union\n",
    ".gitignore": ".cache/\n",
    "intent/intent.md": "# Intent\n",
    "intent/invariants.yaml": "[]\n",
    "structure/architecture.yaml": "modules: []\nrules: []\n",
    "corrections.jsonl": "",
  };
  withReaderLock(dir, () => {
    for (const [file, text] of Object.entries(initial))
      if (!NodeFS.existsSync(readerPath(dir, file))) writeText(dir, file, text);
  });
  return { readerDir: dir };
}
export function loadModel(dir: string) {
  const config = parseReaderYaml(readText(dir, "reader.yaml")) as ReaderConfig;
  const rawArchitecture = parseReaderYaml(readText(dir, "structure/architecture.yaml")) as
    | ArchitectureModel
    | { body?: ArchitectureModel };
  const architecture: ArchitectureModel =
    rawArchitecture &&
    typeof rawArchitecture === "object" &&
    "body" in rawArchitecture &&
    !("modules" in rawArchitecture) &&
    rawArchitecture.body
      ? rawArchitecture.body
      : (rawArchitecture as ArchitectureModel);
  const intent = readText(dir, "intent/intent.md");
  const groups = new Map<string, ReaderNode[]>();
  for (const folder of ["behavior/flows", "pages", "drafts"]) {
    const base = readerPath(dir, folder);
    if (NodeFS.existsSync(base))
      for (const file of NodeFS.readdirSync(base)
        .sort()
        .filter((n) => /\.ya?ml$/.test(n))) {
        const name = folder + "/" + file;
        groups.set(name, [parseReaderYaml(readText(dir, name)) as ReaderNode]);
      }
  }
  const invariantFile = "intent/invariants.yaml";
  const entries = parseReaderYaml(readText(dir, invariantFile));
  if (!Array.isArray(entries)) throw new Error("Expected an array in " + invariantFile);
  groups.set(invariantFile, entries);
  return { config, architecture, intent, groups, nodes: [...groups.values()].flat() };
}
export function writeNodes(dir: string, file: string, nodes: ReaderNode[]) {
  writeText(
    dir,
    file,
    stringify(file === "intent/invariants.yaml" ? nodes : nodes[0], {
      aliasDuplicateObjects: false,
    }),
  );
}

interface Pending {
  file: string;
  nodes: ReaderNode[];
  record: CorrectionRecord;
}
function finishDecision(dir: string, pending: Pending) {
  const log = readText(dir, "corrections.jsonl");
  writeNodes(dir, pending.file, pending.nodes);
  if (!parseCorrectionsJsonl(log).some((r) => r.id === pending.record.id))
    writeText(
      dir,
      "corrections.jsonl",
      log.trimEnd() + (log.trim() ? "\n" : "") + JSON.stringify(pending.record) + "\n",
    );
  NodeFS.unlinkSync(readerPath(dir, ".cache/pending.json"));
}
export function commitDecision(dir: string, pending: Pending) {
  writeText(dir, ".cache/pending.json", JSON.stringify(pending));
  finishDecision(dir, pending);
}
