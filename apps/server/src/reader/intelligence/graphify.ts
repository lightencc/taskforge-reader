// oxlint-disable effecttsgo/node-builtin-import -- The configured CLI is a bounded, abortable Node subprocess.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { toolEnvironment } from "./snapshot.ts";
import type { Mark } from "./syntax.ts";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const graphifyVersion = "0.7.18";

interface Graph {
  nodes?: { id: string; label: string; source_file?: string; source_location?: string }[];
  links?: {
    source: string;
    target: string;
    relation: string;
    confidence?: string;
    source_file?: string;
    source_location?: string;
  }[];
}

export async function graphifyMarks(directory: string, signal: AbortSignal) {
  const command = process.env.T3_READER_GRAPHIFY;
  if (!command || !NodePath.isAbsolute(command)) return null;
  const options = {
    cwd: directory,
    signal,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
    timeout: 180_000,
    env: { ...toolEnvironment(directory), GRAPHIFY_REBUILD_MEMORY_LIMIT_MB: "768" },
  };
  const { stdout } = await exec(command, ["--version"], options);
  if (stdout.trim() !== "graphify " + graphifyVersion) throw new Error("graphify-version");
  await exec(command, ["update", ".", "--no-cluster", "--force"], options);
  const path = NodePath.join(directory, "graphify-out", "graph.json");
  if ((await NodeFSP.stat(path)).size > 64 * 1024 * 1024) throw new Error("graphify-size");
  const graph: Graph = JSON.parse(await NodeFSP.readFile(path, "utf8"));
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.links))
    throw new Error("graphify-format");
  return graphMarks(graph.nodes, graph.links, directory);
}

export function graphMarks(
  nodes: NonNullable<Graph["nodes"]>,
  links: NonNullable<Graph["links"]>,
  directory: string,
) {
  // Graphify 0.7.18 can assign the same ID to declarations in files with different extensions.
  const byId = Map.groupBy(nodes, (node) => node.id);
  const endpoint = (id: string, file: string | undefined) => {
    const group = byId.get(id);
    if (!group || group.length === 1) return group?.[0];
    const local = group.filter((node) => node.source_file === file);
    return local.length === 1 ? local[0] : undefined;
  };
  const marks: Mark[] = [];
  const add = (
    ref: { source_file?: string; source_location?: string },
    name: string,
    kind: Mark["kind"],
    relation: string,
    confidence: Mark["confidence"],
  ) => {
    if (!ref.source_file || !ref.source_location || name.length > 256 || !name) return;
    const path = (
      NodePath.isAbsolute(ref.source_file)
        ? NodePath.relative(directory, ref.source_file)
        : ref.source_file
    ).replaceAll("\\", "/");
    const line = /^L(\d+)/.exec(ref.source_location)?.[1];
    if (line)
      marks.push({
        path,
        line: Number(line),
        column: 1,
        name,
        kind,
        relation,
        confidence,
        origin: "graphify",
      });
  };
  for (const node of nodes) {
    if (!node.source_file || node.label === NodePath.basename(node.source_file)) continue;
    add(node, node.label.replace(/\(\)$/, ""), "definition", "", "syntax");
  }
  for (const edge of links) {
    const target = endpoint(edge.target, edge.source_file);
    const caller = endpoint(edge.source, edge.source_file);
    if (!target || !caller) continue;
    if (edge.relation === "calls") {
      add(
        edge,
        target.label.replace(/\(\)$/, ""),
        "call",
        caller.label.replace(/\(\)$/, ""),
        "inferred",
      );
    } else if (edge.relation === "imports_from" && target.source_file) {
      add(
        edge,
        target.source_file.replaceAll("\\", "/"),
        "module",
        "imports",
        edge.confidence === "EXTRACTED" ? "syntax" : "inferred",
      );
    }
  }
  return marks;
}
