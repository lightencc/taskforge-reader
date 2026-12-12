// oxlint-disable effecttsgo/node-builtin-import -- the standalone analyzer reads raw Git objects without an Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { importSpecifiers, supportsDependencies } from "./dependencies.ts";
import { sourceComplexity } from "./hotspots.ts";
import { detectLanguage } from "./scanner.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const maxFileBytes = 2 * 1024 * 1024;
const diffFlags = ["--no-ext-diff", "--no-textconv", "--numstat", "-z"];

async function git(root: string, args: string[], input?: string) {
  const result = execFile(
    "git",
    [
      "--no-lazy-fetch",
      "--no-replace-objects",
      "--no-optional-locks",
      "--literal-pathspecs",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "log.showSignature=false",
      ...args,
    ],
    {
      cwd: root,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
        GIT_CEILING_DIRECTORIES: NodePath.dirname(root),
        GIT_ALLOW_PROTOCOL: "",
        GIT_TERMINAL_PROMPT: "0",
      },
      shell: false,
      encoding: "buffer",
      timeout: 10_000,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  // Git can close its input early on an object error. Its exit status reports that failure.
  result.child.stdin?.on("error", () => {}).end(input);
  return (await result).stdout;
}

export async function checkCommits(root: string, base: string, head: string) {
  for (const sha of [base, head])
    if (typeof sha !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha))
      throw new TypeError("Expected a full commit SHA");
  const result = await git(
    root,
    ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    base + "\n" + head + "\n",
  );
  if (result.toString() !== base.toLowerCase() + " commit\n" + head.toLowerCase() + " commit\n")
    throw new Error("Expected locally available commit objects");
}

interface BlobEntry {
  readonly path: string;
  readonly language: string;
  readonly oid: string;
  readonly size: number;
}

async function readBlobs(
  root: string,
  files: readonly BlobEntry[],
  visit: (file: BlobEntry, content: Buffer) => void,
) {
  for (let start = 0; start < files.length;) {
    let end = start,
      bytes = 0;
    while (end < files.length && bytes < 4 * 1024 * 1024) bytes += files[end++]!.size + 80;
    const batch = files.slice(start, end);
    const data = await git(
      root,
      ["cat-file", "--batch", "--buffer"],
      batch.map((file) => file.oid).join("\n") + "\n",
    );
    let offset = 0;
    for (const [i, file] of batch.entries()) {
      if (i && i % 128 === 0) await NodeTimersPromises.scheduler.yield();
      const line = data.indexOf(10, offset);
      if (data.toString("ascii", offset, line) !== file.oid + " blob " + file.size)
        throw new Error("Missing or invalid Git blob: " + file.path);
      offset = line + 1;
      visit(file, data.subarray(offset, offset + file.size));
      offset += file.size + 1;
    }
    start = end;
  }
}

export interface CommitFacts {
  readonly files: ReadonlyMap<string, BlobEntry>;
  readonly imports: Readonly<Record<string, string[]>>;
  readonly documents: ReadonlyMap<string, string>;
  readonly warnings: readonly string[];
}

const commits = new Map<string, CommitFacts>();
const readerFile =
  /^\.reader\/(?:reader|structure\/architecture|intent\/invariants|behavior\/flows\/[^/]+)\.ya?ml$/;
const manifest = /(?:^|\/)(?:package\.json|Cargo\.toml|tsconfig\.json)$/;

