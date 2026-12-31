// oxlint-disable effecttsgo/node-builtin-import -- The optional isolated parser receives one indexed source over stdin.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import ts from "typescript";
import type { ReaderCodePosition } from "@t3tools/contracts";
import { executable, familyOf } from "./languages.ts";
import { isTypeScriptFamily, toolEnvironment, type Source } from "./snapshot.ts";

export type IndexedSource = Source & { text: string };
type Site = {
  line: number;
  end: number;
  column: number;
  name: string;
  relation: "callSite" | "return" | "documentation";
};
export type Declaration = {
  start: number;
  end: number;
  kind?: string;
  signature: string;
  code: string;
  parameters: string | null;
  returns: string | null;
  sites: Site[];
  overloaded?: boolean;
};

export type FileDeclarationSummary = {
  readonly name: string;
  readonly kind: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly signature: string;
};

export function tokenAt(source: IndexedSource, at: typeof ReaderCodePosition.Type, name: string) {
  const line = source.text.split(/\r\n?|\n/)[at.line - 1];
  return (
    line !== undefined &&
    /^[\p{ID_Start}_$][\p{ID_Continue}\u200c\u200d$]*$/u.test(name) &&
    line.slice(at.column - 1, at.column - 1 + name.length) === name &&
    !/[\p{ID_Continue}$\u200c\u200d]$/u.test(line.slice(0, at.column - 1)) &&
    !/^[\p{ID_Continue}$\u200c\u200d]/u.test(line.slice(at.column - 1 + name.length))
  );
}

function typescriptDeclaration(source: IndexedSource, at: typeof ReaderCodePosition.Type) {
  const file = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true);
  const offset = file.getPositionOfLineAndCharacter(at.line - 1, at.column - 1);
  const find = (node: ts.Node): ts.Identifier | undefined => {
    if (offset < node.pos || offset >= node.end) return;
    if (ts.isIdentifier(node) && node.getStart(file) === offset) return node;
    return ts.forEachChild(node, find);
  };
  const identifier = find(file);
  if (!identifier) return;
  const node = identifier.parent;
  // null marks a known alias. An unrecognized declaration can still use an LSP range.
  if (
    ts.isImportSpecifier(node) ||
    ts.isImportClause(node) ||
    ts.isImportEqualsDeclaration(node) ||
    ts.isNamespaceImport(node) ||
    ts.isExportSpecifier(node)
  )
    return null;
  if (
    !(
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isMethodSignature(node) ||
      ts.isGetAccessor(node) ||
      ts.isSetAccessor(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertySignature(node) ||
      ts.isPropertyAssignment(node)
    ) ||
    node.name !== identifier
  )
    return;
  const initializer = "initializer" in node ? node.initializer : undefined;
  const callable = ts.isFunctionLike(node)
    ? node
    : initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
      ? initializer
      : null;
  const body = callable && "body" in callable ? callable.body : undefined;
  const start =
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    node.parent.declarations.length === 1 &&
    ts.isVariableStatement(node.parent.parent)
      ? node.parent.parent.getStart(file)
      : node.getStart(file);
  const stop =
    body?.getStart(file) ??
    (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node)
      ? node.members.pos - 1
      : node.end);
  const position = (index: number) => file.getLineAndCharacterOfPosition(index);
  const sites: Site[] = [];
  function site(node: ts.Node, relation: Site["relation"], name: string) {
    const { line, character } = position(node.getStart(file));
    if (sites.length < 16)
      sites.push({
        line: line + 1,
        end: position(node.end - 1).line + 1,
        column: character + 1,
        relation,
        name: name.length > 600 ? name.slice(0, 599).replace(/[\uD800-\uDBFF]$/u, "") + "…" : name,
      });
  }
  const visit = (child: ts.Node) => {
    if (ts.isFunctionLike(child) || ts.isClassLike(child) || sites.length >= 16) return;
    if (ts.isReturnStatement(child)) site(child, "return", child.expression?.getText(file) ?? "");
    if (ts.isCallExpression(child) || ts.isNewExpression(child)) {
      site(child.expression, "callSite", child.expression.getText(file));
    }
    ts.forEachChild(child, visit);
  };
  const doc = ts.getJSDocCommentsAndTags(node).find(ts.isJSDoc);
  if (doc && typeof doc.comment === "string") site(doc, "documentation", doc.comment);
  if (body) {
    if (!ts.isBlock(body)) site(body, "return", body.getText(file));
    visit(body);
  }
  const overloaded =
    !!callable &&
    !!ts.forEachChild(node.parent, (other) =>
      other !== node &&
      (ts.isMethodDeclaration(other) ||
        ts.isMethodSignature(other) ||
        ts.isFunctionDeclaration(other)) &&
      other.name &&
      ts.isIdentifier(other.name) &&
      other.name.text === identifier.text
        ? true
        : undefined,
    );
  const tsKind = ts.isFunctionDeclaration(node)
    ? "function"
    : ts.isMethodDeclaration(node) || ts.isMethodSignature(node)
      ? "method"
      : ts.isGetAccessor(node) || ts.isSetAccessor(node)
        ? "accessor"
        : ts.isClassDeclaration(node)
          ? "class"
          : ts.isInterfaceDeclaration(node)
            ? "interface"
            : ts.isTypeAliasDeclaration(node)
              ? "type"
              : ts.isEnumDeclaration(node)
                ? "enum"
                : callable
                  ? "function"
                  : "variable";
  return {
    overloaded,
    kind: tsKind,
    start: position(start).line + 1,
    end: position(node.end - 1).line + 1,
    signature: source.text.slice(start, stop).trimEnd(),
    code: source.text.slice(start, node.end),
    parameters: callable
      ? source.text.slice(callable.parameters.pos, callable.parameters.end).trim()
      : null,
    returns: callable?.type?.getText(file) ?? null,
    sites,
  };
}

