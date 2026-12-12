/* oxlint-disable effecttsgo/node-builtin-import -- standalone Node MCP server without Effect runtime */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { parse } from "yaml";
import {
  validateRepoRelativePath,
  validateRevision,
  type ReaderNode,
} from "@taskforge-reader/core";
import {
  extractLines,
  hashNormalizedSnippet,
  resolveCodeAnchor,
  type CodeAnchor,
  type LineRange,
} from "@taskforge-reader/core/relocation";

export function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}
export function string(input: unknown): string {
  if (typeof input !== "string" || !input.trim()) throw new TypeError("Expected a nonempty string");
  return input;
}
export function revision(input: unknown) {
  if (typeof input !== "string" || !validateRevision(input))
    throw new TypeError("Invalid revision");
  return input;
}
function safePath(root: string, input: unknown) {
  const checked = validateRepoRelativePath(string(input));
  if (!checked.ok) throw new TypeError(checked.reason);
  let current = root;
  for (const segment of checked.path.split("/")) {
    current = NodePath.join(current, segment);
    if (NodeFS.lstatSync(current, { throwIfNoEntry: false })) {
      current = NodeFS.realpathSync.native(current);
      if (!validateRepoRelativePath(NodePath.relative(root, current)).ok)
        throw new TypeError("Unsafe repository symlink");
    }
  }
  return current;
}
const maxFileBytes = 2 * 1024 * 1024;
function readText(file: string) {
  const stat = NodeFS.statSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > maxFileBytes)
    throw new Error("Unsupported or oversized repository file");
  return NodeFS.readFileSync(file, "utf8");
}
export class ReaderWorkspace {
  readonly repoRoot: string;
  private readonly readerDir: string;
  constructor(repoRoot: string, readerDir?: string) {
    this.repoRoot = NodeFS.realpathSync.native(repoRoot);
    this.readerDir = readerDir
      ? NodePath.resolve(readerDir)
      : NodePath.join(this.repoRoot, ".reader");
    if (!readerDir) safePath(this.repoRoot, ".reader");
  }
  checkedPath(input: unknown) {
    return safePath(this.repoRoot, input);
  }
  readFile(relative: unknown) {
    return readText(this.checkedPath(relative));
  }
  readNodes(): ReaderNode[] {
    const nodes: ReaderNode[] = [];
    if (!NodeFS.lstatSync(this.readerDir, { throwIfNoEntry: false })) return nodes;
    const root = NodeFS.realpathSync.native(this.readerDir);
    if (this.readerDir === NodePath.join(this.repoRoot, ".reader"))
      safePath(this.repoRoot, ".reader");
    const visit = (dir: string) => {
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (entry.name.startsWith(".") || entry.name === "notes") continue;
        const relative = NodePath.relative(root, NodePath.join(dir, entry.name));
        const file = safePath(root, relative);
        if (entry.isDirectory()) visit(file);
        else if (/\.ya?ml$/i.test(entry.name)) {
          const data: unknown = parse(readText(file) ?? "", { maxAliasCount: 0 });
          const rows = Array.isArray(data)
            ? data
            : record(data) && Array.isArray(data.nodes)
              ? data.nodes
              : [data];
          for (const row of rows)
            if (record(row) && typeof row.id === "string" && typeof row.status === "string")
              nodes.push(row as unknown as ReaderNode);
        } else if (entry.isSymbolicLink() && NodeFS.statSync(file).isDirectory())
          throw new Error("Linked Reader directories are unsupported");
      }
    };
    visit(root);
    return nodes;
  }
  private git(args: string[]) {
    try {
      return NodeChildProcess.execFileSync(
        "git",
        [
          "--no-lazy-fetch",
          "--literal-pathspecs",
          "-c",
          "core.fsmonitor=false",
          "-C",
          this.repoRoot,
          ...args,
        ],
        {
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
            ),
            GIT_CEILING_DIRECTORIES: NodePath.dirname(this.repoRoot),
          },
          shell: false,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 3000,
          maxBuffer: maxFileBytes,
        },
      );
    } catch {
      return null;
    }
  }
  resolve(input: unknown) {
    if (!record(input)) throw new TypeError("Expected a code anchor");
    const file = this.checkedPath(input.path);
    const validated = validateRepoRelativePath(string(input.path));
    if (!validated.ok) throw new Error(validated.reason);
    const original = validated.path;
    const range = input.range;
    if (
      !Array.isArray(range) ||
      range.length !== 2 ||
      !range.every(Number.isSafeInteger) ||
      range[0] < 1 ||
      range[1] < range[0]
    )
      throw new TypeError("Invalid anchor range");
    const lines: LineRange = [range[0], range[1]];
    const commit =
      input.rev === undefined ? null : revision(record(input.rev) ? input.rev.commit : input.rev);
    const reachable = !commit || this.git(["cat-file", "-e", commit + "^{commit}"]) !== null;
    let resolvedPath = original;
    let content = readText(file);
    if (content === null && commit && reachable) {
      const diff =
        this.git([
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--name-status",
          "-z",
          "-M",
          commit,
          "--",
        ])?.split("\0") ?? [];
      for (let i = 0; i < diff.length;) {
        const status = diff[i++] ?? "",
          old = diff[i++];
        if (status.startsWith("R") || status.startsWith("C")) {
          const dest = diff[i++];
          if (status.startsWith("R") && old === original && dest) {
            content = readText(this.checkedPath(dest));
            resolvedPath = dest;
            break;
          }
        }
      }
    }
    const lang = NodePath.extname(original).slice(1);
    const source =
      input.snippet === undefined && commit && reachable
        ? this.git(["cat-file", "blob", commit + ":" + original])
        : content;
    const snippet =
      input.snippet === undefined
        ? (extractLines(source ?? "", ...lines) ?? "")
        : string(input.snippet);
    const anchor: CodeAnchor = {
      type: "code",
      path: original,
      range: lines,
      rev: {
        commit: commit ?? this.git(["rev-parse", "--verify", "HEAD"])?.trim() ?? "0".repeat(40),
        dirtyHash:
          record(input.rev) && typeof input.rev.dirtyHash === "string" ? input.rev.dirtyHash : null,
      },
      snippet,
      snippetHash:
        input.snippetHash === undefined
          ? hashNormalizedSnippet(snippet, lang)
          : string(input.snippetHash),
      ...(input.sym !== undefined && { sym: string(input.sym) }),
      ...(input.nodeId !== undefined && { nodeId: string(input.nodeId) }),
    };
    const symbols = [];
    if (anchor.sym && content) {
      const declaration =
        /^\s*(?:export\s+)?(?:async\s+)?(?:function|const|let|fn|def)\s+([\w$]+)\b/;
      for (const [i, line] of content.split(/\r?\n/).entries())
        if (declaration.exec(line)?.[1] === anchor.sym && lines[0] === lines[1])
          symbols.push({
            name: anchor.sym,
            qualifiedName: anchor.sym,
            kind: "declaration",
            startLine: i + 1,
            endLine: i + 1,
          });
    }
    return {
      anchor,
      commit,
      resolution: resolveCodeAnchor(anchor, {
        content,
        resolvedPath,
        revisionReachable: reachable,
        symbols,
      }),
    };
  }
}
