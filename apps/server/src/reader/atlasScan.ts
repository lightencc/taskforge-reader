// oxlint-disable effecttsgo/node-builtin-import -- Git paths are POSIX on all hosts and scanning yields between batches.
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import type { ReaderAtlas } from "@t3tools/contracts";
import { parseIgnoreFile, type IgnoreFile } from "../workspace/IgnorePatterns.ts";
import {
  atlasGit,
  readBlobs,
  sensitive,
  snapshot,
  timeline,
  type AtlasFile,
} from "./atlasScanGit.ts";

type Source = ReaderAtlas["sources"][number];
type Module = ReaderAtlas["modules"][number];
type Candidate = AtlasFile & { kind: Source["kind"]; module: string };
const path = NodePath.posix;
const excluded =
  /(?:^|\/)(?:\.|(?:public|static|assets|scratch|baseline|golden|evidence|[\w-]+-runs|node_modules|bower_components|vendor|third[-_]?party|external|deps|venv|__pycache__|dist|build|target|out|obj|coverage|generated|__generated__|gen|artifacts?|storybook-static|logs?|cache|temp|tmp|backups?|dumps?|data|datasets?|fixtures?|snapshots?|__snapshots__|archive|drafts?|reports?|userdata|private|personal|keys?|certs?)(?:\/|$))|(?:^|[./_-])(?:env|vault|secrets?|credentials?|passwords?|passwd|tokens?|private|api[-_]?keys?|service[-_]?account|firebase-adminsdk|id_(?:rsa|ed25519|ecdsa|dsa)|access[-_]?token|private[-_]?key|generated|gen|min|bundle|designer|pb|g)(?:[./_-]|$)|\.d\.[cm]?ts$|[.-][0-9a-f]{8,}\.[cm]?js$/i;
const readme = /^readme(?:[.-][\w-]+)?\.mdx?$/i;
const design =
  /(?:^|\/)(?:architecture|architectural|glossary|overview|vision|goals?|strategy|purpose|invariants?|design|架构|词表|术语|项目介绍|目标)(?:[./_-]|$)/i;

function classify(file: string): Source["kind"] | undefined {
  if (
    /(?:^|\/)(?:package\.json|tsconfig\.json|Cargo\.toml|go\.mod|pyproject\.toml|requirements\.txt|pom\.xml|[\w.-]+\.csproj)$/i.test(
      file,
    )
  )
    return "config";
  if (/\.mdx?$/i.test(file)) {
    if (/(?:^|\/)(?:adrs?|decisions?|架构决策)(?:[./_-]|$)/i.test(file)) return "decision";
    if (readme.test(path.basename(file)) || design.test(file) || /^docs?\/[^/]+\.md$/i.test(file))
      return "document";
  }
  if (
    !/\.(?:[cm]?[jt]sx?|vue|svelte|astro|rs|py|go|cs|java|kt|swift|c|cpp|cc|h|hpp|php|rb|dart|scala|ex|exs|sh|ps1|sql|proto)$/i.test(
      file,
    )
  )
    return;
  return /(?:^|\/)(?:__tests__|tests?|specs?|e2e)\/|(?:^|\/)test_|[._-](?:spec|tests?)\.|(?:Test|Tests|Spec)\./.test(
    file,
  )
    ? "test"
    : "source";
}

function moduleId(file: string) {
  const dirs = file.split("/").slice(0, -1);
  const container = dirs.findLastIndex((dir) => /^(?:apps|packages|crates|projects)$/.test(dir));
  if (container >= 0 && dirs[container] === "crates") return dirs.slice(0, container + 2).join("/");
  let depth = container < 0 ? 0 : container + 2;
  if (/^(?:src|source|lib)$/.test(dirs[depth] ?? "")) depth++;
  return dirs.slice(0, depth + 1).join("/") || ".";
}

