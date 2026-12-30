// oxlint-disable effecttsgo/node-builtin-import -- TypeScript module specifiers require POSIX normalization on every host.
import * as NodePath from "node:path";
import { maskLiterals } from "@taskforge-reader/analyzer";
import ts from "typescript";

export interface Mark {
  path: string;
  line: number;
  column: number;
  name: string;
  kind: "definition" | "reference" | "call" | "module" | "type";
  relation: string;
  origin: "typescript-ast" | "tree-sitter" | "graphify";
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

const genericCallKeywords = new Set([
  "if",
  "for",
  "while",
  "switch",
  "case",
  "catch",
  "return",
  "func",
  "function",
  "fun",
  "fn",
  "def",
  "class",
  "struct",
  "enum",
  "interface",
  "type",
  "trait",
  "impl",
  "new",
  "sizeof",
  "typeof",
  "make",
  "len",
  "cap",
  "append",
  "delete",
  "close",
  "panic",
  "recover",
  "copy",
  "print",
  "println",
  "guard",
  "when",
  "match",
  "with",
  "select",
  "defer",
  "go",
  "await",
  "yield",
  "throw",
  "elif",
  "except",
  "assert",
  "super",
  "self",
  "this",
]);

function declarationPattern(language: string): RegExp | null {
  switch (language) {
    case "go":
      return /^\s*(?:(func)\s+(?:\([^)]*\)\s*)?|(type|const|var)\s+)([\p{ID_Start}_][\p{ID_Continue}]*)/u;
    case "python":
      return /^\s*(?:async\s+)?(def|class)\s+([\p{ID_Start}_][\p{ID_Continue}]*)/u;
    case "rust":
      return /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?(fn|struct|enum|trait|type|const|static)\s+([\p{ID_Start}_][\p{ID_Continue}]*)/u;
    case "swift":
      return /^\s*(?:(?:public|private|fileprivate|internal|open|final|static|class|override|mutating|nonmutating|convenience|required|indirect|@[\w.]+(?:\([^)]*\))?)\s+)*(func|class|struct|enum|protocol|actor|typealias)\s+([\p{ID_Start}_][\p{ID_Continue}]*)/u;
    case "kotlin":
      return /^\s*(?:(?:public|private|protected|internal|open|final|abstract|sealed|data|value|enum|inner|inline|suspend|override|operator|infix|tailrec|external|companion|@[\w.]+(?:\([^)]*\))?)\s+)*(fun|class|interface|object|typealias)\s+(?:<[^>]+>\s*)?(?:[\w.<>?]+\.)?([\p{ID_Start}_][\p{ID_Continue}]*)/u;
    case "java":
    case "csharp":
      return /^\s*(?:(?:public|private|protected|internal|static|final|abstract|sealed|virtual|override|async|synchronized|readonly|partial|extern|unsafe)\s+)*(?:(class|interface|enum|record|struct)\s+([\p{ID_Start}_][\p{ID_Continue}]*)|(?:[\w.<>?[\],\s]+?)\s+([\p{ID_Start}_][\p{ID_Continue}]*)\s*\()/u;
    case "c":
    case "cpp":
      return /^\s*(?:(?:static|inline|extern|virtual|constexpr|consteval|explicit|friend|template\s*<[^>]*>)\s+)*(?:(struct|class|enum|namespace)\s+([\p{ID_Start}_][\p{ID_Continue}]*)|(?:[\w:*&<>\s]+?)\s+([\p{ID_Start}_][\p{ID_Continue}]*)\s*\()/u;
    default:
      return null;
  }
}

export function genericSyntaxMarks(path: string, text: string, language: string): Mark[] {
  const pattern = declarationPattern(language);
  if (!pattern) return [];
  const maskedLines = maskLiterals(text).split(/\r\n?|\n/);
  const marks: Mark[] = [];
  const maxMarks = 2000;
  let owner = "";
  let ownerDepth = 0;
  let braceDepth = 0;
  for (let index = 0; index < maskedLines.length && marks.length < maxMarks; index++) {
    const line = maskedLines[index]!;
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = pattern.exec(line);
    if (match) {
      const name = match[3] ?? match[2] ?? "";
      const kindKeyword = match[1] ?? match[2] ?? "declaration";
      if (name && !genericCallKeywords.has(name) && name.length <= 256) {
        const col = line.indexOf(name, match.index) + 1;
        if (col > 0) {
          marks.push({
            path,
            line: index + 1,
            column: col,
            name,
            kind: "definition",
            relation: kindKeyword,
            origin: "tree-sitter",
            confidence: "syntax",
          });
          if (language !== "python" || braceDepth === 0) {
            owner = name;
            ownerDepth = braceDepth;
          }
        }
      }
    } else if (owner) {
      for (const call of line.matchAll(/(?:\.\s*)?([\p{ID_Start}_][\p{ID_Continue}]*)\s*\(/gu)) {
        const name = call[1]!;
        if (genericCallKeywords.has(name) || name.length > 256) continue;
        const offset = call.index + call[0].lastIndexOf(name);
        marks.push({
          path,
          line: index + 1,
          column: offset + 1,
          name,
          kind: "call",
          relation: owner,
          origin: "tree-sitter",
          confidence: "inferred",
        });
        if (marks.length >= maxMarks) break;
      }
    }
    for (const ch of line) {
      if (ch === "{") braceDepth++;
      else if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        if (owner && braceDepth <= ownerDepth) owner = "";
      }
    }
  }
  return marks;
}
