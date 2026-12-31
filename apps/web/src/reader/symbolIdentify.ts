export type Point = { line: number; character: number };
export type Range = { start: Point; end: Point };

export interface IdentifiedSymbol {
  readonly line: number;
  readonly column: number;
  readonly name: string;
  readonly selectionStartLine?: number;
  readonly selectionEndLine?: number;
  readonly selectedText?: string;
}

const KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "default",
  "break",
  "continue",
  "return",
  "try",
  "catch",
  "finally",
  "throw",
  "new",
  "delete",
  "typeof",
  "instanceof",
  "void",
  "null",
  "nil",
  "none",
  "None",
  "true",
  "false",
  "True",
  "False",
  "this",
  "self",
  "super",
  "in",
  "of",
  "as",
  "is",
  "and",
  "or",
  "not",
  "import",
  "export",
  "from",
  "package",
  "using",
  "namespace",
  "include",
  "define",
  "public",
  "private",
  "protected",
  "internal",
  "static",
  "final",
  "abstract",
  "virtual",
  "override",
  "inline",
  "constexpr",
  "extern",
  "async",
  "await",
  "yield",
  "defer",
  "go",
  "select",
  "match",
  "where",
  "mut",
  "pub",
  "ref",
  "const",
  "let",
  "var",
  "func",
  "function",
  "fn",
  "fun",
  "def",
  "class",
  "struct",
  "interface",
  "enum",
  "type",
  "trait",
  "impl",
  "protocol",
  "bool",
  "int",
  "int8",
  "int16",
  "int32",
  "int64",
  "uint",
  "uint8",
  "uint16",
  "uint32",
  "uint64",
  "float",
  "float32",
  "float64",
  "double",
  "char",
  "byte",
  "rune",
  "string",
  "auto",
  "unsigned",
  "signed",
  "long",
  "short",
  "size_t",
  "std",
  "error",
]);

const IDENT_RE = /[\p{ID_Start}_$][\p{ID_Continue}$\u200c\u200d]*/gu;

function normalizeRange(range: Range): Range {
  if (
    range.start.line > range.end.line ||
    (range.start.line === range.end.line && range.start.character > range.end.character)
  ) {
    return { start: range.end, end: range.start };
  }
  return range;
}

function isCommentOrBlank(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.length === 0 ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("*/") ||
    trimmed.startsWith("--")
  );
}

