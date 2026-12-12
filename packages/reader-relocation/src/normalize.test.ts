import { expect, it } from "vite-plus/test";
import { computeSnippetHash, normalizeSnippet, extractSnippetFromContent } from "./index.ts";
it.each([
  ["ts", '  load("http://x/*id*/"); // comment\n', 'load("http://x/*id*/");'],
  ["cpp", "int /* old\ncomment */ x;", "int x;"],
  ["py", "path = '#value' # note", "path = '#value'"],
  ["ps1", "Get-X <# multi\nline #> -Flag # note", "Get-X -Flag"],
  ["yaml", "name: '#label' # comment", "name: '#label'"],
  ["sh", "echo 'a  b' # note", "echo 'a  b'"],
  ["txt", "a // b", "a // b"],
])("normalizes %s", (lang, input, expected) =>
  expect(normalizeSnippet(input, lang)).toBe(expected),
);
it("keeps identifier changes observable", () =>
  expect(normalizeSnippet("newName();", "ts")).not.toBe(normalizeSnippet("oldName();", "ts")));
it("does not let JS/TS regex literals with backticks or comments leak into subsequent lines", () => {
  const source = [
    "const TOKEN_PATTERN =",
    "  /(^```[\\s\\S]*?^```)|(`([^`\\n]+)`)/gm;",
    "export function nextLine() {",
    "  return 1;",
    "}",
  ].join("\n");
  const normalized = normalizeSnippet(source, "src/chatMarkdownCodeRef.tsx");
  expect(normalized).toContain("export function nextLine()");
  const divSource = "const x = a / b / c;\nconst y = <div>a</div><div>b</div>;\n";
  expect(normalizeSnippet(divSource, "src/app.tsx")).toContain("<div>a</div><div>b</div>;");
});
it.each([
  ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
  [
    "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
  ],
])("matches SHA-256 vector %s", (input, digest) =>
  expect(computeSnippetHash(input)).toBe("sha256:" + digest),
);
it("extracts a bounded display snippet with adjacent lines", () =>
  expect(extractSnippetFromContent("a\r\nb\r\nlong\r\nd\r\ne", 3, 3, 2)).toEqual({
    snippet: "lo",
    contextBefore: "a\nb",
    contextAfter: "d\ne",
  }));
it.each([
  [0, 1],
  [1, 3],
  [2, 1],
  [1, 1.5],
])("rejects invalid inclusive range %i..%i", (a, b) =>
  expect(extractSnippetFromContent("a\nb", a, b)).toBeNull(),
);
