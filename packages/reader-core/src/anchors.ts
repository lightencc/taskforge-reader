import { hashNormalizedSnippet, normalizeCodeSnippet } from "./normalize.ts";
import { hashNormalizedText, scanSnippet } from "./scanSnippet.ts";
import type { CodeAnchor, LineRange, SymbolSpan, AnchorResolutionResult } from "./types.ts";

export interface AnchorResolveContext {
  // Content and symbols belong to the same candidate file, after applying any known rename.
  content: string | null;
  resolvedPath?: string;
  symbols?: readonly SymbolSpan[];
  revisionReachable?: boolean;
  language?: string;
}

export function resolveCodeAnchor(
  anchor: CodeAnchor,
  context: AnchorResolveContext,
): AnchorResolutionResult {
  const lost = (reason: string): AnchorResolutionResult => ({
    status: "lost",
    resolvedPath: null,
    resolvedRange: null,
    resolvedSym: null,
    reason,
    snippetFallback: anchor.snippet,
  });
  if (context.revisionReachable === false) return lost("Original revision is unreachable");
  if (context.content === null) return lost("File is missing");
  const path = context.resolvedPath ?? anchor.path;
  const lang = context.language ?? path.split(".").at(-1);
  // Older Swift and Kotlin anchors included inline comments in the digest.
  const expectedHash =
    (lang === "swift" || lang === "kt") &&
    hashNormalizedSnippet(anchor.snippet) === anchor.snippetHash
      ? hashNormalizedSnippet(anchor.snippet, lang)
      : anchor.snippetHash;
  const lines = context.content.split(/\r?\n/);
  const valid = ([s, e]: LineRange) =>
    Number.isSafeInteger(s) && Number.isSafeInteger(e) && s >= 1 && e >= s;
  if (!valid(anchor.range)) return lost("Invalid source range");
  const starts = new Map<number, number>();
  const ends = new Map<number, number>();
  let line = 1,
    newline = context.content.indexOf("\n");
  const content = context.content;
  function lineAt(offset: number) {
    while (newline !== -1 && newline < offset) {
      line++;
      newline = content.indexOf("\n", newline + 1);
    }
    return line;
  }
  // Only whole code lines are eligible. Lines inside a comment or quoted literal
  // cannot become relocation targets just because their raw text looks like code.
  const normalized = scanSnippet(content, lang, (start, end, left, right) => {
    const first = lineAt(start),
      last = lineAt(end - 1);
    if (!starts.has(first)) starts.set(first, left);
    ends.set(last, right);
    if (last !== first) {
      ends.set(first, -1);
      starts.set(last, -1);
    }
  });
  const windowText = ([first, last]: LineRange) => {
    while (first <= last && !starts.has(first)) first++;
    while (last >= first && !ends.has(last)) last--;
    const left = starts.get(first),
      right = ends.get(last);
    return left !== undefined && left >= 0 && right !== undefined && right > left
      ? normalized.slice(left, right)
      : null;
  };
  const matches = (range: LineRange) => {
    if (range[1] > lines.length) return false;
    const value = windowText(range);
    return value !== null && hashNormalizedText(value) === expectedHash;
  };
  const resolved = (
    status: "exact" | "moved" | "changed",
    range: LineRange,
    sym: string | null,
    reason: string,
  ): AnchorResolutionResult => ({
    status,
    resolvedPath: path,
    resolvedRange: range,
    resolvedSym: sym,
    reason,
  });
  if (path === anchor.path && matches(anchor.range))
    return resolved("exact", anchor.range, anchor.sym ?? null, "Original range matches");
  const spans = anchor.sym
    ? (context.symbols ?? []).filter((s) => s.qualifiedName === anchor.sym || s.name === anchor.sym)
    : [];
  if (spans.length > 1) return lost("Ambiguous symbol");
  const span = spans[0];
  const search: LineRange = span ? [span.startLine, span.endLine] : [1, lines.length];
  if (!valid(search) || search[1] > lines.length) return lost("Invalid candidate range");
  const sym = span?.qualifiedName ?? null;
  if (span && matches(search)) return resolved("moved", search, sym, "Symbol matches");
  const height = anchor.range[1] - anchor.range[0] + 1;
  let needle = normalizeCodeSnippet(anchor.snippet, lang);
  if (!needle || hashNormalizedText(needle) !== expectedHash) {
    // Stored display snippets may be truncated. Recover the complete needle from its digest.
    needle = "";
    for (let first = search[0]; first + height - 1 <= search[1]; first++) {
      const text = windowText([first, first + height - 1]);
      if (text && hashNormalizedText(text) === expectedHash) {
        needle = text;
        break;
      }
    }
  }
  let candidates: LineRange[] = [];
  if (needle) {
    const lastLines = new Map<number, number>();
    for (const [last, right] of ends)
      if (last <= search[1] && right >= 0) lastLines.set(right, last);
    for (const [first, left] of starts) {
      if (first < search[0] || first > search[1] || left < 0) continue;
      const last = lastLines.get(left + needle.length);
      if (last !== undefined && normalized.startsWith(needle, left)) candidates.push([first, last]);
    }
  }
  if (candidates.length > 1 && !span) {
    const contextMatches = (text: string | undefined, at: number, before: boolean) => {
      if (!text) return true;
      const count = text.split(/\r?\n/).length;
      const sample = before
        ? lines.slice(Math.max(0, at - count), at)
        : lines.slice(at, at + count);
      return normalizeCodeSnippet(sample.join("\n"), lang) === normalizeCodeSnippet(text, lang);
    };
    candidates = candidates.filter(
      ([start, end]) =>
        contextMatches(anchor.beforeContext, start - 1, true) &&
        contextMatches(anchor.afterContext, end, false),
    );
  }
  const [match] = candidates;
  if (candidates.length === 1 && match)
    return resolved("moved", match, sym, "Unique snippet match");
  if (candidates.length > 1) return lost("Ambiguous snippet");
  if (span) return resolved("changed", search, sym, "Symbol content changed");
  return lost("Snippet not found");
}