function matchDeclarationOnLine(
  line: string,
  lineIndex: number,
): { line: number; column: number; name: string } | null {
  if (isCommentOrBlank(line)) return null;

  // Go: func (r *Recv) Name(...) or func Name(...)
  const goFunc = line.match(
    /^\s*func\s+(?:\([^)]*\)\s+)?([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*(?:\[[^\]]*\])?\s*\(/u,
  );
  if (goFunc?.[1]) {
    const afterFunc = line.indexOf("func") + 4;
    const parenEnd = line.indexOf(")", afterFunc);
    const searchFrom = /^\s*func\s+\(/.test(line) && parenEnd > 0 ? parenEnd + 1 : afterFunc;
    const col = line.indexOf(goFunc[1], searchFrom) + 1;
    if (col > 0) return { line: lineIndex + 1, column: col, name: goFunc[1] };
  }

  // Go / TS / Rust / Python / Java / Kotlin / Swift / C# / C++ keyword declarations
  const kwDecl = line.match(
    /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:pub(?:\([^)]*\))?\s+)?(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|inline|constexpr|extern|async|unsafe|open|sealed|data|suspend)\s+)*(function\*?|func|fun|fn|def|class|struct|interface|enum|type|trait|protocol|namespace|const|let|var)\s+(?:[\p{ID_Start}_$][\p{ID_Continue}$]*::)*([\p{ID_Start}_$][\p{ID_Continue}$]*)/u,
  );
  if (kwDecl?.[2] && !KEYWORDS.has(kwDecl[2])) {
    const kwIdx = line.indexOf(kwDecl[1]!);
    const col = line.indexOf(kwDecl[2], kwIdx + kwDecl[1]!.length) + 1;
    if (col > 0) return { line: lineIndex + 1, column: col, name: kwDecl[2] };
  }

  // C++ qualified method: ClassName::MethodName(
  const cppMethod = line.match(
    /(?:[\w:<>,*&\s]+?\s+)?[\p{ID_Start}_][\p{ID_Continue}]*::(~?[\p{ID_Start}_][\p{ID_Continue}]*)\s*\(/u,
  );
  if (cppMethod?.[1]) {
    const name = cppMethod[1].replace(/^~/, "");
    if (!KEYWORDS.has(name)) {
      const scopeIdx = line.indexOf("::");
      const col = line.indexOf(name, scopeIdx + 2) + 1;
      if (col > 0) return { line: lineIndex + 1, column: col, name };
    }
  }

  // C/C++/Java/C# function signature with return type: ReturnType FuncName(
  const cFunc = line.match(
    /^\s*(?:(?:static|inline|virtual|const|constexpr|extern|public|private|protected|internal|override|async|synchronized|unsigned|signed)\s+)*[\p{ID_Start}_][\w:<>,*\s&]*?\s+([\p{ID_Start}_][\p{ID_Continue}]*)\s*\(/u,
  );
  if (cFunc?.[1] && !KEYWORDS.has(cFunc[1]) && !line.includes("=")) {
    const parenIdx = line.indexOf("(");
    const col = line.lastIndexOf(cFunc[1], parenIdx) + 1;
    if (col > 0) return { line: lineIndex + 1, column: col, name: cFunc[1] };
  }

  // TS/JS class method: methodName(args) { or async methodName(args): Return {
  const tsMethod = line.match(
    /^\s*(?:(?:public|private|protected|readonly|static|async|override|get|set)\s+)*([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::[^{;]+)?\s*\{/u,
  );
  if (tsMethod?.[1] && !KEYWORDS.has(tsMethod[1])) {
    const col = line.indexOf(tsMethod[1]) + 1;
    if (col > 0) return { line: lineIndex + 1, column: col, name: tsMethod[1] };
  }

  return null;
}

function findPrimaryIdentifierInSegment(
  line: string,
  lineIndex: number,
  fromChar: number,
  toChar: number,
): { line: number; column: number; name: string } | null {
  const segment = line.slice(fromChar, toChar);
  if (!segment.trim()) return null;

  // Prefer qualified or member name (e.g. CheckDataInfo::CaliSlopeAndIntercept or net.Listen)
  const qualified = segment.match(
    /[\p{ID_Start}_$][\p{ID_Continue}$]*(?:\s*(?:::|\.|->)\s*([\p{ID_Start}_$][\p{ID_Continue}$]*))+/u,
  );
  if (qualified?.[1] && !KEYWORDS.has(qualified[1])) {
    const relOffset = segment.lastIndexOf(qualified[1]);
    if (relOffset >= 0) {
      return {
        line: lineIndex + 1,
        column: fromChar + relOffset + 1,
        name: qualified[1],
      };
    }
  }

  // Prefer a call target `name(`
  const callMatch = segment.match(/([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*\(/u);
  if (callMatch?.[1] && !KEYWORDS.has(callMatch[1])) {
    const relOffset = segment.indexOf(callMatch[1]);
    return {
      line: lineIndex + 1,
      column: fromChar + relOffset + 1,
      name: callMatch[1],
    };
  }

  // Fall back to first non-keyword identifier in the selected segment
  let fallback: { line: number; column: number; name: string } | null = null;
  for (const token of segment.matchAll(IDENT_RE)) {
    const name = token[0];
    if (name.length > 256) continue;
    const hit = { line: lineIndex + 1, column: fromChar + token.index + 1, name };
    if (!KEYWORDS.has(name)) return hit;
    fallback ??= hit;
  }
  return fallback;
}

function extractSelectionText(
  lines: readonly string[],
  startLine: number,
  endLine: number,
): string {
  return lines
    .slice(Math.max(0, startLine - 1), Math.min(lines.length, endLine))
    .join("\n")
    .slice(0, 8000)
    .replace(/[\uD800-\uDBFF]$/u, "");
}

export function identifySymbol(
  contents: string,
  rawRange: Range,
  cursor: boolean,
): IdentifiedSymbol | undefined {
  const range = normalizeRange(rawRange);
  const { start, end } = range;
  const lines = contents.split(/\r\n?|\n/);
  if (start.line < 0 || start.line >= lines.length) return undefined;

  // 1. Cursor lookup (right-click) or single-line selection
  if (start.line === end.line) {
    if (!cursor && start.character === end.character) return undefined;
    const line = lines[start.line];
    if (!line) return undefined;

    // Exact token match first (preserves existing single-token selection & cursor behavior)
    for (const token of line.matchAll(IDENT_RE)) {
      const name = token[0];
      const last = token.index + name.length;
      if (
        name.length <= 256 &&
        (cursor
          ? start.character >= token.index && start.character <= last
          : start.character === token.index && end.character === last)
      ) {
        // If user right-clicked or selected a declaration keyword like `func` or `class`, resolve the declared symbol on that line.
        if (KEYWORDS.has(name)) {
          const decl = matchDeclarationOnLine(line, start.line);
          if (decl) return decl;
        }
        return { line: start.line + 1, column: token.index + 1, name };
      }
    }

    if (cursor) return undefined;

    // Single-line multi-token selection (e.g. `func listenDaemon(port int)` or `CheckDataInfo::CaliSlopeAndIntercept(...)`)
    const selectedLine = line.slice(start.character, end.character);
    const trimmed = selectedLine.trim();
    if (!trimmed) return undefined;
    const decl = matchDeclarationOnLine(line, start.line);
    if (
      decl &&
      decl.column - 1 >= start.character &&
      decl.column - 1 + decl.name.length <= end.character
    ) {
      return {
        ...decl,
        selectionStartLine: start.line + 1,
        selectionEndLine: start.line + 1,
        selectedText: trimmed.slice(0, 8000),
      };
    }
    const primary = findPrimaryIdentifierInSegment(
      line,
      start.line,
      start.character,
      end.character,
    );
    if (!primary) return undefined;
    return {
      ...primary,
      selectionStartLine: start.line + 1,
      selectionEndLine: start.line + 1,
      selectedText: trimmed.slice(0, 8000),
    };
  }

  // 2. Multi-line selection (e.g. dragging over a function block or comments + function)
  const firstLineIdx = start.line;
  const lastLineIdx = Math.min(
    lines.length - 1,
    end.character === 0 && end.line > start.line ? end.line - 1 : end.line,
  );
  return identifySymbolInLineRange(contents, firstLineIdx + 1, lastLineIdx + 1);
}

export function identifySymbolInLineRange(
  contents: string,
  rawStartLine: number,
  rawEndLine: number,
): IdentifiedSymbol | undefined {
  const lines = contents.split(/\r\n?|\n/);
  const startLine = Math.max(1, Math.min(rawStartLine, rawEndLine));
  const endLine = Math.min(lines.length, Math.max(rawStartLine, rawEndLine));
  if (startLine > endLine || startLine > lines.length) return undefined;

  const selectedText = extractSelectionText(lines, startLine, endLine);
  if (!selectedText.trim()) return undefined;

  // First pass: look for a declaration header within the selected lines
  for (let idx = startLine - 1; idx < endLine; idx += 1) {
    const decl = matchDeclarationOnLine(lines[idx]!, idx);
    if (decl) {
      return {
        ...decl,
        selectionStartLine: startLine,
        selectionEndLine: endLine,
        selectedText,
      };
    }
  }

  // Second pass: if selection is inside a function body, look upward for the enclosing declaration (up to 60 lines)
  const scanUpStart = Math.max(0, startLine - 1 - 60);
  for (let idx = startLine - 2; idx >= scanUpStart; idx -= 1) {
    const decl = matchDeclarationOnLine(lines[idx]!, idx);
    if (decl) {
      return {
        ...decl,
        selectionStartLine: startLine,
        selectionEndLine: endLine,
        selectedText,
      };
    }
  }

  // Third pass: pick the first meaningful identifier or call in the selected lines
  for (let idx = startLine - 1; idx < endLine; idx += 1) {
    const line = lines[idx]!;
    if (isCommentOrBlank(line)) continue;
    const hit = findPrimaryIdentifierInSegment(line, idx, 0, line.length);
    if (hit && !KEYWORDS.has(hit.name)) {
      return {
        ...hit,
        selectionStartLine: startLine,
        selectionEndLine: endLine,
        selectedText,
      };
    }
  }

  return undefined;
}
