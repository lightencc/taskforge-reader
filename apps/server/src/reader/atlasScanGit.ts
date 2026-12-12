// oxlint-disable effecttsgo/node-builtin-import -- the Promise adapter reads binary Git batches with cancellation.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import type { ReaderAtlas } from "@t3tools/contracts";

const MiB = 1024 * 1024;
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function atlasGit(root: string, signal: AbortSignal) {
  return async (args: string[], input?: string, maxBuffer = 8 * MiB) => {
    signal.throwIfAborted();
    return new Promise<Buffer>((resolve, reject) => {
      const child = NodeChildProcess.execFile(
        "git",
        [
          "--no-pager",
          "--no-lazy-fetch",
          "--no-replace-objects",
          "--no-optional-locks",
          "--literal-pathspecs",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "core.hooksPath=" + NodeOS.devNull,
          "-c",
          "log.showSignature=false",
          "-c",
          "submodule.recurse=false",
          ...args,
        ],
        {
          cwd: root,
          encoding: "buffer",
          shell: false,
          windowsHide: true,
          signal,
          maxBuffer,
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: NodeOS.devNull,
            GIT_ATTR_NOSYSTEM: "1",
            GIT_NO_LAZY_FETCH: "1",
            GIT_ALLOW_PROTOCOL: "",
            GIT_TERMINAL_PROMPT: "0",
            GIT_CEILING_DIRECTORIES: NodePath.dirname(NodePath.resolve(root)),
          },
        },
        (error, stdout) => {
          if (signal.aborted) reject(signal.reason);
          else if (error)
            reject(new Error("Cannot read the local Git snapshot within the Reader limits."));
          else resolve(stdout);
        },
      );
      // Git can close the input pipe early when an object is missing.
      child.stdin?.on("error", () => {}).end(input);
    });
  };
}

type Git = ReturnType<typeof atlasGit>;
export interface AtlasFile {
  path: string;
  oid: string;
}

export async function snapshot(git: Git) {
  const [shallow, head, branch] = (
    await git(["rev-parse", "--is-shallow-repository", "HEAD", "--abbrev-ref", "HEAD"])
  )
    .toString()
    .trim()
    .split("\n");
  if (!head || !oid.test(head) || !branch) throw new Error("Reader needs a local Git commit.");
  const [tree, staged] = await Promise.all([
    git(["ls-tree", "--full-tree", "-rz", head]),
    // Only compare the index to the pinned tree. Even a status refresh can invoke checkout filters.
    git([
      "--attr-source=" + head,
      "diff-index",
      "--cached",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--ignore-submodules=all",
      "--name-only",
      "-z",
      head,
      "--",
    ]),
  ]);
  const entries: AtlasFile[] = [];
  for (const row of tree.toString().split("\0")) {
    const match = /^100(?:644|755) blob ([0-9a-f]+)\t([^\p{Cc}\\\uFFFD]{1,240})$/u.exec(row);
    if (match) entries.push({ path: match[2]!, oid: match[1]! });
  }
  return { head, branch, dirty: staged.length > 0, shallow: shallow === "true", entries };
}

export async function readBlobs(git: Git, files: readonly AtlasFile[], rules = false) {
  const texts = new Map<string, string>();
  if (!files.length) return texts;
  const input = (items: readonly AtlasFile[]) => items.map((file) => file.oid).join("\n") + "\n";
  const sizes = (await git(["cat-file", "--batch-check=%(objectsize)"], input(files)))
    .toString()
    .split("\n");
  let remaining = rules ? 128 * 1024 : 12 * MiB;
  const batch = files.filter((_, index) => {
    const size = Number(sizes[index]);
    if (!Number.isSafeInteger(size) || size > remaining || size > (rules ? 16 : 192) * 1024) {
      if (rules) throw new Error("Reader cannot safely apply the Git ignore rules.");
      return false;
    }
    remaining -= size;
    return true;
  });
  if (!batch.length) return texts;
  const data = await git(["cat-file", "--batch", "--buffer"], input(batch), 13 * MiB);
  let offset = 0;
  for (const file of batch) {
    const end = data.indexOf(10, offset);
    const [hash, type, length] = data.toString("ascii", offset, end).split(" ");
    if (hash !== file.oid || type !== "blob")
      throw new Error("Reader needs locally available Git objects.");
    offset = end + 1;
    const blob = data.subarray(offset, offset + Number(length));
    offset += blob.length + 1;
    if (!blob.includes(0)) texts.set(file.path, blob.toString());
    else if (rules) throw new Error("Reader cannot safely apply binary Git ignore rules.");
  }
  return texts;
}

