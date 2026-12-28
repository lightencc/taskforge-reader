import { hashNormalizedSnippet, type CodeAnchor } from "@taskforge-reader/core/relocation";
import { describe, expect, it } from "vite-plus/test";
import {
  computeSnippetHash,
  extractSnippetFromContent,
  normalizeSnippet,
  relocateAnchor,
  type RelocationTarget,
  type RelocationResult,
} from "./index.ts";

type Range = readonly [number, number];
function capture(
  content: string,
  range: Range,
  path = "a.ts",
  sym?: string,
  dirtyHash: string | null = null,
) {
  const evidence = extractSnippetFromContent(content, ...range)!;
  return {
    path,
    range,
    ...evidence,
    sym: sym ?? null,
    rev: { commit: "a".repeat(40), dirtyHash },
    snippetHash: computeSnippetHash(
      normalizeSnippet(
        content
          .split(/\r?\n/)
          .slice(range[0] - 1, range[1])
          .join("\n"),
        path,
      ),
    ),
  };
}
const fn = "function sum() {\n  return a + b;\n}";
const edited = fn.replace("a + b", "a - b");
const body = capture(fn, [2, 2]);
const block = capture(fn, [1, 3], "a.ts", "sum");
const bare = capture("work();", [1, 1]);
const old = capture("start();\nwork();\nend();", [2, 2]);
const dirty = capture(fn, [1, 3], "a.ts", "sum", "local-edit");
const rename = (content: string): RelocationTarget => ({
  currentContent: null,
  renamedCandidates: [{ path: "b.ts", content }],
});
const moved = (range: Range, path = "a.ts"): Partial<RelocationResult> => ({
  status: "moved",
  range,
  path,
});
const exact = (range: Range, path = "a.ts"): Partial<RelocationResult> => ({
  status: "exact",
  range,
  path,
  reason: "exact-match",
});
const changed = (
  range: Range,
  currentSnippet: string,
  path = "a.ts",
): Partial<RelocationResult> => ({
  status: "changed",
  range,
  path,
  currentSnippet,
  reason: "symbol-content-changed",
});
const lost = (reason: RelocationResult["reason"]): Partial<RelocationResult> => ({
  status: "lost",
  range: null,
  path: "a.ts",
  reason,
});
type Case = [
  string,
  ReturnType<typeof capture>,
  string | RelocationTarget,
  Partial<RelocationResult>,
];
const cases: Case[] = [
  [
    "quoted example cannot impersonate deleted source",
    bare,
    "const doc = \u0060\nwork();\n\u0060;",
    lost("not-found"),
  ],
  [
    "selected boundary comments move with the code",
    capture("// before\nwork();\n// after", [1, 3]),
    "init();\n// before\nwork();\n// after",
    moved([2, 4]),
  ],
  [
    "comment-only selection preserved at original line",
    capture("// note\nwork();", [1, 1]),
    "// note changed\nwork();",
    exact([1, 1]),
  ],
  ["single-line selection", bare, "work();", exact([1, 1])],
  ["multi-line selection", block, fn, exact([1, 3])],
  ["CRLF checkout", block, fn.replaceAll("\n", "\r\n"), exact([1, 3])],
  ["trailing tabs", body, fn.replace("b;", "b;\t "), exact([2, 2])],
  ["indentation reformat", block, fn.replace("  return", "\t\treturn"), exact([1, 3])],
  ["new line comment", bare, "work(); // now cached", exact([1, 1])],
  [
    "block comment rewritten",
    capture("let x = /*old*/ y;", [1, 1]),
    "let x = /*longer*/ y;",
    exact([1, 1]),
  ],
  ["function moved down", block, "init();\n" + fn, moved([2, 4])],
  [
    "function moved up",
    capture("init();\n" + fn, [2, 4], "a.ts", "sum"),
    fn + "\ninit();",
    moved([1, 3]),
  ],
  ["block moves down between statements", old, "end();\nstart();\nwork();", moved([3, 3])],
  ["block moves up between statements", old, "work();\nstart();\nend();", moved([1, 1])],
  ["two imports inserted above", body, "import 'x';\nimport 'y';\n" + fn, moved([4, 4])],
  ["header deleted", capture("// header\n" + fn, [3, 3]), fn, moved([2, 2])],
  [
    "symbol renamed with identical selected body",
    capture(fn, [2, 2], "a.ts", "sum"),
    "init();\n" + fn.replace("sum", "add"),
    moved([3, 3]),
  ],
  ["function body edited in place", block, edited, changed([1, 3], edited)],
  ["function body edited after shift", block, "init();\n" + edited, changed([2, 4], edited)],
  [
    "two copies with identical context",
    bare,
    "setup();\nwork();\nsetup();\nwork();",
    lost("ambiguous-match"),
  ],
  ["three identical helper blocks", block, [fn, fn, fn].join("\n"), lost("ambiguous-match")],
  [
    "original line occupied by an indistinguishable duplicate",
    bare,
    "work();\nwork();",
    lost("ambiguous-match"),
  ],
  [
    "context identifies second copy",
    old,
    "other();\nwork();\nstop();\npad();\nstart();\nwork();\nend();",
    moved([6, 6]),
  ],
  ["duplicate symbol with distinct bodies", block, edited + "\n" + fn, lost("ambiguous-match")],
  ["exact file rename", block, rename(fn), moved([1, 3], "b.ts")],
  ["renamed and shifted file", block, rename("// header\n" + fn), moved([2, 4], "b.ts")],
  ["renamed and edited function", block, rename(edited), changed([1, 3], edited, "b.ts")],
  [
    "two renamed files contain the selection",
    block,
    {
      currentContent: null,
      renamedCandidates: [
        { path: "b.ts", content: fn },
        { path: "c.ts", content: fn },
      ],
    },
    lost("ambiguous-match"),
  ],
  ["dirty edit above function", dirty, "// draft\n" + fn, moved([2, 4])],
  ["dirty edit inside function", dirty, edited, changed([1, 3], edited)],
  [
    "squashed commit with deleted file",
    block,
    { currentContent: null, commitReachable: false },
    { ...lost("commit-unreachable"), commitUnreachable: true },
  ],
  [
    "squashed commit with unrelated current file",
    bare,
    { currentContent: "other();", commitReachable: false },
    { ...lost("commit-unreachable"), commitUnreachable: true },
  ],
  [
    "squashed commit with surviving content",
    bare,
    { currentContent: "init();\nwork();", commitReachable: false },
    moved([2, 2]),
  ],
  ["truncated file ends above anchor", body, "header", lost("out-of-bounds")],
  [
    "truncated partial range cannot clamp",
    capture("a\nb\nc", [1, 3]),
    "a\nb",
    lost("out-of-bounds"),
  ],
  ["empty file", bare, "", lost("out-of-bounds")],
  ["deleted file", bare, { currentContent: null }, lost("file-missing")],
  [
    "line budget exceeded",
    bare,
    { currentContent: "work();\nx\ny", maxLines: 2 },
    lost("size-limit-exceeded"),
  ],
  [
    "byte budget counts UTF-8",
    bare,
    { currentContent: "work(); // 世界", maxFileBytes: 14 },
    lost("size-limit-exceeded"),
  ],
  [
    "Rust item moved",
    capture("fn tick() {}", [1, 1], "a.rs", "tick"),
    "\nfn tick() {}",
    moved([2, 2], "a.rs"),
  ],
  [
    "Python nested body edited",
    capture("class A:\n  def f(self):\n    pass", [2, 3], "a.py", "A.f"),
    "class A:\n  def f(self):\n    return 2",
    changed([2, 3], "  def f(self):\n    return 2", "a.py"),
  ],
  [
    "PowerShell function moved",
    capture("function Get-Count { 3 }", [1, 1], "a.ps1", "Get-Count"),
    "# header\nfunction Get-Count { 3 }",
    moved([2, 2], "a.ps1"),
  ],
  [
    "inserted comment line expands function span",
    block,
    fn.replace("  return", "  // detail\n  return"),
    moved([1, 4]),
  ],
  [
    "caller-supplied symbol span",
    block,
    {
      currentContent: "unknown declaration\nnew body",
      symbols: [{ name: "sum", qualifiedName: "sum", startLine: 1, endLine: 2, kind: "function" }],
    },
    changed([1, 2], "unknown declaration\nnew body"),
  ],
  [
    "symbol and unique hash identify different functions",
    capture(fn, [2, 2], "a.ts", "sum"),
    edited + "\n" + fn.replace("sum", "copy"),
    lost("ambiguous-match"),
  ],
  [
    "long display snippet retains full-content hash",
    capture("x".repeat(4100), [1, 1]),
    "\n" + "x".repeat(4100),
    moved([2, 2]),
  ],
  [
    "lines after multi-line JS regex with odd backticks relocate exactly",
    capture(
      "const RE =\n  /(^```[\\s\\S]*?^```)|(`([^`\\n]+)`)/gm;\nexport function afterRegex() {\n  return 42;\n}",
      [3, 5],
      "a.tsx",
    ),
    "const RE =\n  /(^```[\\s\\S]*?^```)|(`([^`\\n]+)`)/gm;\nexport function afterRegex() {\n  return 42;\n}",
    exact([3, 5], "a.tsx"),
  ],
];
describe("relocation mutation corpus", () => {
  it("uses context and hash captured by reader-core", () => {
    const anchor: CodeAnchor = {
      type: "code",
      path: "a.ts",
      range: [2, 2],
      rev: { commit: "a".repeat(40), dirtyHash: null },
      snippet: "work();",
      snippetHash: hashNormalizedSnippet("work();", "ts"),
      beforeContext: "start();",
      afterContext: "end();",
    };
    expect(
      relocateAnchor(anchor, { currentContent: "work();\nskip();\nstart();\nwork();\nend();" }),
    ).toMatchObject(moved([4, 4]));
  });
  it.each(cases)("%s", (_name, anchor, file, expected) => {
    expect(
      relocateAnchor(anchor, typeof file === "string" ? { currentContent: file } : file),
    ).toMatchObject(expected);
  });
  it("rejects indistinguishable copies across seeded insertion positions", () => {
    let seed = 71881;
    function next(n: number) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    }
    for (let trial = 0; trial < 256; trial++) {
      const lines = Array.from({ length: 1 + next(30) }, (_, i) => "init" + i + "();");
      const copies = 2 + next(5);
      for (let i = 0; i < copies; i++) lines.splice(next(lines.length + 1), 0, "work();");
      expect(relocateAnchor(bare, { currentContent: lines.join("\n") })).toMatchObject(
        lost("ambiguous-match"),
      );
    }
  });
  it("resolves exact anchor inside duplicate symbol names on same-location/content while rejecting stale relocation", () => {
    const duplicateFile = [
      "export function parse(input: string): string;",
      "export function parse(input: number): number;",
      "export function parse(input: string | number) {",
      '  if (typeof input === "string") return input.trim();',
      "  return input + 1;",
      "}",
    ].join("\n");
    const exactAnchor = capture(duplicateFile, [3, 6], "parse.ts", "parse");
    expect(relocateAnchor(exactAnchor, { currentContent: duplicateFile })).toMatchObject({
      status: "exact",
      path: "parse.ts",
      range: [3, 6],
      reason: "exact-match",
      matchedSym: "parse",
    });

    // Changed revision where the body shifted down: duplicate symbol name must stay conservative.
    const shiftedFile = "// inserted header\n" + duplicateFile;
    expect(relocateAnchor(exactAnchor, { currentContent: shiftedFile })).toMatchObject({
      status: "lost",
      path: "parse.ts",
      range: null,
      reason: "ambiguous-match",
    });

    // Changed revision where the body was edited in place: duplicate symbol name must stay conservative.
    const editedFile = duplicateFile.replace("return input + 1;", "return input + 2;");
    expect(relocateAnchor(exactAnchor, { currentContent: editedFile })).toMatchObject({
      status: "lost",
      path: "parse.ts",
      range: null,
      reason: "ambiguous-match",
    });
  });
});
