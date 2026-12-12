// oxlint-disable effecttsgo/node-builtin-import -- standalone Node CLI without an Effect runtime
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import {
  computeArchitectureDrift,
  mapFileToModule,
  matchGlob,
  type ActualDependencyEdge,
  type ArchitectureModel,
} from "@taskforge-reader/core";
import { readSource } from "./git.ts";
import type { ScannedFile } from "./scanner.ts";

const path = NodePath.posix;
interface Workspace {
  manifest: string;
  patterns: string[];
  exclude: string[];
}
interface Package {
  name: string;
  manifest: string;
  dependencies: string[];
  confidence: "authoritative";
}
function manifest(file: string, content: string, workspaces: Workspace[]): Package | null {
  const dependencies = new Set<string>();
  let name: string | undefined;
  if (path.basename(file) === "package.json") {
    const json = JSON.parse(content);
    const members = Array.isArray(json.workspaces) ? json.workspaces : json.workspaces?.packages;
    if (Array.isArray(members) && members.every((p) => typeof p === "string"))
      workspaces.push({ manifest: file, patterns: members, exclude: [] });
    name = json.name ?? (path.dirname(file) === "." ? "root" : path.basename(path.dirname(file)));
    if (typeof name !== "string") throw new Error("Invalid package name");
    for (const group of [
      json.dependencies,
      json.devDependencies,
      json.peerDependencies,
      json.optionalDependencies,
    ])
      for (const dep of Object.keys(group ?? {})) dependencies.add(dep);
  } else {
    const workspace = content.match(
      /^\s*\[workspace\]\s*$(?:\n([\s\S]*?))?(?=^\s*\[\w|(?![\s\S]))/m,
    );
    if (workspace) {
      const patterns = (key: string) => {
        const value =
          workspace[1]?.match(new RegExp("^\\s*" + key + "\\s*=\\s*\\[([^\\]]*)\\]", "m"))?.[1] ??
          "";
        return [...value.replace(/#[^\n]*/g, "").matchAll(/["']([^"']+)["']/g)].map((m) => m[1]!);
      };
      workspaces.push({
        manifest: file,
        patterns: patterns("members"),
        exclude: patterns("exclude"),
      });
    }
    let section = "";
    for (const line of content.split(/\r?\n/)) {
      const table = line.match(/^\s*\[([^\]]+)\]/);
      if (table) {
        section = table[1]!;
        continue;
      }
      const entry = line.match(/^\s*["']?([\w.-]+)["']?\s*=\s*(.*)/);
      if (!entry) continue;
      const [, key, value] = entry;
      if (section === "package" && key === "name") name = value!.match(/^["']([^"']+)/)?.[1];
      if (
        !section.startsWith("workspace.") &&
        /(?:^|\.)(?:dev-|build-)?dependencies$/.test(section)
      )
        dependencies.add(value!.match(/\bpackage\s*=\s*["']([^"']+)/)?.[1] ?? key!);
      const subtable = section.match(/^(?:dev-|build-)?dependencies\.([\w-]+)$/);
      if (subtable)
        dependencies.add(key === "package" ? value!.replace(/["']/g, "").trim() : subtable[1]!);
    }
  }
  return name
    ? { name, manifest: file, dependencies: [...dependencies].sort(), confidence: "authoritative" }
    : null;
}
export function inferArchitectureModel(
  files: readonly ScannedFile[],
  packages: readonly Package[],
): ArchitectureModel {
  const dirs = new Map<string, string>();
  for (const pkg of packages) dirs.set(path.dirname(pkg.manifest), pkg.name);
  for (const { path: file } of files) {
    if ([...dirs.keys()].some((dir) => dir === "." || file.startsWith(dir + "/"))) continue;
    const top = file.includes("/") ? file.split("/")[0]! : ".";
    if (top !== ".") dirs.set(top, top);
  }
  if (files.some((f) => !f.path.includes("/")) && !dirs.has(".")) dirs.set(".", "root");
  const counts = new Map<string, number>();
  for (const id of dirs.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
  const used = new Set<string>();
  const sorted = [...dirs].sort(
    ([a], [b]) =>
      Number(a === ".") - Number(b === ".") || b.length - a.length || a.localeCompare(b),
  );
  return {
    modules: sorted.map(([dir, baseId]) => {
      let id = counts.get(baseId)! > 1 && dir !== "." ? dir.replaceAll("/", "-") : baseId;
      while (used.has(id)) id += "-" + dir.replaceAll("/", "-");
      used.add(id);
      return {
        id,
        title: id,
        summary: "",
        paths: [dir === "." ? "**" : dir + "/**"],
      };
    }),
    rules: [],
  };
}
export function importSpecifiers(content: string, language: string) {
  const source = content.replace(
    language === "ps1"
      ? /"(?:`.|[^"])*"|'(?:''|[^'])*'|<#[\s\S]*?#>|#[^\n]*/g
      : /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\\n])*'|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (token) =>
      token.startsWith('"') || token.startsWith("'") ? token : token.replace(/[^\n]/g, " "),
  );
  const patterns =
    language === "rs"
      ? [/\bmod\s+(\w+)\s*;/g, /\buse\s+([\w:]+)/g]
      : language === "ps1"
        ? [/^\s*\.\s+["']?([^"'\s;]+)/gim, /\bImport-Module\s+(?:-Name\s+)?["']?([^"'\s;]+)/gi]
        : [
            /\b(?:import|export)\s+(?:[^;'"()]*?\s+from\s*)?["']([^"']+)["']/g,
            /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g,
          ];
  return [...new Set(patterns.flatMap((re) => [...source.matchAll(re)].map((m) => m[1]!)))];
}
const supported = new Set(["ts", "tsx", "js", "jsx", "rs", "ps1"]);
export function supportsDependencies(language: string) {
  return supported.has(language);
}
export function analyzeDependencies(
  root:
    | string
    | {
        readonly readSource: (path: string) => string;
        readonly onEdge?: (from: string, to: string, path: string) => void;
        readonly onFileEdge?: (from: string, to: string, specifier: string) => void;
      },
  files: readonly ScannedFile[],
  imports: Readonly<Record<string, string[]>>,
  architecture?: ArchitectureModel,
  cargoMetadata = false,
) {
  const read =
    typeof root === "string" ? (file: string) => readSource(root, file) : root.readSource;
  const packages: Package[] = [],
    warnings: string[] = [],
    uncovered: string[] = [];
  const workspaceDefinitions: Workspace[] = [];
  const aliases: { directory: string; pattern: string; targets: string[] }[] = [];
  for (const file of files) {
    try {
      if (/(?:^|\/)(?:package\.json|Cargo\.toml)$/.test(file.path)) {
        const pkg = manifest(file.path, read(file.path), workspaceDefinitions);
        if (pkg) packages.push(pkg);
      }
      if (path.basename(file.path) === "tsconfig.json") {
        const content = read(file.path)
          .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) =>
            m.startsWith("/") ? "" : m,
          )
          .replace(/,(\s*[}\]])/g, "$1");
        const options = JSON.parse(content).compilerOptions;
        for (const [pattern, targets] of Object.entries(options?.paths ?? {}))
          if (Array.isArray(targets))
            aliases.push({
              directory: path.dirname(file.path),
              pattern,
              targets: targets.map((t) =>
                path.join(path.dirname(file.path), options.baseUrl ?? ".", t),
              ),
            });
      }
    } catch (error) {
      warnings.push(file.path + ": " + String(error));
      uncovered.push(file.path);
    }
  }
  if (cargoMetadata && typeof root === "string") {
    const indexed = new Set<string>();
    const manifests = files
      .map((f) => f.path)
      .filter((p) => path.basename(p) === "Cargo.toml")
      .sort((a, b) => a.length - b.length);
    for (const file of manifests) {
      if (indexed.has(file)) continue;
      try {
        const text = NodeChildProcess.execFileSync(
          "cargo",
          [
            "metadata",
            "--no-deps",
            "--format-version",
            "1",
            "--offline",
            "--locked",
            "--manifest-path",
            file,
          ],
          {
            cwd: root,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"],
            timeout: 15000,
            shell: false,
          },
        );
        const metadata: {
          packages: { manifest_path: string; name: string; dependencies: { name: string }[] }[];
        } = JSON.parse(text);
        for (const item of metadata.packages) {
          const manifestPath = NodePath.relative(root, item.manifest_path)
            .split(NodePath.sep)
            .join("/");
          const pkg = packages.find((p) => p.manifest === manifestPath);
          if (pkg) {
            pkg.dependencies = [...new Set(item.dependencies.map((d) => d.name))].sort();
            indexed.add(pkg.manifest);
          }
        }
      } catch {
        warnings.push(file + ": cargo metadata unavailable; using manifest declarations");
      }
    }
  }
  aliases.sort(
    (a, b) => b.directory.length - a.directory.length || b.pattern.length - a.pattern.length,
  );
  const model = architecture?.modules.length
    ? architecture
    : inferArchitectureModel(files, packages);
  const names = new Set(files.map((f) => f.path)),
    edges = new Map<string, ActualDependencyEdge>();
  const fileEdges: ActualDependencyEdge[] = [],
    directoryFallback: ActualDependencyEdge[] = [];
  const modules = new Map<string, string | null>();
  const directoryGlobs = model.modules.every((m) =>
    m.paths.every((p) => p === "**" || /^[^*?]+\/\*\*$/.test(p)),
  );
  function moduleFor(file: string) {
    const key = directoryGlobs ? path.dirname(file) : file;
    if (!modules.has(key)) modules.set(key, mapFileToModule(file, model.modules));
    return modules.get(key);
  }
  function connect(source: string, target: string, confidence: ActualDependencyEdge["confidence"]) {
    const from = moduleFor(source),
      to = moduleFor(target);
    if (from && to && from !== to) {
      if (typeof root !== "string") root.onEdge?.(from, to, source);
      const key = from + "\0" + to;
      if (!edges.has(key) || confidence === "authoritative")
        edges.set(key, { from, to, confidence });
    }
  }
  for (const pkg of packages) {
    const manifestKind = path.basename(pkg.manifest);
    for (const name of pkg.dependencies) {
      const target =
        packages.find((p) => p.name === name && path.basename(p.manifest) === manifestKind) ??
        packages.find((p) => p.name === name);
      if (target) connect(pkg.manifest, target.manifest, "authoritative");
    }
  }
  const roots = packages.toSorted((a, b) => b.manifest.length - a.manifest.length);
  const extensions = [
    "",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mts",
    ".cts",
    ".mjs",
    ".cjs",
    ".rs",
    ".ps1",
    ".psm1",
    "/index.ts",
    "/index.tsx",
    "/index.js",
    "/mod.rs",
  ];
  for (const file of files) {
    if (!supported.has(file.language)) {
      uncovered.push(file.path);
      directoryFallback.push({
        from: file.path,
        to: moduleFor(file.path) ?? path.dirname(file.path),
        confidence: "directory-fallback",
      });
      continue;
    }
    const dir = path.dirname(file.path);
    for (const spec of imports[file.path] ?? []) {
      let candidates: string[] = [];
      if (file.language === "ps1") {
        candidates = [
          path.join(dir, spec.replaceAll("\\", "/").replace(/^\$PSScriptRoot\//i, "")),
          spec,
        ];
      } else if (file.language === "rs") {
        const [first, ...parts] = spec.split("::").filter(Boolean);
        const crate =
          first === "crate"
            ? roots.find(
                (p) =>
                  p.manifest.endsWith("Cargo.toml") &&
                  (path.dirname(p.manifest) === "." ||
                    file.path.startsWith(path.dirname(p.manifest) + "/")),
              )
            : packages.find((p) => p.name.replaceAll("-", "_") === first);
        if (crate) {
          const base = path.join(path.dirname(crate.manifest), "src");
          for (let n = parts.length; n > 0; n--)
            candidates.push(path.join(base, ...parts.slice(0, n)));
          candidates.push(path.join(base, "lib.rs"), crate.manifest);
        } else
          candidates = [
            path.join(dir, spec),
            path.join(dir, path.basename(file.path, ".rs"), spec),
          ];
      } else if (spec.startsWith(".")) {
        const relative = path.join(dir, spec);
        candidates = [relative, relative.replace(/\.[cm]?js$/, "")];
      } else {
        for (const alias of aliases) {
          if (alias.directory !== "." && !file.path.startsWith(alias.directory + "/")) continue;
          const [prefix, suffix] = alias.pattern.split("*");
          if (
            suffix === undefined
              ? alias.pattern !== spec
              : !spec.startsWith(prefix!) || !spec.endsWith(suffix)
          )
            continue;
          const star = spec.slice(prefix!.length, spec.length - (suffix?.length ?? 0));
          candidates.push(...alias.targets.map((t) => t.replace("*", star)));
        }
        const pkg = packages.find((p) => spec === p.name || spec.startsWith(p.name + "/"));
        if (pkg) candidates.push(pkg.manifest);
      }
      const target = candidates
        .flatMap((c) => extensions.map((ext) => c + ext))
        .find((c) => names.has(c));
      if (target && file.path !== target) {
        if (typeof root !== "string") root.onFileEdge?.(file.path, target, spec);
        fileEdges.push({ from: file.path, to: target, confidence: "heuristic" });
        connect(file.path, target, "heuristic");
      }
    }
  }
  if (directoryFallback.length)
    warnings.push("Directory-level coverage only for " + directoryFallback.length + " files");
  return {
    packages,
    workspaces: workspaceDefinitions.map((w) => ({
      manifest: w.manifest,
      members: packages
        .filter((p) => {
          if (path.basename(p.manifest) !== path.basename(w.manifest)) return false;
          const dir = path.relative(path.dirname(w.manifest), path.dirname(p.manifest));
          return (
            w.patterns.some((pattern) => matchGlob(pattern, dir)) &&
            !w.exclude.some((pattern) => matchGlob(pattern, dir))
          );
        })
        .map((p) => p.manifest),
      confidence: "authoritative" as const,
    })),
    architecture: model,
    fileEdges,
    directoryFallback,
    moduleEdges: [...edges.values()],
    uncovered,
    warnings,
    drift: computeArchitectureDrift(model, [...edges.values()]),
  };
}
