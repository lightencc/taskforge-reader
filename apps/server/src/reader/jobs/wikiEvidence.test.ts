import { describe, expect, it } from "vite-plus/test";
import { gatherEvidence } from "./wikiEvidence.ts";

describe("wikiEvidence redaction boundary", () => {
  it("never rejoins adjacent windows across a redacted sensitive line", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `plain line ${i + 1}`);
    lines[39] = "alpha_keyword section start";
    lines[50] = "api_key=DEMO_REDACTION_MARKER_ONLY";
    lines[59] = "beta_keyword section end";
    const content = lines.join("\n");

    const catalog = {
      checkScope: () => {},
      paths: ["demo.md"],
      read: (path: string) => (path === "demo.md" ? content : ""),
      symbolsOf: () => [],
      imports: [],
      index: { repository: "demo", docs: [], files: ["demo.md"] },
    };

    const result = gatherEvidence(
      catalog,
      {
        key: "demo",
        title: "Demo",
        parent: "",
        kind: "overview",
        goal: "Test redaction window boundary",
        files: ["demo.md"],
        keywords: ["alpha_keyword", "beta_keyword"],
      },
      { commit: "a".repeat(40), dirtyHash: null },
      {},
    );

    expect(result.sources.length).toBeGreaterThanOrEqual(2);
    for (const source of result.sources) {
      expect(source.excerpt).not.toContain("DEMO_REDACTION_MARKER_ONLY");
    }
    for (const anchor of result.anchors) {
      expect(anchor.snippet).not.toContain("DEMO_REDACTION_MARKER_ONLY");
      expect(anchor.range[0] > 51 || anchor.range[1] < 51).toBe(true);
    }
    expect(result.sources.some((s) => s.excerpt.includes("alpha_keyword"))).toBe(true);
    expect(result.sources.some((s) => s.excerpt.includes("beta_keyword"))).toBe(true);
  });

  it("never bridges a two-line gap containing a sensitive line", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `plain line ${i + 1}`);
    lines[39] = "alpha_keyword section start";
    lines[50] = "token=DEMO_TOKEN_MARKER_1";
    lines[51] = "password=DEMO_PASSWORD_MARKER_2";
    lines[59] = "beta_keyword section end";
    const content = lines.join("\n");

    const catalog = {
      checkScope: () => {},
      paths: ["demo.md"],
      read: (path: string) => (path === "demo.md" ? content : ""),
      symbolsOf: () => [],
      imports: [],
      index: { repository: "demo", docs: [], files: ["demo.md"] },
    };

    const result = gatherEvidence(
      catalog,
      {
        key: "demo",
        title: "Demo",
        parent: "",
        kind: "overview",
        goal: "Test two-line redaction gap",
        files: ["demo.md"],
        keywords: ["alpha_keyword", "beta_keyword"],
      },
      { commit: "a".repeat(40), dirtyHash: null },
      {},
    );

    for (const source of result.sources) {
      expect(source.excerpt).not.toContain("DEMO_TOKEN_MARKER_1");
      expect(source.excerpt).not.toContain("DEMO_PASSWORD_MARKER_2");
    }
    for (const anchor of result.anchors) {
      expect(anchor.snippet).not.toContain("DEMO_TOKEN_MARKER_1");
      expect(anchor.snippet).not.toContain("DEMO_PASSWORD_MARKER_2");
    }
  });
});