// Use only the standard Tree-sitter bindings in an operator-supplied environment (e.g. Graphify's).
const parseTree = String.raw`
import importlib, json, sys
from tree_sitter import Language, Parser
lang, row, col = sys.argv[1:]
src = sys.stdin.buffer.read()
root = Parser(Language(importlib.import_module("tree_sitter_" + lang).language())).parse(src).root_node
point = (int(row), int(col))
name = root.descendant_for_point_range(point, point)
def field(n, key):
    return n.child_by_field_name(key) if n else None
def text(n):
    return n.text.decode() if n else None
def brief(s):
    return s if len(s) <= 600 else s[:599]+"…"
def emit(n):
    pos = n.start_point
    return dict(line=pos.row+1, end=n.end_point.row+1, column=len(src[n.start_byte-pos.column:n.start_byte].decode().encode("utf-16-le"))//2+1)
def find(n):
    if n is None or n.start_point != point: return
    p = n.parent
    fn = None
    if p.type == "function_declarator" and field(p,"declarator") == n:
        fn, p = p, p.parent
        outer = fn
        while lang == "c" and p.type == "pointer_declarator" and field(p,"declarator") == outer:
            outer, p = p, p.parent
        if outer != fn and field(p,"declarator") != outer: return
    if p.type not in ("function_declaration","method_declaration","function_definition","function_item",
        "class_definition","class_declaration","interface_declaration","struct_item","enum_item","type_spec",
        "type_item","var_spec","const_spec","variable_declarator","assignment","let_declaration",
        "field_declaration","property_declaration","struct_specifier","class_specifier","enum_specifier","declaration"): return
    d = fn or field(p,"declarator")
    if n not in (field(p,"name"),field(p,"left"),field(p,"pattern"),d,field(d,"declarator")): return
    body = field(p,"body")
    args = field(p,"parameters") or field(d,"parameters")
    ret = field(p,"return_type") or field(p,"result") or (field(p,"type") if args else None) or field(p,"returns")
    returns = text(ret)
    if fn and outer != fn and ret:
        returns += " " + src[outer.start_byte:fn.start_byte].decode().strip()
    sites = []
    def walk(x):
        if len(sites) >= 16 or x.type in ("function_literal","func_literal","lambda","function_definition","function_item","method_declaration","closure_expression"): return
        if x.type in ("return_statement","return_expression"):
            sites.append(dict(**emit(x),relation="return",name=brief(text(x)[6:].strip())))
        if x.type in ("call_expression","call","invocation_expression","method_invocation"):
            fn = field(x,"function") or field(x,"name")
            if fn: sites.append(dict(**emit(fn),relation="callSite",name=brief(text(fn))))
        for c in x.named_children: walk(c)
    if lang == "go":
        prev, comments = p.prev_named_sibling, []
        while prev and prev.type == "comment" and prev.end_point.row+1 == (comments[0] if comments else p).start_point.row:
            comments.insert(0,prev)
            prev = prev.prev_named_sibling
        if comments and text(comments[0]).startswith("// "+text(n)+" "):
            doc = emit(comments[0])
            doc["end"] = comments[-1].end_point.row+1
            sites.append(dict(**doc,relation="documentation",name=brief(" ".join(text(c)[2:].strip() for c in comments))))
    if body and args: walk(body)
    if lang=="go" and p.type in ("type_spec","var_spec","const_spec") and len(p.parent.named_children)==1: p=p.parent
    return dict(start=p.start_point.row+1,end=p.end_point.row+1,code=text(p)[:8000],
        signature=src[p.start_byte:body.start_byte if body else p.end_byte].decode().rstrip(),
        parameters=text(args)[1:-1] if args else None,returns=returns,sites=sites)
print(json.dumps(find(name)))
`;

