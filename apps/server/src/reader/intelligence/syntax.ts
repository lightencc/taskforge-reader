// oxlint-disable effecttsgo/node-builtin-import -- TypeScript module specifiers require POSIX normalization on every host.
import * as NodePath from "node:path";
import ts from "typescript";

export interface Mark {
  path: string;
  line: number;
  column: number;
  name: string;
  kind: "definition" | "reference" | "call" | "module" | "type";
  relation: string;
  origin: "typescript-ast" | "graphify";
  confidence: "syntax" | "inferred";
}

export function syntaxMarks(path: string, text: string): Mark[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const marks: Mark[] = [];
  const add = (
    node: ts.Node,
    name: string,
    kind: Mark["kind"],
    relation = "",
    inferred = false,
  ) => {
    const position = file.getLineAndCharacterOfPosition(node.getStart(file));
    if (name.length > 0 && name.length <= 256) {
      marks.push({
        path,
        line: position.line + 1,
        column: position.character + 1,
        name,
        kind,
        relation,
        origin: "typescript-ast",
        confidence: inferred ? "inferred" : "syntax",
      });
    }
  };
  const visit = (node: ts.Node, owner: string) => {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const declaration =
        (ts.isFunctionDeclaration(parent) ||
          ts.isClassDeclaration(parent) ||
          ts.isInterfaceDeclaration(parent) ||
          ts.isTypeAliasDeclaration(parent) ||
          ts.isEnumDeclaration(parent) ||
          ts.isVariableDeclaration(parent) ||
          ts.isMethodDeclaration(parent) ||
          ts.isPropertyDeclaration(parent)) &&
        parent.name === node;
      if (declaration) add(node, node.text, "definition", ts.SyntaxKind[parent.kind]);
      else if (ts.isTypeReferenceNode(parent) && parent.typeName === node)
        add(node, node.text, "type", owner, true);
    }
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const specifier = node.moduleSpecifier.text;
      const target = specifier.startsWith(".")
        ? NodePath.posix.normalize(NodePath.posix.join(NodePath.posix.dirname(path), specifier))
        : specifier;
      add(node.moduleSpecifier, target, "module", specifier, specifier.startsWith("."));
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name
        : node.expression;
      if (ts.isIdentifier(callee)) add(callee, callee.text, "call", owner, true);
    }
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isClassDeclaration(node)
    ) {
      owner = node.name?.getText(file).slice(0, 256) ?? owner;
    }
    if (
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      ts.isVariableDeclaration(node.parent)
    ) {
      owner = node.parent.name.getText(file).slice(0, 256);
    }
    ts.forEachChild(node, (child) => visit(child, owner));
  };
  visit(file, "");
  return marks;
}
