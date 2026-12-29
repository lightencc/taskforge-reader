import { describe, expect, it } from "vite-plus/test";
import { formatWikiMarkdown } from "./wikiMarkdown";

const makeOptions = (links: string[]) => ({
  resolvePageLink: (id: string) => {
    links.push(id);
    return `[Page:${id}](#reader-page-${id})`;
  },
  resolveCitation: (citation: string, compact: boolean) => {
    const label = compact ? `\\[${citation}\\]` : `file${citation}.ts:1–9`;
    return `[${label}](#reader-evidence-${citation})`;
  },
});

describe("formatWikiMarkdown", () => {
  it("coalesces repeated citations in a prose paragraph using bracketed [N] for earlier runs and full label last", () => {
    const links: string[] = [];
    const input = [
      "第一句说明入口边界。[^1][^2]第二句展开具体分支。[^1][^2]第三句总结出口。[^1]",
      "",
      "第二段重新展示完整标签。[^1]",
    ].join("\n");
    const output = formatWikiMarkdown(input, makeOptions(links));
    expect(output).toBe(
      [
        "第一句说明入口边界。[\\[1\\]](#reader-evidence-1)[\\[2\\]](#reader-evidence-2)第二句展开具体分支。[\\[1\\]](#reader-evidence-1)[file2.ts:1–9](#reader-evidence-2)第三句总结出口。[file1.ts:1–9](#reader-evidence-1)",
        "",
        "第二段重新展示完整标签。[file1.ts:1–9](#reader-evidence-1)",
      ].join("\n"),
    );
  });

  it("preserves CRLF paragraphs, 4-backtick fences wrapping 3-backtick fences, and indented fences verbatim", () => {
    const links: string[] = [];
    const input = [
      "段落一。[^1]续句。[^1]",
      "",
      "````markdown",
      "```ts",
      "const raw = '[^1] [[ignored]]';",
      "",
      "```",
      "````",
      "",
      "  ```ts",
      "  // indented fence with [^1] and [[also-ignored]]",
      "  ```",
      "",
      "段落二参考 [[overview]]。[^1]",
    ].join("\r\n");
    const output = formatWikiMarkdown(input, makeOptions(links));
    expect(links).toEqual(["overview"]);
    expect(output).toContain("const raw = '[^1] [[ignored]]';");
    expect(output).toContain("// indented fence with [^1] and [[also-ignored]]");
    expect(output).toContain(
      "段落一。[\\[1\\]](#reader-evidence-1)续句。[file1.ts:1–9](#reader-evidence-1)",
    );
    expect(output).toContain(
      "段落二参考 [Page:overview](#reader-page-overview)。[file1.ts:1–9](#reader-evidence-1)",
    );
  });

  it("keeps full citation labels on GFM table rows even when separated from a heading by a single newline", () => {
    const links: string[] = [];
    const input = [
      "### 参数表",
      "| 键 | 说明 |",
      "| --- | --- |",
      "| `a` | 说明一[^1] |",
      "| `b` | 说明二[^1] |",
    ].join("\n");
    const output = formatWikiMarkdown(input, makeOptions(links));
    expect(output).toBe(
      [
        "### 参数表",
        "| 键 | 说明 |",
        "| --- | --- |",
        "| `a` | 说明一[file1.ts:1–9](#reader-evidence-1) |",
        "| `b` | 说明二[file1.ts:1–9](#reader-evidence-1) |",
      ].join("\n"),
    );
  });
});
