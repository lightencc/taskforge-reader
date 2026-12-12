import { git, readSource } from "./git.ts";
export function sourceComplexity(source: string) {
  const lines = source.split(/\r?\n/);
  return lines.length + lines.reduce((max, l) => Math.max(max, l.match(/^[ \t]*/)![0].length), 0);
}
export function analyzeHotspots(
  root: string,
  paths: readonly string[],
  maxFilesPerCommit = 50,
  warnings: string[] = [],
) {
  const hotspots: { path: string; frequency: number; complexity: number; score: number }[] = [];
  const temporalCouplings: { from: string; to: string; commits: number }[] = [];
  if (
    git(root, ["rev-parse", "--is-shallow-repository"]).trim() === "true" ||
    Number(git(root, ["rev-list", "--count", "HEAD"])) < 2
  )
    return { disabled: true, reason: "shallow-clone", hotspots, temporalCouplings };
  const allowed = new Set(paths),
    frequency = new Map<string, number>(),
    pairs = new Map<string, number>();
  const history = git(root, [
    "log",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--format=%x00COMMIT%x00",
    "--numstat",
    "-z",
    "HEAD",
    "--",
  ]);
  for (const commit of history.split("\0COMMIT\0")) {
    const files = new Set<string>();
    let count = 0;
    for (const entry of commit.split("\0")) {
      const path = entry.match(/^\n?\d+\t\d+\t([\s\S]+)$/)?.[1];
      if (/^\n?(?:\d+|-)\t/.test(entry)) count++;
      if (path && allowed.has(path)) files.add(path);
    }
    const changed = [...files].sort();
    for (const [i, path] of changed.entries()) {
      frequency.set(path, (frequency.get(path) ?? 0) + 1);
      if (count <= maxFilesPerCommit)
        for (const other of changed.slice(i + 1)) {
          const key = path + "\0" + other;
          pairs.set(key, (pairs.get(key) ?? 0) + 1);
        }
    }
  }
  for (const [path, n] of frequency) {
    try {
      const complexity = sourceComplexity(readSource(root, path));
      hotspots.push({ path, frequency: n, complexity, score: n * complexity });
    } catch (error) {
      warnings.push(path + ": " + String(error));
    }
  }
  for (const [key, commits] of pairs) {
    const [from, to] = key.split("\0");
    temporalCouplings.push({ from: from!, to: to!, commits });
  }
  hotspots.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  temporalCouplings.sort(
    (a, b) => b.commits - a.commits || a.from.localeCompare(b.from) || a.to.localeCompare(b.to),
  );
  return { disabled: false, reason: null, hotspots, temporalCouplings };
}
