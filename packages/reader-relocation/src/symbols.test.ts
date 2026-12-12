import { expect, it } from "vite-plus/test";
import { extractSymbols, findEnclosingSymbol } from "./index.ts";
it.each([
  ["x.tsx", "export class C {\n  go() {\n    return '}'; // {\n  }\n}", "C.go", 2, 4],
  ["x.ts", "export const render = () => {\n  return 1;\n};", "render", 1, 3],
  ["x.rs", "impl Model {\n pub fn build() {\n }\n}", "Model.build", 2, 3],
  ["x.rs", "pub trait Read {\n fn get();\n}", "Read", 1, 3],
  ["x.go", "type Store struct {\n value int\n}", "Store", 1, 3],
  ["x.go", "func (s Store) Read() int {\n return 1\n}", "Read", 1, 3],
  ["x.py", "class A:\n  def run(self):\n    return 1\n\n  def stop(self): pass", "A.run", 2, 3],
  ["x.ps1", "function Get-Item {\n '}'\n}", "Get-Item", 1, 3],
] as const)("extracts %s %s", (path, content, name, start, end) => {
  const spans = extractSymbols(content, path);
  expect(findEnclosingSymbol(spans, start, end)).toMatchObject({
    qualifiedName: name,
    startLine: start,
    endLine: end,
  });
});
it("ignores declarations in multiline comments and strings", () => {
  expect(
    extractSymbols(
      "/*\nfunction fake() {}\n*/\nconst doc = \u0060\nclass Fake {}\n\u0060;",
      "a.ts",
    ),
  ).toEqual([]);
});
