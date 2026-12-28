import { expect, it } from "vite-plus/test";
import { resolveCodeAnchor, hashNormalizedSnippet } from "./index.ts";
import type {
  AnchorResolveContext,
  CodeAnchor,
  LineRange,
  AnchorStatus,
  SymbolSpan,
} from "./index.ts";

const line = "return task.id;";
const original: CodeAnchor = {
  type: "code",
  path: "task.ts",
  range: [2, 2],
  rev: { commit: "a".repeat(40), dirtyHash: null },
  snippet: line,
  snippetHash: hashNormalizedSnippet(line, "ts"),
};
const symbol = (
  startLine: number,
  endLine: number,
  name = "create",
  qualifiedName = "Task.create",
): SymbolSpan => ({ name, qualifiedName, kind: "method", startLine, endLine });
interface Mutation {
  name: string;
  content: string | null;
  anchor?: Partial<CodeAnchor>;
  context?: Partial<AnchorResolveContext>;
  status: AnchorStatus;
  range?: LineRange;
}
const cases: Mutation[] = [
  {
    name: "code after a nested template containing escaped Markdown delimiters",
    content: 'const keys = `Keys ${items.map(k => `\\`${k}\\``).join(",")}`;\n' + line,
    status: "exact",
    range: [2, 2],
  },
  {
    name: "Markdown paragraph after a fenced example and unmatched backtick",
    content: "```sh\nrun\n```\n`example\n确认完成。\n`next`",
    anchor: {
      path: "notes.md",
      range: [5, 5],
      snippet: "确认完成。",
      snippetHash: hashNormalizedSnippet("确认完成。", "md"),
    },
    status: "exact",
    range: [5, 5],
  },
  {
    name: "reflowed duplicate outside symbol",
    content: "begin\nother\nreturn\ntask.id;\n" + line,
    status: "lost",
  },
  {
    name: "only reflowed match",
    content: "begin\nother\nreturn\ntask.id;",
    status: "moved",
    range: [3, 4],
  },
  { name: "old fragment is inside block comment", content: "/*\n" + line + "\n*/", status: "lost" },
  {
    name: "old fragment is inside multiline literal",
    content:
      "const example = " + String.fromCharCode(96) + "\n" + line + "\n" + String.fromCharCode(96),
    status: "lost",
  },
  {
    name: "display snippet truncated",
    content: line,
    anchor: { snippet: "ret" },
    status: "moved",
    range: [1, 1],
  },
  { name: "original", content: "begin\n" + line, status: "exact", range: [2, 2] },
  { name: "leading tabs", content: "begin\n\t" + line, status: "exact", range: [2, 2] },
  { name: "trailing spaces", content: "begin\n" + line + "   ", status: "exact", range: [2, 2] },
  {
    name: "CRLF checkout",
    content: "begin\r\n" + line + "\r\nend",
    status: "exact",
    range: [2, 2],
  },
  {
    name: "line comment edit",
    content: "begin\n" + line + " // edited",
    status: "exact",
    range: [2, 2],
  },
  {
    name: "block comment inserted",
    content: "begin\nreturn /* edited */ task.id;",
    status: "exact",
    range: [2, 2],
  },
  {
    name: "multiple spaces between tokens",
    content: "begin\nreturn    task.id;",
    status: "exact",
    range: [2, 2],
  },
  {
    name: "uncommitted surrounding edit",
    content: "edited\n" + line,
    anchor: { rev: { ...original.rev, dirtyHash: "dirty" } },
    status: "exact",
    range: [2, 2],
  },
  { name: "dirty identifier edit", content: "begin\nreturn task.key;", status: "lost" },
  { name: "function moved up", content: line + "\nend", status: "moved", range: [1, 1] },
  { name: "function moved down", content: "begin\nother\n" + line, status: "moved", range: [3, 3] },
  {
    name: "old range beyond EOF",
    content: line,
    anchor: { range: [99, 99] },
    status: "moved",
    range: [1, 1],
  },
  {
    name: "file renamed",
    content: "begin\n" + line,
    context: { resolvedPath: "new.ts" },
    status: "moved",
    range: [2, 2],
  },
  {
    name: "file renamed and shortened",
    content: line,
    context: { resolvedPath: "new.ts" },
    status: "moved",
    range: [1, 1],
  },
  { name: "file deleted", content: null, status: "lost" },
  { name: "empty replacement", content: "", status: "lost" },
  {
    name: "squash removed pinned revision",
    content: "begin\n" + line,
    context: { revisionReachable: false },
    status: "lost",
  },
  { name: "duplicate before and after", content: line + "\nother\n" + line, status: "lost" },
  {
    name: "duplicate after formatting",
    content: line + "\nother\nreturn  task.id;",
    status: "lost",
  },
  {
    name: "duplicate after comment edit",
    content: line + "\nother\n" + line + " // copy",
    status: "lost",
  },
  {
    name: "context selects second copy",
    content: line + "\nmarker\n" + line,
    anchor: { beforeContext: "marker" },
    status: "moved",
    range: [3, 3],
  },
  {
    name: "following context selects first copy",
    content: line + "\nmarker\n" + line,
    anchor: { afterContext: "marker" },
    status: "moved",
    range: [1, 1],
  },
  {
    name: "duplicate context",
    content: "start\nmarker\n" + line + "\nmarker\n" + line,
    anchor: { beforeContext: "marker" },
    status: "lost",
  },
  {
    name: "obsolete context",
    content: line + "\nmarker\n" + line,
    anchor: { beforeContext: "obsolete" },
    status: "lost",
  },
  {
    name: "conflicting contexts",
    content: line + "\nmarker\n" + line,
    anchor: { beforeContext: "marker", afterContext: "marker" },
    status: "lost",
  },
  {
    name: "unique symbol moved",
    content: line,
    anchor: { sym: "create" },
    context: { symbols: [symbol(1, 1)] },
    status: "moved",
    range: [1, 1],
  },
  {
    name: "symbol subtree selects duplicate",
    content: line + "\nother\nfunction create(){\n" + line + "\n}",
    anchor: { sym: "Task.create" },
    context: { symbols: [symbol(3, 5)] },
    status: "moved",
    range: [4, 4],
  },
  {
    name: "duplicate inside same symbol",
    content: line + "\nother\n" + line,
    anchor: { sym: "create" },
    context: { symbols: [symbol(1, 3)] },
    status: "lost",
  },
  {
    name: "ambiguous unqualified symbol",
    content: line + "\nother\n" + line,
    anchor: { sym: "create" },
    context: { symbols: [symbol(1, 1), symbol(3, 3, "create", "Other.create")] },
    status: "lost",
  },
  {
    name: "qualified symbol distinguishes owners",
    content: line + "\nother\n" + line,
    anchor: { sym: "Other.create" },
    context: { symbols: [symbol(1, 1), symbol(3, 3, "create", "Other.create")] },
    status: "moved",
    range: [3, 3],
  },
  {
    name: "unique symbol rewritten",
    content: "return newTask.id;",
    anchor: { sym: "create" },
    context: { symbols: [symbol(1, 1)] },
    status: "changed",
    range: [1, 1],
  },
  {
    name: "changed symbol with clone elsewhere",
    content: "return newTask.id;\nother\n" + line,
    anchor: { sym: "create" },
    context: { symbols: [symbol(1, 1)] },
    status: "changed",
    range: [1, 1],
  },
  {
    name: "function renamed with unchanged selection",
    content: line,
    anchor: { sym: "create" },
    context: { symbols: [symbol(1, 1, "make", "Task.make")] },
    status: "moved",
    range: [1, 1],
  },
  {
    name: "symbol index out of bounds",
    content: line,
    anchor: { sym: "create" },
    context: { symbols: [symbol(1, 4)] },
    status: "lost",
  },
  { name: "fractional line", content: line, anchor: { range: [1.5, 2] }, status: "lost" },
  { name: "reversed range", content: line, anchor: { range: [2, 1] }, status: "lost" },
  { name: "zero-based range", content: line, anchor: { range: [0, 0] }, status: "lost" },
  {
    name: "renamed file with duplicates including old position",
    content: line + "\n" + line,
    context: { resolvedPath: "new.ts" },
    status: "lost",
  },
  {
    name: "multiline block moved",
    content: "head\nhead\nhead\nrun();\nend();",
    anchor: {
      range: [1, 2],
      snippet: "run();\nend();",
      snippetHash: hashNormalizedSnippet("run();\nend();", "ts"),
    },
    status: "moved",
    range: [4, 5],
  },
];
it.each(cases)("$name", ({ anchor, content, context, status, range }) => {
  const a = { ...original, ...anchor };
  const r = resolveCodeAnchor(a, { content, ...context });
  expect([r.status, r.resolvedRange, r.resolvedPath]).toEqual([
    status,
    range ?? null,
    status === "lost" ? null : (context?.resolvedPath ?? a.path),
  ]);
  if (status === "lost") expect(r.snippetFallback).toBe(a.snippet);
});
it("never selects among indistinguishable copies at any offset", () => {
  for (let offset = 2; offset <= 8; offset++)
    for (let copies = 2; copies <= 9; copies++) {
      const content = [
        ...Array<string>(offset).fill("prefix"),
        ...Array<string>(copies).fill(line),
      ].join("\n");
      expect(resolveCodeAnchor(original, { content }).status).toBe("lost");
    }
});
