import {
  deriveNodeStatus,
  validateRepoRelativePath,
  validateRevision,
  type ReaderNode,
  type AnchorStatus,
  type NodeStatus,
} from "@taskforge-reader/core";
import { resolveCodeAnchor } from "@taskforge-reader/core/relocation";
import * as Effect from "effect/Effect";
import { extractSymbols } from "../../../packages/reader-relocation/src/symbols.ts";
import { git, gitLines } from "../../check-changed.ts";

interface ReplayOptions {
  repoRoot: string;
  baseCommit: string;
  headCommit?: string;
  commitCount?: number;
  confirmedNodes: readonly Pick<ReaderNode, "id" | "status" | "anchors">[];
}

export const replayCommitMaintenance = Effect.fn("reader.replayCommitMaintenance")(function* ({
  repoRoot,
  baseCommit,
  headCommit,
  commitCount = 30,
  confirmedNodes,
}: ReplayOptions) {
  if (!Number.isSafeInteger(commitCount) || commitCount < 1)
    throw new Error("Invalid commit count");
  const resolve = Effect.fn(function* (rev: string | undefined) {
    if (rev !== undefined && !validateRevision(rev)) throw new Error("Invalid revision");
    const hash = (yield* git(repoRoot, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      (rev ?? "HEAD") + "^{commit}",
    ]))
      .toString()
      .trim();
    if (!/^[a-f0-9]{40}$/.test(hash) || !validateRevision(hash))
      throw new Error("Invalid commit hash");
    return hash;
  });
  let prev = yield* resolve(baseCommit);
  const head = yield* resolve(headCommit);
  const history = yield* gitLines(repoRoot, [
    "rev-list",
    "--first-parent",
    "--parents",
    "--reverse",
    prev + ".." + head,
    "--",
  ]);
  if (history.length < commitCount)
    throw new Error("Insufficient history for requested commit count");
  const nodes = confirmedNodes.map((node) => {
    if (node.status !== "confirmed") throw new Error("Expected confirmed node");
    const anchors = node.anchors
      .filter((anchor) => anchor.type === "code")
      .map((anchor) => {
        const safe = validateRepoRelativePath(anchor.path);
        if (!safe.ok || !validateRevision(anchor.rev.commit))
          throw new Error("Invalid code anchor");
        return { ...anchor, path: safe.path };
      });
    return { id: node.id, status: "confirmed" as NodeStatus, anchors };
  });
  if (new Set(nodes.map((n) => n.id)).size !== nodes.length) throw new Error("Duplicate node ID");
  const perCommit = [];
  let totalTriggers = 0;
  for (const entry of history.slice(0, commitCount)) {
    const [commit, parent] = entry.split(" ");
    if (!commit || !validateRevision(commit) || parent !== prev)
      throw new Error("Expected consecutive first-parent commits");
    const diff = (yield* git(repoRoot, ["diff", "--name-status", "-z", "-M", prev, commit, "--"]))
      .toString()
      .split("\0");
    const renames = new Map<string, string>();
    for (let i = 0; diff[i];) {
      const status = diff[i++]!;
      const from = diff[i++]!;
      if (status.startsWith("R")) renames.set(from, diff[i++]!);
      else if (status.startsWith("C")) i++;
    }
    const files = new Map<
      string,
      { content: string | null; symbols: ReturnType<typeof extractSymbols> }
    >();
    const readFile = Effect.fn(function* (path: string) {
      const cached = files.get(path);
      if (cached) return cached;
      if (!validateRepoRelativePath(path).ok) throw new Error("Invalid renamed path");
      const record = (yield* git(repoRoot, [
        "--literal-pathspecs",
        "ls-tree",
        "-z",
        commit,
        "--",
        path,
      ])).toString();
      const content = /^100[0-7]{3} blob /.test(record)
        ? (yield* git(repoRoot, ["show", commit + ":" + path])).toString()
        : null;
      const result = { content, symbols: content ? extractSymbols(content, path) : [] };
      files.set(path, result);
      return result;
    });
    const needsReview: string[] = [];
    const stale: string[] = [];
    for (const node of nodes) {
      const statuses: AnchorStatus[] = [];
      for (const anchor of node.anchors) {
        const path = renames.get(anchor.path) ?? anchor.path;
        const file = yield* readFile(path);
        const result = resolveCodeAnchor(anchor, { ...file, resolvedPath: path });
        anchor.path = path;
        if (result.resolvedRange) anchor.range = result.resolvedRange;
        statuses.push(result.status);
      }
      const next = deriveNodeStatus(node.status, statuses);
      if (next !== node.status && next === "needs-review") needsReview.push(node.id);
      if (next !== node.status && next === "stale") stale.push(node.id);
      node.status = next;
    }
    totalTriggers += needsReview.length + stale.length;
    perCommit.push({ commit, needsReview, stale });
    prev = commit;
  }
  const triggersPerCommit = totalTriggers / perCommit.length;
  return {
    commitsAnalyzed: perCommit.length,
    totalTriggers,
    triggersPerCommit,
    passedM1_4: triggersPerCommit <= 1,
    perCommit,
  };
});
