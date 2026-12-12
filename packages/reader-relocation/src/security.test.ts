import { expect, it } from "vite-plus/test";
import { isPathWithinWorkspace, isValidRevisionRef } from "./index.ts";
it.each([
  ["/repo", "src/main.ts", true],
  ["/repo", "/repo/./src", true],
  ["/repo", "/repo2/main", false],
  ["/repo", "/repo\\sibling/main", false],
  ["/repo", "./../other", false],
  ["/repo", "src\\..\\other", false],
  ["/repo", "src\0x", false],
  ["C:\\Repo", "c:/repo/Src/a.ts", true],
  ["C:\\Repo", "D:/Repo/a.ts", false],
  ["C:\\repo", "C:relative", false],
  ["C:\\repo", "C:\\repo\\.. \\secret", false],
  ["C:\\repo", "C:\\repo\\aux.txt", false],
  ["\\\\server\\share", "\\\\server\\share\\dir", true],
  ["\\\\server\\share", "\\\\other\\share\\dir", false],
] as const)("checks %s and %s", (root, path, valid) =>
  expect(isPathWithinWorkspace(root, path)).toBe(valid),
);
it.each([
  ["AB".repeat(20), true],
  ["refs/reader/keep/" + "a".repeat(40), true],
  ["refs/t3/orchestration-v2/checkpoints/abc/ordinal/2", true],
  ["HEAD", false],
  ["--upload-pack", false],
  ["refs/heads/main", false],
  ["a".repeat(40) + "\n", false],
  ...["", "a//b", "../../heads/main", "a;echo", "a|cat", "a.lock", "a$(echo)"].map(
    (s) => ["refs/t3/orchestration-v2/checkpoints/" + s, false] as const,
  ),
] as const)("checks ref %s", (value, valid) => expect(isValidRevisionRef(value)).toBe(valid));
