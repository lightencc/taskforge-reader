import { isPathWithinWorkspace, isValidRevisionRef } from "@taskforge/reader-relocation";
import * as Effect from "effect/Effect";

import * as ProcessRunner from "../processRunner.ts";

const GIT_TIMEOUT = "10 seconds";
const GIT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const COMMIT_SHA_PATTERN = /^[a-fA-F0-9]{40}$/;

const GIT_HARDENED_ARGS = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
] as const;

const GIT_REPO_ENV_UNSET: NodeJS.ProcessEnv = {
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
};

interface GitCommandResult {
  readonly ok: boolean;
  readonly stdout: string;
}

export const runGit = Effect.fn("readerGit.runGit")(function* (
  processRunner: ProcessRunner.ProcessRunner["Service"],
  cwd: string,
  args: ReadonlyArray<string>,
): Effect.fn.Return<GitCommandResult> {
  return yield* processRunner
    .run({
      command: "git",
      args: [...GIT_HARDENED_ARGS, ...args],
      cwd,
      env: GIT_REPO_ENV_UNSET,
      timeout: GIT_TIMEOUT,
      maxOutputBytes: GIT_MAX_OUTPUT_BYTES,
    })
    .pipe(
      Effect.map((output) => ({
        ok: !output.timedOut && output.code === 0,
        stdout: output.stdout,
      })),
      Effect.orElseSucceed(() => ({ ok: false, stdout: "" })),
    );
});

export const resolveHeadCommit = Effect.fn("readerGit.resolveHeadCommit")(function* (
  processRunner: ProcessRunner.ProcessRunner["Service"],
  cwd: string,
): Effect.fn.Return<string | null> {
  const result = yield* runGit(processRunner, cwd, ["rev-parse", "--verify", "HEAD"]);
  const sha = result.stdout.trim();
  return result.ok && COMMIT_SHA_PATTERN.test(sha) ? sha : null;
});

export const resolveRevisionCommit = Effect.fn("readerGit.resolveRevisionCommit")(function* (
  processRunner: ProcessRunner.ProcessRunner["Service"],
  cwd: string,
  ref: string,
): Effect.fn.Return<string | null> {
  if (!isValidRevisionRef(ref)) return null;
  const result = yield* runGit(processRunner, cwd, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  const sha = result.stdout.trim();
  return result.ok && COMMIT_SHA_PATTERN.test(sha) ? sha : null;
});

export const isFileDirtyInGit = Effect.fn("readerGit.isFileDirtyInGit")(function* (
  processRunner: ProcessRunner.ProcessRunner["Service"],
  cwd: string,
  relPath: string,
): Effect.fn.Return<boolean> {
  if (!isPathWithinWorkspace(cwd, relPath)) return false;
  const result = yield* runGit(processRunner, cwd, ["status", "--porcelain", "--", relPath]);
  return result.ok && result.stdout.trim().length > 0;
});

export interface GitRevisionFileRead {
  readonly reachable: boolean;
  readonly content: string | null;
}

export const readFileAtRevision = Effect.fn("readerGit.readFileAtRevision")(function* (
  processRunner: ProcessRunner.ProcessRunner["Service"],
  cwd: string,
  rev: string,
  relPath: string,
): Effect.fn.Return<GitRevisionFileRead> {
  if (!isValidRevisionRef(rev) || !isPathWithinWorkspace(cwd, relPath)) {
    return { reachable: false, content: null };
  }
  const normalizedRelPath = relPath.replaceAll("\\", "/").replace(/^\.\//, "");
  if (normalizedRelPath.startsWith("/")) return { reachable: false, content: null };

  const showResult = yield* runGit(processRunner, cwd, ["show", `${rev}:${normalizedRelPath}`]);
  if (showResult.ok) {
    return { reachable: true, content: showResult.stdout };
  }
  const commitCheck = yield* runGit(processRunner, cwd, ["cat-file", "-e", `${rev}^{commit}`]);
  return { reachable: commitCheck.ok, content: null };
});

function parseRenamedTargets(
  stdout: string,
  oldRelPath: string,
  cwd: string,
): ReadonlyArray<string> {
  const normalizedOld = oldRelPath.replaceAll("\\", "/").replace(/^\.\//, "");
  const found: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith("R")) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const from = parts[1]!;
    const to = parts[2]!;
    if (from === normalizedOld && isPathWithinWorkspace(cwd, to)) {
      found.push(to);
    }
  }
  return found;
}

export const findRenamedPaths = Effect.fn("readerGit.findRenamedPaths")(function* (
  processRunner: ProcessRunner.ProcessRunner["Service"],
  cwd: string,
  rev: string,
  oldRelPath: string,
): Effect.fn.Return<ReadonlyArray<string>> {
  if (!isValidRevisionRef(rev) || !isPathWithinWorkspace(cwd, oldRelPath)) return [];
  const [workingDiff, headDiff] = yield* Effect.all(
    [
      runGit(processRunner, cwd, ["diff", "--name-status", "-M", rev, "--"]),
      runGit(processRunner, cwd, ["diff", "--name-status", "-M", rev, "HEAD", "--"]),
    ],
    { concurrency: 2 },
  );
  const candidates = new Set<string>();
  if (workingDiff.ok) {
    for (const target of parseRenamedTargets(workingDiff.stdout, oldRelPath, cwd)) {
      candidates.add(target);
    }
  }
  if (headDiff.ok) {
    for (const target of parseRenamedTargets(headDiff.stdout, oldRelPath, cwd)) {
      candidates.add(target);
    }
  }
  return [...candidates];
});
