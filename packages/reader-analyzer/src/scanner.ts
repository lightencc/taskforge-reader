// oxlint-disable effecttsgo/node-builtin-import -- standalone Node CLI without an Effect runtime
import * as NodePath from "node:path";
import { matchGlob } from "@taskforge-reader/core";
import { git, sourcePath } from "./git.ts";
const extensions: Record<string, string> = {
  ts: "ts",
  mts: "ts",
  cts: "ts",
  tsx: "tsx",
  js: "js",
  mjs: "js",
  cjs: "js",
  jsx: "jsx",
  rs: "rs",
  ps1: "ps1",
  psm1: "ps1",
  py: "py",
  md: "md",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sh: "sh",
  bash: "sh",
};
export function detectLanguage(path: string) {
  return extensions[NodePath.extname(path).slice(1).toLowerCase()] ?? "other";
}
export interface ScannedFile {
  path: string;
  language: string;
}
function ignored(path: string, pattern: string) {
  const glob = pattern.replace(/^\/|\/$/g, "");
  const parts = path.split("/");
  return parts.some((_, i) => {
    const prefix = parts.slice(0, i + 1).join("/");
    return matchGlob(
      glob,
      glob.includes("/") || pattern.startsWith("/") ? prefix : NodePath.posix.basename(prefix),
    );
  });
}
export function ignoredByReader(path: string, patterns: readonly string[]) {
  let skip = false;
  for (const pattern of patterns)
    if (ignored(path, pattern.replace(/^!/, ""))) skip = !pattern.startsWith("!");
  return skip;
}
export function scanRepository(
  root: string,
  patterns: readonly string[] = [],
  warnings: string[] = [],
): ScannedFile[] {
  const files = [
    ...new Set(
      git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
        .split("\0")
        .filter(Boolean),
    ),
  ].sort();
  const ignoredTracked = new Set(
    git(root, ["ls-files", "--ignored", "--cached", "--exclude-standard", "-z"]).split("\0"),
  );
  return files.flatMap((path) => {
    if (
      ignoredTracked.has(path) ||
      /(^|\/)(?:\.git|node_modules|target|dist)(\/|$)|^\.reader\/\.cache\//.test(path)
    )
      return [];
    if (ignoredByReader(path, patterns)) return [];
    try {
      sourcePath(root, path);
      return [{ path, language: detectLanguage(path) }];
    } catch (error) {
      warnings.push(path + ": " + String(error));
      return [];
    }
  });
}
