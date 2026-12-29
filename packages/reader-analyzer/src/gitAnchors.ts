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
export type GitAnchorResolution = ReturnType<typeof resolveCodeAnchor> & {
  revisionReachable: boolean;
};

type CachedCommitInfo = {
  revisionReachable: boolean;
  renames: Map<string, string>;
};

type CachedFileInfo = {
  content: string | null;
  language: ReturnType<typeof detectLanguage>;
  symbols: ReturnType<typeof extractSymbols> | undefined;
};

export function createGitAnchorResolver(root: string): (anchor: CodeAnchor) => GitAnchorResolution {
  const commits = new Map<string, CachedCommitInfo>();
  const files = new Map<string, CachedFileInfo>();

  const inspectCommit = (commit: string): CachedCommitInfo => {
    const cached = commits.get(commit);
    if (cached) return cached;
    let revisionReachable = false;
    const renames = new Map<string, string>();
    if (validateRevision(commit)) {
      try {
        git(root, ["cat-file", "-e", commit + "^{commit}"]);
        revisionReachable = true;
      } catch {
        /* Missing history uses the stored snippet. */
      }
    }
    if (revisionReachable) {
      const changes = git(root, [
        "diff",
        "--no-ext-diff",
        "--name-status",
        "-z",
        "-M",
        commit,
        "--",
      ]).split("\0");
      for (let i = 0; i < changes.length;) {
        const status = changes[i++] ?? "",
          from = changes[i++];
        if (status.startsWith("R") || status.startsWith("C")) {
          const to = changes[i++];
          if (status.startsWith("R") && from && to) renames.set(from, to);
        }
      }
    }
    const info = { revisionReachable, renames };
    commits.set(commit, info);
    return info;
  };

  const inspectFile = (path: string, readable: boolean): CachedFileInfo => {
    const cacheKey = `${readable ? "1" : "0"}:${path}`;
    const cached = files.get(cacheKey);
    if (cached) return cached;
    let content: string | null = null;
    if (readable) {
      try {
        content = readSource(root, path);
      } catch {
        /* Deleted and inaccessible paths resolve as lost. */
      }
    }
    const language = detectLanguage(path);
    const info: CachedFileInfo = { content, language, symbols: undefined };
    files.set(cacheKey, info);
    return info;
  };

  return (anchor: CodeAnchor): GitAnchorResolution => {
    const { revisionReachable, renames } = inspectCommit(anchor.rev.commit);
    const path = revisionReachable ? (renames.get(anchor.path) ?? anchor.path) : anchor.path;
    const file = inspectFile(path, revisionReachable);
    return {
      ...resolveCodeAnchor(anchor, {
        content: file.content,
        resolvedPath: path,
        language: file.language,
        // Defer symbol extraction until an anchor misses its exact range and needs relocation.
        get symbols() {
          if (file.symbols === undefined) {
            file.symbols = file.content ? extractSymbols(file.content, file.language) : [];
          }
          return file.symbols;
        },
        revisionReachable,
      }),
      revisionReachable,
    };
  };
}

export function resolveGitAnchor(root: string, anchor: CodeAnchor): GitAnchorResolution {
  return createGitAnchorResolver(root)(anchor);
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
