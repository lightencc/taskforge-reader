// oxlint-disable effecttsgo/node-builtin-import -- standalone Node CLI without an Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { validateRepoRelativePath, validateRevision } from "@taskforge-reader/core";

export function git(root: string, args: string[]) {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (
      /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/i.test(
        key,
      )
    )
      delete env[key];
  return NodeChildProcess.execFileSync(
    "git",
    ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", ...args],
    {
      cwd: root,
      env,
      encoding: "utf8",
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 128 * 1024 * 1024,
    },
  );
}
export function revision(value: string) {
  if (!validateRevision(value)) throw new Error("Invalid revision: " + value);
  return value;
}
export function sourcePath(root: string, path: string) {
  const result = validateRepoRelativePath(path);
  if (!result.ok) throw new Error(result.reason);
  let file = root;
  for (const part of result.path.split("/")) {
    file = NodePath.join(file, part);
    if (NodeFS.lstatSync(file).isSymbolicLink())
      throw new Error("Symbolic link in source path: " + path);
  }
  if (!NodeFS.lstatSync(file).isFile()) throw new Error("Expected regular file: " + path);
  return file;
}
export function readSource(root: string, path: string) {
  const file = sourcePath(root, path);
  if (NodeFS.statSync(file).size > 2 * 1024 * 1024)
    throw new Error("Source exceeds the 2 MiB analysis limit: " + path);
  return NodeFS.readFileSync(file, "utf8");
}