const NON_DECL_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "switch",
  "case",
  "catch",
  "return",
  "sizeof",
  "typeof",
  "new",
  "delete",
  "throw",
  "await",
  "yield",
  "match",
  "select",
  "defer",
  "go",
  "assert",
]);

function leadingCommentStart(lines: readonly string[], declLineIndex: number): number {
  let start = declLineIndex;
  let i = declLineIndex - 1;
  while (i >= 0) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) break;
    if (
      trimmed.startsWith("//") ||
      trimmed.startsWith("#") ||
      trimmed.startsWith("///") ||
      trimmed.startsWith("*") ||
      trimmed.startsWith("/*") ||
      trimmed.endsWith("*/")
    ) {
      start = i;
      i -= 1;
      continue;
    }
    break;
  }
  return start;
}

function findBalancedBraceEnd(lines: readonly string[], startIndex: number): number | null {
  let depth = 0;
  let opened = false;
  let inBlockComment = false;
  const maxScan = Math.min(lines.length, startIndex + 250);
  for (let i = startIndex; i < maxScan; i += 1) {
    const line = lines[i]!;
    let quote: string | null = null;
    for (let j = 0; j < line.length; j += 1) {
      const ch = line[j]!;
      const next = line[j + 1];
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          j += 1;
        }
        continue;
      }
      if (quote) {
        if (ch === "\\" && quote !== "`") {
          j += 1;
        } else if (ch === quote) {
          quote = null;
        }
        continue;
      }
      if (ch === "/" && next === "/") break;
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        j += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
        continue;
      }
      if (ch === "{") {
        depth += 1;
        opened = true;
      } else if (ch === "}") {
        depth -= 1;
        if (opened && depth === 0) return i;
      }
    }
    // Single-line declaration terminated by semicolon before any brace (e.g. header prototype)
    if (!opened && line.trimEnd().endsWith(";")) return i;
  }
  return opened ? Math.min(lines.length - 1, startIndex + 40) : null;
}

function findPythonBlockEnd(lines: readonly string[], startIndex: number): number {
  const baseIndent = lines[startIndex]!.match(/^(\s*)/)?.[1]?.length ?? 0;
  let end = startIndex;
  const maxScan = Math.min(lines.length, startIndex + 200);
  let sawColon = lines[startIndex]!.includes(":");
  for (let i = startIndex + 1; i < maxScan; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!sawColon) {
      end = i;
      if (trimmed.includes(":")) sawColon = true;
      continue;
    }
    const indent = line.match(/^(\s*)/)?.[1]?.length ?? 0;
    if (indent <= baseIndent && !trimmed.startsWith("#")) break;
    end = i;
  }
  return end;
}

function extractBalancedParens(text: string, openIndex: number): string | null {
  if (text[openIndex] !== "(") return null;
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(openIndex + 1, i).trim();
    }
  }
  return null;
}

