import { computeSnippetHash, normalizeSnippet, scanSource } from "./normalize.ts";
import type { LineRange as Range, SymbolSpan } from "@taskforge-reader/core/relocation";
import { extractSymbols } from "./symbols.ts";
import type { RelocationAnchor, RelocationReason, RelocationResult } from "./types.ts";

export interface RelocationTarget {
  readonly currentContent: string | null;
  readonly renamedCandidates?: readonly { readonly path: string; readonly content: string }[];
  readonly commitReachable?: boolean;
  readonly maxLines?: number;
  readonly maxFileBytes?: number;
  readonly symbols?: readonly SymbolSpan[];
}

function matchingRanges(lines: string[], needle: string): Range[] {
  if (!needle) return [];
  const starts = new Map<number, number>();
  const ends = new Map<number, number>();
  let offset = 0;
  for (const [index, line] of lines.entries()) {
    if (!line) continue;
    starts.set(offset, index + 1);
    offset += line.length;
    ends.set(offset, index + 1);
    offset++;
  }
  const text = lines.filter(Boolean).join(" ");
  const ranges: Range[] = [];
  for (const [pos, first] of starts) {
    const last = ends.get(pos + needle.length);
    if (last !== undefined && text.startsWith(needle, pos)) ranges.push([first, last]);
  }
  return ranges;
}