async function candidates(
  git: ReturnType<typeof atlasGit>,
  entries: AtlasFile[],
  signal: AbortSignal,
) {
  const rules = new Map<string, IgnoreFile>();
  const folders = new Map<string, boolean>();
  function ignored(file: string, folder = false): boolean {
    const parent = path.dirname(file);
    if (parent !== ".") {
      if (!folders.has(parent)) folders.set(parent, ignored(parent, true));
      if (folders.get(parent)) return true;
    }
    for (let dir = parent; ; dir = path.dirname(dir)) {
      const decision = rules
        .get(dir)
        ?.decide(dir === "." ? file : file.slice(dir.length + 1), folder);
      if (decision) return decision === "ignored";
      if (dir === ".") return false;
    }
  }
  const ignores = entries.filter(
    ({ path: file }) =>
      path.basename(file) === ".gitignore" && !excluded.test(file.slice(0, -".gitignore".length)),
  );
  if (ignores.length > 256) throw new Error("Too many Git ignore files to scan safely.");
  const levels = Map.groupBy(ignores, (entry) => entry.path.split("/").length);
  for (const depth of [...levels.keys()].sort((a, b) => a - b)) {
    const applicable = levels
      .get(depth)!
      .filter((entry) => depth === 1 || !ignored(path.dirname(entry.path), true));
    for (const [file, contents] of await readBlobs(git, applicable, true)) {
      rules.set(path.dirname(file), parseIgnoreFile(contents));
    }
  }
  const result: Candidate[] = [];
  for (const [index, file] of entries.entries()) {
    if (index % 128 === 0) {
      await NodeTimersPromises.scheduler.yield();
      signal.throwIfAborted();
    }
    if (excluded.test(file.path) || sensitive.test(file.path)) continue;
    const kind = classify(file.path);
    if (kind && !ignored(file.path)) result.push({ ...file, kind, module: moduleId(file.path) });
  }
  return result;
}

