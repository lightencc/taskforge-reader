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
  signature: string;
  code: string;
  parameters: string | null;
  returns: string | null;
  sites: Site[];
  overloaded?: boolean;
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
  return {
    overloaded,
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

export async function declaration(
  root: string,
  source: IndexedSource,
  at: typeof ReaderCodePosition.Type,
  signal: AbortSignal,
): Promise<Declaration | null | undefined> {
  if (isTypeScriptFamily(source.language)) return typescriptDeclaration(source, at);
  const python = process.env.T3_READER_TREE_SITTER_PYTHON;
  if (!python || !familyOf(source.language) || !executable(python, root, false)) return;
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
  return new Promise((resolve) => {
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
}
