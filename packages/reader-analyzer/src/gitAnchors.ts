import * as NodeCrypto from "node:crypto";
import { validateRevision, type CodeAnchor } from "@taskforge-reader/core";
import { resolveCodeAnchor } from "@taskforge-reader/core/relocation";
import { git, revision, readSource } from "./git.ts";
import { detectLanguage } from "./scanner.ts";
import { extractSymbols } from "./symbols.ts";
export function currentRevision(root: string, path?: string) {
  const commit = revision(git(root, ["rev-parse", "HEAD"]).trim());
  const dirty = path && git(root, ["status", "--porcelain=v1", "-z", "--", path]);
  return {
    commit,
    dirtyHash: dirty
      ? NodeCrypto.createHash("sha256").update(readSource(root, path!)).digest("hex")
      : null,
  };
}
export function resolveGitAnchor(root: string, anchor: CodeAnchor) {
  let revisionReachable = false;
  if (validateRevision(anchor.rev.commit)) {
    try {
      git(root, ["cat-file", "-e", anchor.rev.commit + "^{commit}"]);
      revisionReachable = true;
    } catch {
      /* Missing history uses the stored snippet. */
    }
  }
  let path = anchor.path,
    content: string | null = null;
  if (revisionReachable) {
    const changes = git(root, [
      "diff",
      "--no-ext-diff",
      "--name-status",
      "-z",
      "-M",
      anchor.rev.commit,
      "--",
    ]).split("\0");
    for (let i = 0; i < changes.length;) {
      const status = changes[i++] ?? "",
        from = changes[i++];
      if (status.startsWith("R") || status.startsWith("C")) {
        const to = changes[i++];
        if (status.startsWith("R") && from === anchor.path && to) path = to;
      }
    }
    try {
      content = readSource(root, path);
    } catch {
      /* Deleted and inaccessible paths resolve as lost. */
    }
  }
  const language = detectLanguage(path);
  return {
    ...resolveCodeAnchor(anchor, {
      content,
      resolvedPath: path,
      language,
      symbols: content ? extractSymbols(content, language) : [],
      revisionReachable,
    }),
    revisionReachable,
  };
}
export function keepConfirmedCommitRef(
  root: string,
  commit: string,
  options: { readOnlyRepo?: boolean } = {},
) {
  if (options.readOnlyRepo) return;
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Expected a full commit hash");
  git(root, ["update-ref", "refs/reader/keep/" + commit, revision(commit)]);
}