export const sensitive =
  /-----BEGIN [^\n]{0,48}PRIVATE KEY|\b(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-|AKIA)[\w-]{12,}|\b(?:bearer|basic)\s+[\w.+/=-]{12,}|(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|token|credentials?|authorization|connection[_-]?string|database[_-]?url|private[_-]?key|client[_-]?secret)["']?[ \t]*[:=]\s*(?:["'`]|[\w+/.-]{4,})|(?:postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis|amqp|mssql):\/\/|:\/\/[^\s/]{1,100}:[^\s/]{1,100}@/i;

type Change = ReaderAtlas["history"][number]["changes"][number];
export async function timeline(
  git: Git,
  head: string,
  included: ReadonlySet<string>,
  signal: AbortSignal,
) {
  const options = [
    "--attr-source=" + head,
    "log",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--no-notes",
    "--no-decorate",
    "-z",
  ];
  const fields = (await git([...options, "--format=%H%x00%as%x00%s%x00%P", head, "--"]))
    .toString()
    .split("\0");
  const months = new Map<string, Change[]>();
  let commits = 0;
  for (let index = 0; index + 3 < fields.length; index += 4) {
    if (index % 3072 === 0) {
      await NodeTimersPromises.scheduler.yield();
      signal.throwIfAborted();
    }
    const sha = fields[index]!,
      date = fields[index + 1]!,
      subject = fields[index + 2]!;
    const period = date.slice(0, 7);
    if (!oid.test(sha) || !/^\d{4}-\d\d$/.test(period)) continue;
    commits++;
    const changes = months.get(period) ?? [];
    changes.push({
      sha,
      date,
      hasParent: Boolean(fields[index + 3]),
      subject: sensitive.test(subject) ? "…" : subject.slice(0, 150),
      paths: [],
    });
    months.set(period, changes);
  }
  const samples = new Map<string, string[]>();
  const history = [...months.keys()]
    .sort()
    .reverse()
    .map((period, index) => {
      const all = months.get(period)!;
      const keep = new Set([...all.slice(0, index === 0 ? 8 : 1), all.at(-1)!]);
      const stride = all.length > 30 ? Math.ceil(all.length / 3) : all.length;
      for (let i = 0; i < all.length; i += stride) {
        const chunk = all.slice(i, i + stride);
        keep.add(
          chunk.find((c) =>
            /^(?:feat|release|refactor)|引入|实现|发布|上线|重构|迁移|里程碑/i.test(c.subject),
          ) ?? chunk[Math.floor(chunk.length / 2)]!,
        );
      }
      const changes = all
        .filter((c) => keep.has(c))
        .map((c) => {
          const paths: string[] = [];
          if (samples.size < 80) samples.set(c.sha, paths);
          return { ...c, paths };
        });
      return { period, count: all.length, changes };
    });
  if (samples.size) {
    const paths = await git([
      ...options,
      "--no-walk=unsorted",
      "--diff-merges=first-parent",
      "--format=%x00%H",
      "--name-only",
      ...samples.keys(),
      "--",
    ]);
    for (const record of paths.toString().slice(1).split("\0\0")) {
      const [sha, ...files] = record.split("\0");
      const selected = samples.get(sha!);
      if (!selected) continue;
      for (const raw of files) {
        const path = raw.replace(/^\n/, "");
        if (included.has(path)) selected.push(path);
        if (selected.length === 8) break;
      }
    }
  }
  return { commits, history };
}
