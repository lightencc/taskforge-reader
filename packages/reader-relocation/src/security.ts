export function isPathWithinWorkspace(workspaceRoot: string, targetPath: string): boolean {
  const root = workspaceRoot.replaceAll("\\", "/");
  const target = targetPath.replaceAll("\\", "/");
  const windows = /^[a-z]:\//i.test(root) || root.startsWith("//");
  if (!windows && (workspaceRoot.includes("\\") || targetPath.includes("\\"))) return false;
  function valid(path: string) {
    if (!path || path.includes("\0") || /^\/\/[?.]\//.test(path)) return false;
    const segments = path.replace(/^[a-z]:\//i, "/").split("/");
    return segments.every(
      (s) =>
        s !== ".." &&
        (!windows ||
          s === "." ||
          !(/[.: ]$|[:<>|"?*]/.test(s) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))),
    );
  }
  if (!valid(root) || !valid(target) || !/^(?:\/|[a-z]:\/)/i.test(root)) return false;
  if (/^[a-z]:(?!\/)/i.test(target)) return false;
  if (!/^(?:\/|[a-z]:\/)/i.test(target)) return true;
  if (root.startsWith("//") !== target.startsWith("//")) return false;
  function canonical(path: string) {
    const parts = path
      .split("/")
      .filter((s) => s && s !== ".")
      .join("/");
    return windows ? parts.toLowerCase() : parts;
  }
  if (/^[a-z]:/i.test(root) !== /^[a-z]:/i.test(target)) return false;
  const base = canonical(root);
  const candidate = canonical(target);
  return !base || candidate === base || candidate.startsWith(base + "/");
}

export function isValidRevisionRef(rev: string): boolean {
  if (/[^a-zA-Z0-9/._-]/.test(rev) || rev.includes("..")) return false;
  if (/^(?:refs\/reader\/keep\/)?[a-fA-F0-9]{40}$/.test(rev)) return true;
  const prefix = "refs/t3/orchestration-v2/checkpoints/";
  return (
    rev.startsWith(prefix) &&
    rev
      .slice(prefix.length)
      .split("/")
      .every(
        (part) =>
          /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part) &&
          !part.endsWith(".lock") &&
          !part.endsWith("."),
      )
  );
}
