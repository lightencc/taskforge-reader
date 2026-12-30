// oxlint-disable effecttsgo/node-builtin-import -- Read-only analysis worker.
import * as NodePath from "node:path";
import {
  detectLanguage,
  extractSymbols,
  type ScannedFile,
  type WikiImport,
} from "@taskforge-reader/analyzer";
import {
  hashNormalizedSnippet,
  resolveCodeAnchor,
  type AnchorRevision,
  type CodeAnchor,
} from "@taskforge-reader/core";
import type { Topic } from "./wikiWriting.ts";

const excluded =
  /(?:^|\/)(?:archive|reports?|plans?|audits?|logs?|changelog|\.pi-traces)(?:\/|\.)|(?:quality-review|review-report|test-results|release-log|\d{4}-\d\d-\d\d)|(?:^|\/)AGENTS\.md$/i;
const secret =
  /-----BEGIN [\w ]*PRIVATE KEY|(?:secret|password|passwd|api[_-]?key|(?:access[_-]?|refresh[_-]?|auth[_-]?)?token|authorization|client[_-]?secret)["']?\s*[:=]\s*["'`]?[^\s]{5,}|\bBearer\s+[\w./+~-]{12,}|\b(?:sk-|ghp_|github_pat_|xox[baprs]-|AKIA)[\w-]{12,}|:\/\/[^\s/]+:[^\s/]+@/i;
export function safeWikiText(text: string) {
  return !secret.test(text) && !text.includes("\0");
}
const guide =
  /^(?:readme(?:[.-]\w+)?\.md|claude\.md|strategy\.md|architecture\.md|package\.json|cargo\.toml|pyproject\.toml|go\.mod|docs\/(?:[^/]+\.md|architecture\/[^/]+\.md|adr\/readme\.md))$/i;
const test = /(?:^|\/)(?:tests?|__tests__|fixtures|specs?)\/|\.(?:test|spec)\./i;
const docLike = /\.(?:md|txt|json|ya?ml|toml)$/i;
const MAX_TOTAL_CHARS = 56_000;
const COMPACT_LINES = 165;
const COMPACT_CHARS = 6_000;

function segmentMatches(path: string, term: string) {
  if (term.length < 4) return false;
  const lower = path.toLowerCase();
  const base = NodePath.basename(lower, NodePath.extname(lower));
  if (base === term || base.includes(term)) return true;
  return lower
    .split(/[/_.-]+/)
    .some((seg) => seg === term || (term.length >= 6 && seg.includes(term)));
}

function topDir(path: string) {
  const idx = path.indexOf("/");
  return idx > 0 ? path.slice(0, idx) : "";
}

export function evidenceCatalog(
  root: string,
  files: readonly ScannedFile[],
  imports: readonly WikiImport[],
  source: { read: (path: string) => string; checkScope: (paths: readonly string[]) => void },
) {
  const counts = new Map<string, number>();
  for (const { from, to } of imports)
    for (const file of [from, to]) counts.set(file, (counts.get(file) ?? 0) + 1);
  const score = (path: string) =>
    (guide.test(path) ? 10000 : 0) +
    (test.test(path) ? -120 : /^docs\/(?:adr|architecture)\//.test(path) ? 100 : 0) +
    Math.min(90, counts.get(path) ?? 0) -
    path.split("/").length;
  const paths = files
    .filter(
      (f) =>
        f.language !== "other" &&
        !excluded.test(f.path) &&
        !secret.test(f.path) &&
        !f.path.startsWith("."),
    )
    .map((f) => f.path)
    .sort((a, b) => score(b) - score(a));
  const contentCache = new Map<string, string>();
  const symbolCache = new Map<string, ReturnType<typeof extractSymbols>>();
  const read = (path: string) => {
    const cached = contentCache.get(path);
    if (cached !== undefined) return cached;
    const text = source.read(path);
    const value = text.includes("\0") || /-----BEGIN [\w ]*PRIVATE KEY/.test(text) ? "" : text;
    contentCache.set(path, value);
    return value;
  };
  const symbolsOf = (
    path: string,
    content: string,
    language: ReturnType<typeof detectLanguage>,
  ) => {
    const cached = symbolCache.get(path);
    if (cached !== undefined) return cached;
    const extracted = extractSymbols(content, language);
    symbolCache.set(path, extracted);
    return extracted;
  };
  const docs = paths
    .filter((p) => guide.test(p))
    .slice(0, 16)
    .map((path) => ({
      path,
      excerpt: read(path)
        .split(/\r?\n/)
        .filter((line) => !secret.test(line))
        .join("\n")
        .slice(0, /^readme/i.test(path) ? 5500 : 2200),
    }));
  const nonTests = paths.filter((p) => !test.test(p));
  const byTopDir = [...Map.groupBy(nonTests, topDir).values()];
  const balancedNonTests: string[] = [];
  let active = byTopDir;
  for (let i = 0; active.length && balancedNonTests.length < 800; i++) {
    active = active.filter((bucket) => {
      balancedNonTests.push(bucket[i]!);
      return i + 1 < bucket.length;
    });
  }
  const inventory = [
    ...new Set([
      ...paths.filter((p) => guide.test(p)),
      ...balancedNonTests.slice(0, 800),
      ...paths.filter((p) => test.test(p)).slice(0, 95),
    ]),
  ];
  return {
    paths,
    checkScope: source.checkScope,
    read,
    symbolsOf,
    imports,
    index: { repository: NodePath.basename(root), docs, files: inventory },
  };
}

export function gatherEvidence(
  catalog: ReturnType<typeof evidenceCatalog>,
  topic: Topic,
  rev: AnchorRevision,
  dirty: Record<string, string>,
) {
  const { paths, read } = catalog;
  const pathSet = new Set(paths);
  const terms = topic.keywords.map((k) => k.toLowerCase()).filter((k) => k.length >= 3);
  const named = topic.files.filter((f) => pathSet.has(f));
  const namedSet = new Set(named);
  const namedDirs = new Set(named.map(topDir).filter(Boolean));
  const implementations = catalog.imports
    .filter(
      ({ from, to }) => namedSet.has(from) && test.test(from) && !test.test(to) && pathSet.has(to),
    )
    .map(({ to }) => to);
  const calleeCounts = new Map<string, number>();
  for (const { from, to } of catalog.imports) {
    if (
      namedSet.has(from) &&
      !test.test(from) &&
      !test.test(to) &&
      pathSet.has(to) &&
      !namedSet.has(to)
    ) {
      calleeCounts.set(to, (calleeCounts.get(to) ?? 0) + 1);
    }
  }
  const callees = [...calleeCounts.entries()]
    .sort((a, b) => {
      const termBoost = (p: string) => (terms.some((t) => segmentMatches(p, t)) ? 3 : 0);
      return b[1] + termBoost(b[0]) - (a[1] + termBoost(a[0]));
    })
    .map(([to]) => to);
  const callers = catalog.imports
    .filter((edge) => namedSet.has(edge.to) && pathSet.has(edge.from) && !test.test(edge.from))
    .map((edge) => edge.from);
  const related = paths
    .filter((path) => !test.test(path) && terms.some((term) => segmentMatches(path, term)))
    .sort((a, b) => {
      const sameDir = (p: string) => (namedDirs.has(topDir(p)) ? 2 : 0);
      const hits = (p: string) => terms.filter((t) => segmentMatches(p, t)).length;
      return hits(b) + sameDir(b) - (hits(a) + sameDir(a));
    });
  const relatedSet = new Set(related);
  const selected = [
    ...new Set([
      ...named,
      ...(!topic.parent ? paths.filter((f) => /^readme\.md$/i.test(f)) : []),
      ...implementations.slice(0, 3),
      ...callees.slice(0, 4),
      ...callers.filter((f) => relatedSet.has(f) || namedDirs.has(topDir(f))).slice(0, 2),
      ...related.filter((f) => !namedDirs.size || namedDirs.has(topDir(f))).slice(0, 3),
      ...related.slice(0, 2),
      ...callers.slice(0, 2),
    ]),
  ].slice(0, 14);
  if (selected.length) catalog.checkScope(selected);
  const anchors: CodeAnchor[] = [];
  const sources: { source: number; file: string; excerpt: string }[] = [];
  let totalChars = 0;
  const pushWindow = (
    path: string,
    content: string,
    language: string,
    lines: readonly string[],
    first: number,
    end: number,
  ) => {
    let chunkStart = first;
    for (let i = first; i <= end; i++) {
      if (i < end && !secret.test(lines[i]!)) continue;
      if (i > chunkStart) {
        const snippet = lines.slice(chunkStart, i).join("\n");
        if (snippet.trim()) {
          const a: CodeAnchor = {
            type: "code",
            path,
            range: [chunkStart + 1, i],
            snippet,
            snippetHash: hashNormalizedSnippet(snippet, language),
            rev: { commit: rev.commit, dirtyHash: dirty[path] ?? null },
          };
          if (resolveCodeAnchor(a, { content, language }).status === "exact") {
            anchors.push(a);
            sources.push({ source: anchors.length, file: path, excerpt: snippet });
            totalChars += snippet.length;
          }
        }
      }
      chunkStart = i + 1;
    }
  };
  for (const path of selected) {
    const primaryRank = named.indexOf(path);
    const isPrimary = primaryRank >= 0;
    const chapter = !topic.parent;
    const isRootReadme = chapter && /^readme\.md$/i.test(path);
    if (!isPrimary && !isRootReadme && totalChars >= MAX_TOTAL_CHARS) continue;
    const content = read(path);
    if (!content) continue;
    const language = detectLanguage(path);
    const lines = content.split(/\r?\n/);
    if (
      (isPrimary || isRootReadme) &&
      lines.length <= COMPACT_LINES &&
      content.length <= COMPACT_CHARS
    ) {
      let chunkStart = 0;
      for (let i = 0; i <= lines.length; i++) {
        if (i === lines.length || secret.test(lines[i]!)) {
          if (i > chunkStart) pushWindow(path, content, language, lines, chunkStart, i);
          chunkStart = i + 1;
        }
      }
      continue;
    }
    const symbols = catalog.symbolsOf(path, content, language);
    const isDoc = docLike.test(path);
    const isTest = test.test(path);
    const candidates = new Map<number, number>([[0, isRootReadme ? 20 : isDoc ? 6 : 2]]);
    const matches = (line: string) => {
      const text = line.toLowerCase();
      const condition = text.replace(/\s*={2,3}\s*["']/g, "=");
      return terms.filter((term) => text.includes(term) || condition.includes(term)).length;
    };
    for (const sym of symbols) {
      const decl = lines[sym.startLine - 1] ?? "";
      const isExported = /^\s*(?:export\b|pub\b)/.test(decl);
      const isCallable = ["function", "method", "class", "fn", "impl"].includes(sym.kind);
      const symLen = sym.endLine - sym.startLine + 1;
      let bodyHits = 0;
      const scanEnd = Math.min(sym.endLine, sym.startLine + 40);
      for (let j = sym.startLine; j < scanEnd; j++) bodyHits += matches(lines[j] ?? "");
      const symScore =
        (isPrimary ? 6 : 2) +
        (isExported ? 5 : 0) +
        (isCallable ? 3 : 1) +
        (isExported && isCallable && symLen >= 20 ? 9 : 0) +
        (isPrimary && isCallable && symLen >= 80 ? 8 : 0) +
        Math.min(10, matches(sym.qualifiedName) * 6) +
        Math.min(8, bodyHits * 2) +
        Math.min(6, Math.floor(symLen / 16));
      candidates.set(sym.startLine - 1, Math.max(candidates.get(sym.startLine - 1) ?? 0, symScore));
      // Large core orchestrators/classes need interior anchors so main loops are not truncated.
      if (isPrimary && isCallable && symLen > 120) {
        const stride = Math.max(75, Math.floor(symLen / 4));
        for (let offset = 80; offset < symLen - 20; offset += stride) {
          let anchorLine = sym.startLine - 1 + offset;
          for (
            let k = Math.max(sym.startLine + 20, anchorLine - 18);
            k < Math.min(sym.endLine - 5, anchorLine + 18);
            k++
          ) {
            if (
              /^\s*(?:while|for|switch|case\s+["'`]|if\s*\([^)]*(?:kind|status|action|outcome|verdict|mode|state))/.test(
                lines[k] ?? "",
              )
            ) {
              anchorLine = k;
              break;
            }
          }
          candidates.set(anchorLine, Math.max(candidates.get(anchorLine) ?? 0, symScore - 1));
        }
      }
    }
    for (const [i, line] of lines.entries()) {
      const hit = matches(line);
      const isHeading = isDoc && /^#{1,3}\s+\S/.test(line);
      const isExportCallable =
        /^\s*(?:export\s+(?:default\s+)?(?:async\s+)?(?:function|class)\s+\w+|pub\s+(?:async\s+)?fn\s+\w+)/.test(
          line,
        );
      const isExportConst = /^\s*export\s+(?:const|let|interface|type)\s+\w+/.test(line);
      if (hit || isHeading || (isPrimary && (isExportCallable || isExportConst))) {
        const lineScore =
          hit * 4 +
          (isHeading ? (isPrimary ? 7 : 3) : 0) +
          (isExportCallable ? (isPrimary ? 16 : 5) : isExportConst ? (isPrimary ? 7 : 3) : 0) +
          (chapter && /\bawait\b.*["']/.test(line) ? 5 : 0) +
          Number(/^\s*(?:export |function |class |def |#)/.test(line));
        candidates.set(i, Math.max(candidates.get(i) ?? 0, lineScore));
      }
    }
    const limit = isRootReadme
      ? 6
      : isPrimary
        ? primaryRank < 2
          ? 8
          : primaryRank < 4
            ? 6
            : 4
        : 2;
    const starts: number[] = [];
    const windows: { first: number; end: number }[] = [];
    for (const [pos] of [...candidates].sort((a, b) => b[1] - a[1])) {
      if (starts.length >= limit) break;
      if (starts.some((s) => Math.abs(s - pos) < 12)) continue;
      const symbol = symbols.find((s) => s.startLine === pos + 1);
      let first = symbol
        ? Math.max(
            0,
            pos - (pos > 0 && /^\s*(?:\/\*|\*|\/\/|#)/.test(lines[pos - 1] ?? "") ? 2 : 0),
          )
        : Math.max(0, pos - 8);
      const defaultSpan = isTest ? 50 : isPrimary ? 36 : 24;
      const boundary = Math.min(lines.length, Math.max(first + defaultSpan, pos + 24));
      const crossing = symbol
        ? symbol
        : symbols.find(
            (s) => s.startLine > first && s.startLine <= boundary && s.endLine > boundary,
          );
      let end = crossing
        ? Math.min(Math.max(crossing.endLine, Math.min(lines.length, pos + 16)), first + 100)
        : boundary;
      for (let i = first; i < end; i++)
        if (secret.test(lines[i]!)) {
          if (i < pos) first = i + 1;
          else end = i;
        }
      const budget = isPrimary || crossing || isTest ? 4200 : 2200;
      while (end > first && lines.slice(first, end).join("\n").length > budget) end--;
      if (end <= pos) continue;
      starts.push(pos);
      windows.push({ first, end });
    }
    const merged: typeof windows = [];
    for (const w of windows.sort((a, b) => a.first - b.first)) {
      const prev = merged.at(-1);
      const end = Math.max(prev?.end ?? 0, w.end);
      const bridgesSecret =
        prev !== undefined &&
        w.first > prev.end &&
        lines.slice(prev.end, w.first).some((line) => secret.test(line));
      if (
        prev &&
        !bridgesSecret &&
        w.first <= prev.end + 2 &&
        end - prev.first <= 125 &&
        lines.slice(prev.first, end).join("\n").length <= 4600
      )
        prev.end = end;
      else merged.push(w);
    }
    for (const { first, end } of merged) {
      if (!isPrimary && !isRootReadme && totalChars >= MAX_TOTAL_CHARS) break;
      pushWindow(path, content, language, lines, first, end);
    }
  }
  return { anchors, sources };
}