export function relocateAnchor(
  anchor: RelocationAnchor,
  target: RelocationTarget,
): RelocationResult {
  const lost = (reason: RelocationReason): RelocationResult => ({
    path: anchor.path,
    range: null,
    status: "lost",
    reason,
    ...(target.commitReachable === false && { commitUnreachable: true }),
  });
  const [first, last] = anchor.range;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first)
    return lost("out-of-bounds");
  const renamed = target.currentContent === null;
  const files =
    target.currentContent === null
      ? (target.renamedCandidates ?? [])
      : [{ path: anchor.path, content: target.currentContent }];
  if (!files.length)
    return lost(target.commitReachable === false ? "commit-unreachable" : "file-missing");
  const captured = scanSource(anchor.snippet, anchor.path);
  const needle = captured.filter(Boolean).join(" ");
  const fullSnippet =
    computeSnippetHash(needle) === anchor.snippetHash ||
    (needle.length > 0 &&
      /\.(swift|kt)$/i.test(anchor.path) &&
      computeSnippetHash(normalizeSnippet(anchor.snippet)) === anchor.snippetHash);
  let result: RelocationResult | undefined;
  let beyond = false;
  for (const { path, content } of files) {
    const maxBytes = target.maxFileBytes ?? 1024 * 1024;
    if (content.length > maxBytes || new TextEncoder().encode(content).length > maxBytes)
      return lost("size-limit-exceeded");
    const raw = content.split(/\r\n?|\n/);
    if (raw.length > (target.maxLines ?? 20000)) return lost("size-limit-exceeded");
    beyond ||= !content || last > raw.length;
    if (!content) continue;
    const literals: { openAtStart: boolean; openAtEnd: boolean }[] = [];
    const lines = scanSource(content, path, false, literals);
    const normalizedRange = (start: number, end: number) =>
      lines
        .slice(start - 1, end)
        .filter(Boolean)
        .join(" ");
    const symbols = anchor.sym
      ? ((!renamed && target.symbols) || extractSymbols(content, path)).filter(
          (s) => s.name === anchor.sym || s.qualifiedName === anchor.sym,
        )
      : [];
    const validSymbolBounds = (sym: SymbolSpan) =>
      Number.isSafeInteger(sym.startLine) &&
      Number.isSafeInteger(sym.endLine) &&
      sym.startLine >= 1 &&
      sym.endLine >= sym.startLine &&
      sym.endLine <= raw.length;
    if (symbols.length === 1 && !validSymbolBounds(symbols[0]!)) return lost("out-of-bounds");
    // A saved display snippet may have been truncated. Recover the complete text by hash.
    let search = needle;
    if (!fullSnippet) {
      search = "";
      const width = last - first + 1;
      let scanned = 0;
      for (let start = 1; start + width - 1 <= raw.length; start++) {
        const window = normalizedRange(start, start + width - 1);
        scanned += window.length + width;
        if (scanned > maxBytes * 16) return lost("size-limit-exceeded");
        if (computeSnippetHash(window) === anchor.snippetHash) {
          search = window;
          break;
        }
      }
    }
    let ranges = matchingRanges(lines, search).filter(
      ([start, end]) => !literals[start - 1]!.openAtStart && !literals[end - 1]!.openAtEnd,
    );
    if (fullSnippet && needle) {
      const leading = captured.findIndex(Boolean);
      const trailing = captured.length - captured.findLastIndex(Boolean) - 1;
      if (leading || trailing) {
        ranges = ranges.flatMap(([start, end]): Range[] => {
          const from = start - leading;
          const to = end + trailing;
          return from >= 1 && to <= raw.length && normalizedRange(from, to) === needle
            ? [[from, to]]
            : [];
        });
      }
    } else if (fullSnippet) {
      const width = last - first + 1;
      let emptyLines = 0;
      for (const [index, line] of lines.entries()) {
        emptyLines = line ? 0 : emptyLines + 1;
        if (emptyLines >= width) ranges.push([index + 2 - width, index + 1]);
      }
    }
    if (ranges.length > 1) {
      const contextBefore = anchor.contextBefore ?? anchor.beforeContext;
      const contextAfter = anchor.contextAfter ?? anchor.afterContext;
      const before = contextBefore && normalizeSnippet(contextBefore, anchor.path);
      const after = contextAfter && normalizeSnippet(contextAfter, anchor.path);
      const beforeLines = contextBefore?.split(/\r\n?|\n/).length ?? 0;
      const afterLines = contextAfter?.split(/\r\n?|\n/).length ?? 0;
      ranges = ranges.filter(
        ([start, end]) =>
          (!before || normalizedRange(Math.max(1, start - beforeLines), start - 1) === before) &&
          (!after || normalizedRange(end + 1, end + afterLines) === after),
      );
      if (ranges.length !== 1) return lost("ambiguous-match");
    }
    let found: RelocationResult;
    const range = ranges[0];
    if (range) {
      const exact =
        !renamed &&
        last <= raw.length &&
        first <= range[0] &&
        last >= range[1] &&
        normalizedRange(first, last) === search;
      let symbol: SymbolSpan | undefined;
      if (symbols.length > 1) {
        if (!exact) return lost("ambiguous-match");
        const enclosing = symbols
          .filter((s) => validSymbolBounds(s) && s.startLine <= first && s.endLine >= last)
          .sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine));
        const narrowest = enclosing[0];
        if (
          !narrowest ||
          (enclosing.length > 1 &&
            enclosing[1]!.endLine - enclosing[1]!.startLine ===
              narrowest.endLine - narrowest.startLine)
        )
          return lost("ambiguous-match");
        symbol = narrowest;
      } else {
        symbol = symbols[0];
        if (symbol && (range[0] < symbol.startLine || range[1] > symbol.endLine))
          return lost("ambiguous-match");
      }
      found = {
        path,
        range: exact ? anchor.range : range,
        status: exact ? "exact" : "moved",
        reason: exact
          ? "exact-match"
          : renamed
            ? "file-renamed"
            : symbol
              ? "symbol-unique"
              : "hash-context-unique",
        ...(symbol && { matchedSym: symbol.qualifiedName }),
      };
    } else if (symbols.length > 1) {
      return lost("ambiguous-match");
    } else if (symbols[0]) {
      const symbol = symbols[0];
      found = {
        path,
        range: [symbol.startLine, symbol.endLine],
        status: "changed",
        reason: "symbol-content-changed",
        matchedSym: symbol.qualifiedName,
        currentSnippet: raw
          .slice(symbol.startLine - 1, symbol.endLine)
          .join("\n")
          .slice(0, 4000),
      };
    } else continue;
    if (result) return lost("ambiguous-match");
    result = found;
  }
  return (
    result ??
    lost(
      target.commitReachable === false
        ? "commit-unreachable"
        : beyond
          ? "out-of-bounds"
          : "not-found",
    )
  );
}
