import type { SymbolSpan } from "@taskforge-reader/core/relocation";
import { language, scanSource } from "./normalize.ts";

function declaration(line: string, lang: string, parent?: SymbolSpan) {
  const text = line.trimStart();
  let match: RegExpMatchArray | null;
  if (["python", "py"].includes(lang)) {
    match = text.match(/^(?:async\s+)?(class|def)\s+(\w+)/);
  } else if (["rs", "rust"].includes(lang)) {
    match = text.match(
      /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|unsafe\s+)*(fn|struct|enum|trait|impl)\s+(\w+)/,
    );
  } else if (lang === "go") {
    match = text.match(/^(func)\s+(?:\([^)]*\)\s*)?(\w+)/);
    if (!match) {
      const type = text.match(/^type\s+(\w+)\s+(struct|interface)\b/);
      if (type) return { name: type[1]!, kind: type[2]! };
    }
  } else if (["ps1", "psm1", "powershell"].includes(lang)) {
    match = text.match(/^(function|class|enum)\s+([\w-]+)/i);
  } else if (
    ["ts", "tsx", "js", "jsx", "mjs", "mts", "cts", "cjs", "typescript", "javascript"].includes(
      lang,
    )
  ) {
    const head = text.replace(/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?/, "");
    match = head.match(/^(function|class|enum|interface)\s+([\w$]+)/);
    if (!match) {
      const arrow = head.match(
        /^(?:const|let)\s+([\w$]+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[\w$]+)(?:\s*:\s*[^=]+)?\s*=>/,
      );
      if (arrow) return { name: arrow[1]!, kind: "function" };
      if (parent?.kind === "class") {
        const method = head.match(
          /^(?:(?:public|private|protected|static|async|override|get|set)\s+)*([#$\w]+)\s*\([^)]*\)[^{;]*\{/,
        );
        if (method) return { name: method[1]!, kind: "method" };
      }
    }
  } else return null;
  if (!match) return null;
  const kind = match[1]!.toLowerCase();
  return { name: match[2]!, kind: ["func", "fn", "def"].includes(kind) ? "function" : kind };
}

export function extractSymbols(content: string, pathOrLang = ""): SymbolSpan[] {
  const lang = language(pathOrLang);
  const python = lang === "py" || lang === "python";
  const lines = scanSource(content, pathOrLang, true);
  const result: SymbolSpan[] = [];
  const open: {
    span: SymbolSpan;
    level: number;
  }[] = [];
  let depth = 0;
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const indent = line.match(/^\s*/)![0].length;
    if (python) while (open.length && open.at(-1)!.level >= indent) open.pop();
    const parent = open.at(-1)?.span;
    const decl = declaration(line, lang, parent);
    if (decl) {
      const span = {
        ...decl,
        qualifiedName: parent ? parent.qualifiedName + "." + decl.name : decl.name,
        startLine: index + 1,
        endLine: index + 1,
      };
      result.push(span);
      if (python || line.includes("{")) open.push({ span, level: python ? indent : depth });
    }
    if (python) {
      for (const entry of open) entry.span.endLine = index + 1;
    } else {
      for (const ch of line) {
        if (ch === "{") depth++;
        if (ch === "}") depth--;
      }
      while (open.length && open.at(-1)!.level >= depth) open.pop()!.span.endLine = index + 1;
    }
  }
  return result;
}

export function findEnclosingSymbol(
  symbols: readonly SymbolSpan[],
  startLine: number,
  endLine: number,
) {
  return (
    symbols
      .filter((symbol) => symbol.startLine <= startLine && symbol.endLine >= endLine)
      .sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine))[0] ?? null
  );
}
