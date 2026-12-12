import type { SymbolSpan } from "@taskforge-reader/core";
export interface SymbolExtractor {
  extractSymbols(content: string, language?: string): SymbolSpan[];
}
const jsDeclaration =
  /(?:^|(?<=[;}\n]))[ \t]*(?:(?:export|declare|default|abstract|async)\s+)*(?:(function)\s*\*?\s*|(class|interface|enum|type)\s+|(const)\s+)([$\w]+)/gm;
const rustDeclaration = /\b(fn|struct|enum|trait|impl|mod)\b\s*(?:<[^>{}]+>\s*)?([A-Za-z_]\w*)/g;
const powershellDeclaration = /\b(function|filter|class)\s+(?:\w+:)?([\w-]+)/gi;
const method =
  /(?:^|(?<=[{};\n]))[ \t]*(?:(?:public|protected|private|override|static|readonly|abstract|async|get|set)\s+)*(#?[$\w]+)\s*(?:<[^(){}]*>)?\s*\(/gm;
export function maskLiterals(content: string, ps = false) {
  // Preserve offsets and newlines while hiding braces inside strings and comments.
  const literals = ps
    ? /<#[\s\S]*?#>|#[^\n]*|"(?:`.|[^"])*"|'(?:''|[^'])*'/g
    : /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g;
  return content.replace(literals, (m) => m.replace(/[^\n]/g, " "));
}
export function extractSymbols(content: string, language = "ts"): SymbolSpan[] {
  const rust = language === "rs",
    ps = language === "ps1" || language === "psm1";
  if (!rust && !ps && !["ts", "tsx", "js", "jsx"].includes(language)) return [];
  const code = maskLiterals(content, ps);
  const ends = new Map<number, number>(),
    depth: number[] = [],
    lineAt: number[] = [],
    stack: number[] = [];
  let line = 1;
  for (let i = 0; i < code.length; i++) {
    lineAt[i] = line;
    depth[i] = stack.length;
    if (code[i] === "\n") line++;
    if (code[i] === "{" || code[i] === "(" || code[i] === "[") stack.push(i);
    if (code[i] === "}" || code[i] === ")" || code[i] === "]") {
      const open = stack.pop();
      if (open !== undefined) ends.set(open, i);
    }
  }
  const spans: SymbolSpan[] = [];
  const owners: { open: number; end: number; name: string; kind: string }[] = [];
  function add(start: number, after: number, name: string, kind: string, parent?: string) {
    let end = after - 1,
      open = -1;
    for (let i = after; i < code.length; i++) {
      if (code[i] === "(" || code[i] === "[") {
        i = ends.get(i) ?? i;
        end = i;
        continue;
      }
      if (code[i] === "{") {
        end = ends.get(i) ?? i;
        if (
          !rust &&
          !ps &&
          ["function", "const", "method"].includes(kind) &&
          /^\s*(?:\{|=>)/.test(code.slice(end + 1))
        ) {
          i = end;
          continue;
        }
        open = i;
        break;
      }
      if (code[i] === ";" || code[i] === "}") break;
      if (
        code[i] === "\n" &&
        ((kind === "const" && code.slice(after, i).includes("=>")) || kind === "type") &&
        code.slice(after, i).trim() &&
        !/[=|&>]\s*$/.test(code.slice(after, i))
      )
        break;
      if (!/\s/.test(code[i]!)) end = i;
    }
    const qualifiedName = parent ? parent + (rust ? "::" : ".") + name : name;
    spans.push({
      name,
      qualifiedName,
      kind: kind === "const" ? "function" : kind,
      startLine: lineAt[start]!,
      endLine: lineAt[end]!,
    });
    if (open >= 0 && ["class", "trait", "impl", "mod"].includes(kind))
      owners.push({ open, end, name, kind });
  }
  for (const match of code.matchAll(
    ps ? powershellDeclaration : rust ? rustDeclaration : jsDeclaration,
  )) {
    const start = match.index + match[0].search(/\S/),
      after = match.index + match[0].length;
    const kind = (ps || rust ? match[1] : (match[1] ?? match[2] ?? match[3]))!.toLowerCase();
    let name = (ps || rust ? match[2] : match[4])!;
    const owner = owners.findLast(
      (o) => o.open < start && o.end > start && depth[start] === depth[o.open]! + 1,
    );
    if (depth[start] !== 0 && !owner) continue;
    if (kind === "impl")
      name = code.slice(after, code.indexOf("{", after)).match(/\bfor\s+([\w]+)/)?.[1] ?? name;
    if (
      kind === "const" &&
      !/^\s*(?::[^=;\n]+)?=\s*(?:async\s+)?(?:<[^>]+>\s*)?(?:\([^;]*?\)|[$\w]+)\s*(?::[^=;]+)?=>/.test(
        code.slice(after),
      )
    )
      continue;
    add(start, after, name, kind, owner && owner.kind !== "mod" ? owner.name : undefined);
  }
  if (!rust && !ps)
    for (const m of code.matchAll(method)) {
      const start = m.index + m[0].search(/\S/);
      const owner = owners.find(
        (o) =>
          o.kind === "class" &&
          o.open < start &&
          o.end > start &&
          depth[start] === depth[o.open]! + 1,
      );
      if (owner) add(start, m.index + m[0].length - 1, m[1]!, "method", owner.name);
    }
  return spans.sort((a, b) => a.startLine - b.startLine);
}
