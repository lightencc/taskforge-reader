import { ComposerContextId, type ComposerContextRecord } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { projectComposerContextForProvider } from "./composerContextReferences.ts";

describe("readerCodemapPrompt", () => {
  it("requests a tour only for a bound Codemap action, outside the quoted context", () => {
    const text = "Why? [Map](t3-context://v1/reader-codemap/ctx_map)";
    const record: ComposerContextRecord = {
      kind: "reader-codemap",
      version: 1,
      contextId: ComposerContextId.make("ctx_map"),
      label: "Map",
      payload: {},
    };
    const prompt = projectComposerContextForProvider({ text, records: [record] });
    expect(prompt).toContain("call reader_start_tour");
    expect(prompt.indexOf("call reader_start_tour")).toBeLessThan(
      prompt.indexOf("<", prompt.indexOf("Why?")),
    );
    expect(projectComposerContextForProvider({ text, records: [] })).not.toContain(
      "reader_start_tour",
    );
  });
});