function detectHeaderDecl(
  lines: readonly string[],
  lineIndex: number,
  language: string,
): { name: string; column: number; kind: string; headerStart: number; headerEnd: number } | null {
  const rawLine = lines[lineIndex]!;
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*"))
    return null;

  // Go: func (r *Recv) Name(...) or func Name(...) or type Name struct/interface/...
  if (language === "go") {
    const fn = rawLine.match(/^\s*func\s+(?:\([^)]*\)\s+)?([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(/);
    if (fn?.[1]) {
      const col = rawLine.indexOf(fn[1], rawLine.indexOf("func") + 4) + 1;
      return {
        name: fn[1],
        column: col,
        kind: /^\s*func\s+\(/.test(rawLine) ? "method" : "func",
        headerStart: lineIndex,
        headerEnd: lineIndex,
      };
    }
    const tp = rawLine.match(/^\s*type\s+([A-Za-z_]\w*)\s+(struct|interface|\S+)/);
    if (tp?.[1]) {
      const kind = tp[2] === "struct" ? "struct" : tp[2] === "interface" ? "interface" : "type";
      return {
        name: tp[1],
        column: rawLine.indexOf(tp[1], rawLine.indexOf("type") + 4) + 1,
        kind,
        headerStart: lineIndex,
        headerEnd: lineIndex,
      };
    }
    const cv = rawLine.match(/^(const|var)\s+([A-Za-z_]\w*)\b/);
    if (cv?.[2]) {
      return {
        name: cv[2],
        column: rawLine.indexOf(cv[2], rawLine.indexOf(cv[1]!) + cv[1]!.length) + 1,
        kind: cv[1]!,
        headerStart: lineIndex,
        headerEnd: lineIndex,
      };
    }
  }

  // Python: def / async def / class
  if (language === "python") {
    const py = rawLine.match(/^\s*(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)\b/);
    if (py?.[2]) {
      return {
        name: py[2],
        column: rawLine.indexOf(py[2], rawLine.indexOf(py[1]!) + py[1]!.length) + 1,
        kind: py[1] === "class" ? "class" : /^\s+/.test(rawLine) ? "method" : "function",
        headerStart: lineIndex,
        headerEnd: lineIndex,
      };
    }
  }

  // Rust: fn / struct / enum / trait / type / const
  if (language === "rust") {
    const rs = rawLine.match(
      /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:extern\s+"[^"]*"\s+)?(fn|struct|enum|trait|type)\s+([A-Za-z_]\w*)\b/,
    );
    if (rs?.[2]) {
      return {
        name: rs[2],
        column: rawLine.indexOf(rs[2], rawLine.indexOf(rs[1]!) + rs[1]!.length) + 1,
        kind: rs[1]!,
        headerStart: lineIndex,
        headerEnd: lineIndex,
      };
    }
  }

  // Generic keyword declarations (Java, Kotlin, C#, Swift, Ruby, PHP, C++, JS/TS)
  const kw = rawLine.match(
    /^\s*(?:export\s+)?(?:default\s+)?(?:public|private|protected|internal|static|final|abstract|override|virtual|inline|constexpr|extern|async|open|sealed|data|suspend|\s)*(class|struct|interface|enum|namespace|trait|protocol|func|fun|function|def|type)\s+(?:[A-Za-z_]\w*::)*([A-Za-z_]\w*)\b/,
  );
  if (kw?.[2] && !NON_DECL_KEYWORDS.has(kw[2])) {
    const idx = rawLine.lastIndexOf(kw[2]);
    return {
      name: kw[2],
      column: idx + 1,
      kind: kw[1] === "fun" ? "function" : kw[1]!,
      headerStart: lineIndex,
      headerEnd: lineIndex,
    };
  }

  // C/C++ / Java / C# method or function definition (including split return type on previous line):
  // e.g. `bool\nCheckDataInfo::CaliSlopeAndIntercept(std::list<SliceInfo*>& sliceInfoList)`
  const qualified = rawLine.match(/^\s*(?:[\w:<>,*&\s]+?\s+)?([A-Za-z_]\w*)::([~A-Za-z_]\w*)\s*\(/);
  if (qualified?.[2] && !NON_DECL_KEYWORDS.has(qualified[2])) {
    const token = qualified[2].replace(/^~/, "");
    const col = rawLine.indexOf(token, rawLine.indexOf("::") + 2) + 1;
    let headerStart = lineIndex;
    if (
      lineIndex > 0 &&
      /^\s*(?:template\s*<[^>]*>|(?:static|inline|virtual|const|constexpr|explicit|extern|unsigned|signed|struct|class)\s+)*[\w:<>,*&]+\s*$/.test(
        lines[lineIndex - 1]!,
      )
    ) {
      headerStart = lineIndex - 1;
    }
    return {
      name: token,
      column: col,
      kind: "method",
      headerStart,
      headerEnd: lineIndex,
    };
  }

  // C/C++/Java/C# top-level function signature with return type and opening paren
  const cFunc = rawLine.match(
    /^\s*(?:(?:static|inline|virtual|const|constexpr|extern|public|private|protected|internal|override|async|synchronized|unsigned|signed)\s+)*[A-Za-z_][\w:<>,*\s&]*?\s+([A-Za-z_]\w*)\s*\(/,
  );
  if (cFunc?.[1] && !NON_DECL_KEYWORDS.has(cFunc[1]) && !rawLine.includes("=")) {
    const col = rawLine.lastIndexOf(cFunc[1], rawLine.indexOf("(")) + 1;
    // Verify it looks like a definition (brace or closing paren on this or next few lines)
    const lookahead = lines.slice(lineIndex, Math.min(lines.length, lineIndex + 5)).join("\n");
    if (lookahead.includes("{") && !/^\s*(?:return|if|for|while|switch|else)\b/.test(rawLine)) {
      return {
        name: cFunc[1],
        column: col,
        kind: "function",
        headerStart: lineIndex,
        headerEnd: lineIndex,
      };
    }
  }

  return null;
}

export function fallbackDeclaration(
  source: IndexedSource,
  at: typeof ReaderCodePosition.Type,
  expectedName?: string,
): Declaration | undefined {
  const lines = source.text.split(/\r\n?|\n/);
  const lineIndex = at.line - 1;
  if (lineIndex < 0 || lineIndex >= lines.length) return undefined;
  const header = detectHeaderDecl(lines, lineIndex, source.language);
  if (!header) return undefined;
  if (expectedName && header.name !== expectedName) return undefined;
  const commentStart = leadingCommentStart(lines, header.headerStart);
  const bodyEnd =
    source.language === "python"
      ? findPythonBlockEnd(lines, header.headerEnd)
      : (findBalancedBraceEnd(lines, header.headerEnd) ?? header.headerEnd);
  const headerText = lines
    .slice(header.headerStart, Math.min(bodyEnd + 1, header.headerEnd + 5))
    .join("\n");
  const bracePos = headerText.indexOf("{");
  const signature = (
    bracePos >= 0 ? headerText.slice(0, bracePos) : (headerText.split("\n")[0] ?? "")
  ).trimEnd();
  const parenStart = signature.indexOf("(", Math.max(0, signature.indexOf(header.name)));
  const parameters = parenStart >= 0 ? extractBalancedParens(signature, parenStart) : null;
  let returns: string | null = null;
  if (source.language === "go" && parenStart >= 0 && parameters !== null) {
    const afterParams = signature.slice(parenStart + parameters.length + 2).trim();
    returns = afterParams || null;
  } else if (source.language === "rust" && signature.includes("->")) {
    returns = signature.split("->").slice(1).join("->").trim() || null;
  } else if (source.language === "python" && signature.includes("->")) {
    returns = signature.split("->").slice(1).join("->").replace(/:\s*$/, "").trim() || null;
  } else if (header.headerStart < header.headerEnd) {
    returns = lines[header.headerStart]!.trim() || null;
  }
  const code = lines
    .slice(commentStart, bodyEnd + 1)
    .join("\n")
    .slice(0, 8000)
    .replace(/[\uD800-\uDBFF]$/u, "");
  const sites: Site[] = [];
  if (commentStart < header.headerStart) {
    const docText = lines
      .slice(commentStart, header.headerStart)
      .map((line) =>
        line
          .trim()
          .replace(/^\/\/+\s?|^#\s?|^\/\*+\s?|\*\/$|\*\s?/g, "")
          .trim(),
      )
      .filter(Boolean)
      .join(" ");
    if (docText) {
      sites.push({
        line: commentStart + 1,
        end: header.headerStart,
        column: 1,
        relation: "documentation",
        name: docText.slice(0, 600),
      });
    }
  }
  return {
    start: commentStart + 1,
    end: bodyEnd + 1,
    kind: header.kind,
    signature: signature.slice(0, 2000),
    code,
    parameters: parameters !== null ? parameters.slice(0, 1200) : null,
    returns: returns ? returns.slice(0, 600) : null,
    sites,
  };
}

export function listFileDeclarations(source: IndexedSource): FileDeclarationSummary[] {
  const results: FileDeclarationSummary[] = [];
  if (isTypeScriptFamily(source.language)) {
    const file = ts.createSourceFile(source.path, source.text, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (results.length >= 120) return;
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isClassDeclaration(node) ||
          ts.isInterfaceDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isEnumDeclaration(node) ||
          ts.isMethodDeclaration(node)) &&
        node.name &&
        ts.isIdentifier(node.name)
      ) {
        const startPos = file.getLineAndCharacterOfPosition(node.name.getStart(file));
        const endPos = file.getLineAndCharacterOfPosition(node.end - 1);
        const firstLine = source.text.split(/\r\n?|\n/)[startPos.line]?.trim() ?? node.name.text;
        results.push({
          name: node.name.text,
          kind: ts.isFunctionDeclaration(node)
            ? "function"
            : ts.isMethodDeclaration(node)
              ? "method"
              : ts.isClassDeclaration(node)
                ? "class"
                : ts.isInterfaceDeclaration(node)
                  ? "interface"
                  : ts.isTypeAliasDeclaration(node)
                    ? "type"
                    : "enum",
          line: startPos.line + 1,
          column: startPos.character + 1,
          endLine: endPos.line + 1,
          signature: firstLine.slice(0, 200),
        });
      } else if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && results.length < 120) {
            const startPos = file.getLineAndCharacterOfPosition(decl.name.getStart(file));
            const endPos = file.getLineAndCharacterOfPosition(decl.end - 1);
            const firstLine =
              source.text.split(/\r\n?|\n/)[startPos.line]?.trim() ?? decl.name.text;
            const callable =
              decl.initializer &&
              (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer));
            results.push({
              name: decl.name.text,
              kind: callable ? "function" : "variable",
              line: startPos.line + 1,
              column: startPos.character + 1,
              endLine: endPos.line + 1,
              signature: firstLine.slice(0, 200),
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(file, visit);
    return results;
  }

  const lines = source.text.split(/\r\n?|\n/);
  for (let i = 0; i < lines.length && results.length < 120; i += 1) {
    const header = detectHeaderDecl(lines, i, source.language);
    if (!header) continue;
    const endIdx =
      source.language === "python"
        ? findPythonBlockEnd(lines, header.headerEnd)
        : (findBalancedBraceEnd(lines, header.headerEnd) ?? header.headerEnd);
    results.push({
      name: header.name,
      kind: header.kind,
      line: header.headerEnd + 1,
      column: header.column,
      endLine: endIdx + 1,
      signature: lines[header.headerEnd]!.trim().slice(0, 200),
    });
  }
  return results;
}

export async function declaration(
  root: string,
  source: IndexedSource,
  at: typeof ReaderCodePosition.Type,
  signal: AbortSignal,
): Promise<Declaration | null | undefined> {
  if (isTypeScriptFamily(source.language)) return typescriptDeclaration(source, at);
  const python = process.env.T3_READER_TREE_SITTER_PYTHON;
  if (python && familyOf(source.language) && executable(python, root, false)) {
    const line = source.text.split(/\r\n?|\n/)[at.line - 1]!;
    const args = [
      "-I",
      "-B",
      "-c",
      parseTree,
      source.language === "csharp" ? "c_sharp" : source.language,
      String(at.line - 1),
      String(Buffer.byteLength(line.slice(0, at.column - 1))),
    ];
    const parsed = await new Promise<Declaration | undefined>((resolve) => {
      const child = NodeChildProcess.execFile(
        python,
        args,
        {
          signal,
          timeout: 2000,
          maxBuffer: 256 * 1024,
          cwd: NodeOS.tmpdir(),
          env: toolEnvironment(),
          windowsHide: true,
        },
        (error, result) => {
          try {
            resolve(error ? undefined : (JSON.parse(result) ?? undefined));
          } catch {
            resolve(undefined);
          }
        },
      );
      child.stdin?.on("error", () => {}).end(source.text);
    });
    if (parsed) return parsed;
  }
  return fallbackDeclaration(source, at);
}