export async function readCommit(
  root: string,
  sha: string,
  previous?: CommitFacts,
): Promise<CommitFacts> {
  const key = root + "\0" + sha;
  const cached = commits.get(key);
  if (cached) return cached;
  // Neighboring PRs often have distinct bases sharing nearly all blobs.
  const priorCommit =
    previous ??
    Array.from(commits.entries()).findLast(([entry]) => entry.startsWith(root + "\0"))?.[1];
  const tree = await git(root, ["ls-tree", "--full-tree", "-rlz", sha]);
  const files = new Map<string, BlobEntry>();
  const imports: Record<string, string[]> = Object.create(null);
  const documents = new Map<string, string>();
  const warnings: string[] = [];
  const needed: BlobEntry[] = [];
  for (const entry of tree.toString().split("\0")) {
    const match = /^100\d{3} blob ([a-f0-9]+) +(\d+|BAD)\t([\s\S]+)$/.exec(entry);
    if (!match) continue;
    const path = match[3]!;
    const reader = readerFile.test(path);
    if (!reader && /(^|\/)(?:\.git|node_modules|target|dist)\/|^\.reader\//.test(path)) continue;
    const file = { path, oid: match[1]!, size: Number(match[2]), language: detectLanguage(path) };
    files.set(path, file);
    if (!reader && !manifest.test(path) && !supportsDependencies(file.language)) continue;
    if (!Number.isFinite(file.size) || file.size > maxFileBytes) {
      warnings.push(path + ": missing or oversized Git blob");
      continue;
    }
    if (priorCommit?.files.get(path)?.oid === file.oid) {
      const prior = priorCommit.imports[path];
      if (prior) {
        imports[path] = prior;
        continue;
      }
      const text = priorCommit.documents.get(path);
      if (text !== undefined) {
        documents.set(path, text);
        continue;
      }
    }
    needed.push(file);
  }
  await readBlobs(root, needed, (file, content) => {
    if (content.includes(0)) {
      warnings.push(file.path + ": binary content skipped");
    } else if (supportsDependencies(file.language)) {
      imports[file.path] = importSpecifiers(content.toString(), file.language);
    } else {
      documents.set(file.path, content.toString());
    }
  });
  const facts = { files, imports, documents, warnings };
  // Missing objects may become available locally after a later fetch.
  if (!warnings.length || ![...files.values()].some((file) => Number.isNaN(file.size)))
    commits.set(key, facts);
  if (commits.size > 4) commits.delete(commits.keys().next().value!);
  return facts;
}

function numstat(data: Buffer) {
  const changes: {
    path: string;
    oldPath?: string;
    additions: number;
    deletions: number;
    hotspot: number;
  }[] = [];
  const records = data.toString().split("\0");
  for (let i = 0; i < records.length - 1; i++) {
    const [, added, deleted, path] = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[i]!)!;
    changes.push({
      ...(path ? { path } : { oldPath: records[++i]!, path: records[++i]! }),
      additions: Number(added) || 0,
      deletions: Number(deleted) || 0,
      hotspot: 0,
    });
  }
  return changes;
}

export async function readChanges(
  root: string,
  base: string,
  head: string,
  before: CommitFacts,
  warnings: string[],
) {
  // Pin attributes too: otherwise Git consults the current checkout's .gitattributes.
  const attr = "--attr-source=" + base;
  const changes = numstat(await git(root, [attr, "diff", ...diffFlags, "-M", base, head, "--"]));
  const files = changes.flatMap((change) => {
    const file = before.files.get(change.oldPath ?? change.path);
    return file && file.size <= maxFileBytes ? [file] : [];
  });
  try {
    if ((await git(root, ["rev-parse", "--is-shallow-repository"])).toString().trim() === "true") {
      warnings.push("Insufficient Git history: shallow-clone");
      return changes;
    }
    if (!files.length) return changes;
    const history = await git(root, [
      attr,
      "log",
      "--format=",
      "--no-renames",
      ...diffFlags,
      base,
      "--",
      ...files.map((file) => file.path),
    ]);
    const frequency = new Map<string, number>();
    for (const row of history.toString().split("\0")) {
      const path = /^\d+\t\d+\t([\s\S]+)$/.exec(row)?.[1];
      if (path) frequency.set(path, (frequency.get(path) ?? 0) + 1);
    }
    const scores = new Map<string, number>();
    await readBlobs(root, files, (file, content) => {
      if (!content.includes(0))
        scores.set(
          file.path,
          (frequency.get(file.path) ?? 0) * sourceComplexity(content.toString()),
        );
    });
    for (const change of changes) change.hotspot = scores.get(change.oldPath ?? change.path) ?? 0;
  } catch {
    warnings.push("Git history unavailable: hotspots disabled");
  }
  return changes;
}