function priority(file: Candidate) {
  if (readme.test(file.path) || file.path === "package.json") return 0;
  if (
    file.kind === "decision" ||
    (file.kind === "document" &&
      design.test(file.path) &&
      !/(?:^|\/)(?:plans?|proposals?)\//i.test(file.path))
  )
    return 1;
  if (file.kind === "config") return 2;
  if (file.kind === "document")
    return /(?:^|\/)(?:plans?|proposals?|deploy|scripts|tests?)\//i.test(file.path) ? 9 : 3;
  if (/^(scripts?|tools?|examples?|sim|benchmarks?|deploy|docs?)\/|\/e2e[-/]/i.test(file.path))
    return 9;
  if (/(?:^|\/)(?:index|app|main|server|engine|bootstrap|cli|lib)\./i.test(file.path)) return 4;
  return 5;
}

function sample(files: Candidate[]) {
  const limits = { source: 1200, test: 550, config: 28, decision: 90, document: 60 };
  const byRank = Map.groupBy(files, priority);
  const selected: Candidate[] = [];
  for (const rank of [...byRank.keys()].sort()) {
    for (const [kind, group] of Map.groupBy(byRank.get(rank)!, (file) => file.kind)) {
      const take = Math.min(limits[kind], group.length);
      if (take <= 0) continue;
      // Interleave across top-level modules so no single large directory starves sibling modules.
      const byModule = [...Map.groupBy(group, (file) => file.module).values()];
      const balanced: Candidate[] = [];
      let active = byModule;
      for (let i = 0; active.length && balanced.length < group.length; i++) {
        active = active.filter((bucket) => {
          balanced.push(bucket[i]!);
          return i + 1 < bucket.length;
        });
      }
      for (let index = 0; index < take; index++)
        selected.push(balanced[Math.floor((index * balanced.length) / take)]!);
      limits[kind] -= take;
    }
  }
  return selected;
}

function cleanMarkdownSummary(raw: string) {
  return raw
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateCleanly(text: string, max: number) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const sentenceEnd = Math.max(
    cut.lastIndexOf("。"),
    cut.lastIndexOf(". "),
    cut.lastIndexOf("；"),
    cut.lastIndexOf("; "),
  );
  if (sentenceEnd >= Math.floor(max * 0.55)) return cut.slice(0, sentenceEnd + 1).trim();
  const wordEnd = cut.lastIndexOf(" ");
  if (wordEnd >= Math.floor(max * 0.65)) return cut.slice(0, wordEnd).trimEnd() + "…";
  return cut.trimEnd() + "…";
}

function describeDocument(file: Candidate, lines: string[]) {
  const heading = lines.findIndex((line) => /^#\s+/.test(line));
  const title = lines[heading]?.replace(/^#\s+/, "").trim() || path.basename(file.path);
  const decision =
    file.kind === "decision"
      ? lines.findIndex((line) => /^##+\s*(?:决定|决策|结论|decision)/i.test(line))
      : -1;
  const intro = readme.test(path.basename(file.path));
  let index = -1;
  for (let i = Math.max(heading, decision) + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (intro && /^(?:##|```|~~~)/.test(line)) break;
    if (
      /^(?:[-*+] |\d+[.)] )?[\p{L}*`]/u.test(line) &&
      !/^(?:```|https?:|npm |pnpm |yarn |\w+:\s)/.test(line)
    ) {
      index = i;
      break;
    }
  }
  const start = index >= 0 ? index : Math.max(heading, 0);
  const summary = cleanMarkdownSummary(
    lines
      .slice(start, start + 4)
      .join("\n")
      .split(/\n(?:\s*$|\s*\n|#|[-*+] |\d+[.)] )/)[0]!,
  );
  const status =
    file.kind === "decision"
      ? lines
          .slice(0, 10)
          .find((line) => /^status:\s*/i.test(line))
          ?.slice(7)
          .trim()
      : "";
  return {
    title,
    start,
    summary:
      intro && index < 0
        ? ""
        : (status ? "[" + status.slice(0, 60) + "] " : "") + (summary || title),
    symbols: [],
  };
}

function describeCode(file: Candidate, lines: string[]) {
  const title = path.basename(file.path);
  const exported = new Set<string>(),
    local = new Set<string>();
  let declaration = -1,
    implementation = -1,
    publicApi = -1,
    assertion = -1,
    testName = "";
  for (const [i, line] of lines.entries()) {
    const match =
      /^(?:export |pub |public |private |internal |abstract |default |async |declare |final |static |sealed )*(class|enum|interface|type|struct|trait|const|function|fn|def|func|record)\s+([\p{L}_$][\p{L}\d_$]*)/u.exec(
        line,
      );
    if (match) {
      const important =
        !["type", "interface"].includes(match[1]!) &&
        (match[1] !== "const" || line.startsWith("export ") || line.includes("=>"));
      if (declaration < 0) declaration = i;
      if (important && implementation < 0) implementation = i;
      const isPublic = /^(?:export|pub|public) /.test(line);
      if (isPublic && important && publicApi < 0) publicApi = i;
      const group = isPublic ? exported : local;
      if (group.size < 12 && (important || match[1] !== "const")) group.add(match[2]!.slice(0, 72));
    }
    if (file.kind === "test" && assertion < 0) {
      const name = /\b(?:it|test)(?:\.\w+)?\s*\(\s*["'`]([^"'`]+)/.exec(line);
      if (name) testName = name[1]!;
      if (
        /^\s*assert |\b(?:expect(?:\.\w+)?\s*\(|assert(?:[.(]|[A-Z])|Assert\.|should\.|t\.(?:Fatal|Error))/.test(
          line,
        )
      )
        assertion = i;
    }
  }
  const symbols = [...exported, ...local].slice(0, 12);
  const start =
    [
      assertion,
      publicApi,
      implementation,
      declaration,
      lines.findIndex((line) => line.trim()),
    ].find((n) => n >= 0) ?? 0;
  const comment = lines[start - 1]
    ?.trim()
    .replace(/^(?:\/\/|\/\*+|#)\s*/, "")
    .replace(/\s*\*\/$/, "");
  const summary =
    testName ||
    (/^\s*(?:\/\/|\/\*+|# )/.test(lines[start - 1] ?? "") && comment) ||
    symbols.slice(0, 5).join(" · ") ||
    lines[start]?.trim() ||
    title;
  return { title, start, summary, symbols };
}

function importsFor(file: string, text: string, paths: ReadonlySet<string>) {
  const imports = new Set<string>();
  for (const match of text.matchAll(
    /(?:^[ \t]*(?:(?:import|export)\b[^;'"\r\n]{0,600}?\bfrom|\}[ \t]*from|from|import|#include)[ \t]*|\b(?:import|require)\s*\(\s*)["'](\.{1,2}\/[^"'\s]{1,240})["']/gm,
  )) {
    const base = path.join(path.dirname(file), match[1]!);
    const stem = base.replace(/\.[cm]?js$/, "");
    const target = [
      base,
      ...[
        ".ts",
        ".tsx",
        ".js",
        ".jsx",
        ".mts",
        ".cts",
        ".mjs",
        ".vue",
        ".svelte",
        "/index.ts",
        "/index.tsx",
        "/index.js",
      ].map((ext) => stem + ext),
    ].find((name) => paths.has(name));
    if (target && target !== file) imports.add(target);
    if (imports.size === 14) break;
  }
  return [...imports];
}

function layer(id: string): Module["layer"] {
  if (
    /(?:^|[./_-])(?:ui|ux|api|web|desktop|portal|mobile|terminal|views?|components?|pages?|routes?|frontend|cli|controllers?|viewer|screens?)(?:$|[./_-])/i.test(
      id,
    )
  )
    return "interface";
  if (
    /(?:^|[./_-])(?:db|database|storage|persistence|stores?|repositories|repository|migrations?|dao|orm)(?:$|[./_-])/i.test(
      id,
    )
  )
    return "storage";
  if (
    /(?:^|[./_-])(?:domain|models?|core|entities|entity|business|rules?|types?)(?:$|[./_-])/i.test(
      id,
    )
  )
    return "domain";
  if (
    /(?:^|[./_-])(?:integration|integrations|edge|mapping|clients?|bridge|adapters?|plugins?|extensions?|providers?|algo|algorithms?|transport|grpc|external)(?:$|[./_-])/i.test(
      id,
    )
  )
    return "integration";
  if (
    /(?:^|[./_-])(?:app|application|backend|servers?|services?|sessions?|workflows?|workers?|commands?|engines?|runtime|handlers?|usecases?|jobs?|workspace)(?:$|[./_-])/i.test(
      id,
    )
  )
    return "service";
  return "other";
}

function modulesFor(sources: Source[]) {
  const byPath = new Map(sources.map((source) => [source.path, source.module]));
  const groups = Map.groupBy(sources, (source) => source.module);
  const aliases = Map.groupBy([...groups.keys()], (id) => path.basename(id));
  return Array.from(groups, ([id, files]) => {
    const imports = new Set(
      files.flatMap((file) => file.imports.map((target) => byPath.get(target)!)),
    );
    imports.delete(id);
    const code = files.filter((file) => file.kind === "source");
    const names = (code.length ? code : files).map((file) => file.symbols[0] ?? file.title);
    const directory = path.basename(id);
    let role = layer(directory);
    if (role === "other" && code.length) {
      const counts = Map.groupBy(code, (file) =>
        layer(file.path.slice(id === "." ? 0 : id.length + 1)),
      );
      counts.delete("other");
      const dominant = [...counts].sort((a, b) => b[1].length - a[1].length)[0];
      role = dominant && dominant[1].length * 3 >= code.length ? dominant[0] : layer(id);
    }
    return {
      id,
      title: id === "." ? "根目录" : (aliases.get(directory)?.length ?? 0) > 1 ? id : directory,
      layer: role,
      files: files.length,
      summary: names.slice(0, 5).join(" · "),
      imports: [...imports],
    };
  }).sort((a, b) => Number(a.layer === "other") - Number(b.layer === "other") || b.files - a.files);
}

const languages: Record<string, string> = {
  mjs: "JavaScript",
  cjs: "JavaScript",
  ts: "TypeScript",
  tsx: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  vue: "Vue",
  rs: "Rust",
  py: "Python",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  cs: "C#",
  cpp: "C++",
  c: "C",
  swift: "Swift",
  php: "PHP",
  rb: "Ruby",
  dart: "Dart",
};
const frameworks: Record<string, string> = {
  react: "React",
  vue: "Vue",
  next: "Next.js",
  "@nestjs/core": "NestJS",
  "@angular/core": "Angular",
  express: "Express",
  fastify: "Fastify",
  "@mikro-orm/core": "MikroORM",
  postgres: "PostgreSQL",
  pg: "PostgreSQL",
  prisma: "Prisma",
  mysql2: "MySQL",
  sqlite3: "SQLite",
  "@grpc/grpc-js": "gRPC",
  ws: "WebSocket",
  "@tanstack/react-query": "TanStack Query",
  zustand: "Zustand",
  vite: "Vite",
  vitest: "Vitest",
  jest: "Jest",
  typescript: "TypeScript",
};

export function safeText(kind: Source["kind"], text: string) {
  if (
    !text.trim() ||
    /@generated\b|<auto-generated|code generated .*do not edit|automatically generated/i.test(
      text.slice(0, 1024),
    )
  )
    return;
  const unsafe = text.search(sensitive);
  if (unsafe < 0) return text;
  if (kind === "document" || kind === "decision") {
    // Setup instructions can contain credentials. Only keep the preceding complete lines.
    const prefix = text.slice(0, Math.max(0, text.lastIndexOf("\n", unsafe)));
    return prefix.trim() ? prefix : undefined;
  }
  if (kind === "config" || /-----BEGIN|[=:][ \t]*\r?\n[ \t]*["'`]/.test(text)) return;
  // A field declaration may look like a credential. Blank the entire line, preserving anchors.
  const safe = text
    .split("\n")
    .map((line) => (sensitive.test(line) ? "" : line))
    .join("\n");
  return safe.trim() && !sensitive.test(safe) ? safe : undefined;
}

export async function scanAtlas(root: string, signal?: AbortSignal): Promise<ReaderAtlas> {
  const timeout = AbortSignal.timeout(8000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const git = atlasGit(root, stop);
  const { entries, ...revision } = await snapshot(git);
  const files = await candidates(git, entries, stop);
  const selected = sample(files);
  const texts = await readBlobs(git, selected);
  for (const [index, { path: name, kind }] of selected.entries()) {
    if (index % 32 === 0) {
      await NodeTimersPromises.scheduler.yield();
      stop.throwIfAborted();
    }
    const text = texts.get(name);
    if (text === undefined) continue;
    const safe = safeText(kind, text);
    if (safe) texts.set(name, safe);
    else texts.delete(name);
  }
  const paths = new Set(texts.keys());
  const stack = new Set<string>();
  const sources: Source[] = [];
  for (const [index, file] of selected.entries()) {
    if (index % 12 === 0) {
      await NodeTimersPromises.scheduler.yield();
      stop.throwIfAborted();
    }
    const text = texts.get(file.path);
    if (!text) continue;
    const lines = text.split(/\r?\n/);
    const document = file.kind === "decision" || file.kind === "document";
    const { title, summary, start, symbols } = document
      ? describeDocument(file, lines)
      : describeCode(file, lines);
    const language = languages[path.extname(file.path).slice(1)];
    if (language) stack.add(language);
    if (path.basename(file.path) === "package.json") {
      for (const group of text.matchAll(
        /"(?:dependencies|devDependencies|peerDependencies|optionalDependencies)"\s*:\s*\{([^{}]*)\}/g,
      )) {
        for (const match of group[1]!.matchAll(/"([@\w./-]+)"\s*:/g)) {
          const value = frameworks[match[1]!];
          if (typeof value === "string") stack.add(value);
        }
      }
    }
    sources.push({
      path: file.path,
      module: file.module,
      kind: file.kind,
      title: truncateCleanly(title, 120),
      summary: truncateCleanly(summary, document ? 220 : 120),
      line: start + 1,
      snippet: readme.test(path.basename(file.path))
        ? lines
            .slice(start, start + 4)
            .join("\n")
            .split(/\n(?:\s*\n|#|```|~~~)/)[0]!
            .slice(0, 480)
            .trimEnd()
        : lines
            .slice(start, start + 12)
            .join("\n")
            .slice(0, document ? 640 : 480)
            .replace(/\n\s*[-*+]\s*$/, "")
            .trimEnd(),
      symbols,
      imports: document || file.kind === "config" ? [] : importsFor(file.path, text, paths),
    });
  }
  const intro =
    sources.find((file) => readme.test(file.path) && file.summary) ??
    sources.find(
      (file) =>
        file.kind === "document" &&
        /^(?:docs?\/)?(?:overview|purpose|vision|strategy|goals?|项目介绍|目标)\.md$/i.test(
          file.path,
        ),
    );
  return {
    ...revision,
    project: NodePath.basename(root),
    overview: intro?.summary ?? "",
    stack: [...stack],
    totalFiles: files.length,
    modules: modulesFor(sources),
    sources,
    ...(await timeline(git, revision.head, paths, stop)),
  };
}
