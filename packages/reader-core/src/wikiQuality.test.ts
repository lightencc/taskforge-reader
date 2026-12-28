import { expect, it } from "vite-plus/test";
import type { WikiPageDraft, WikiQualityRule, WikiQualityOptions } from "./index.ts";
import { checkWikiQuality } from "./index.ts";
const sentence = "系统管理任务".repeat(120) + "。[^1]";
const overview: WikiPageDraft = {
  id: "overview",
  kind: "overview",
  title: "总览",
  summary: "系统管理任务",
  layer: "L0",
  schemaVersion: 1,
  aliases: [],
  status: "draft",
  provenance: {
    author: "ai",
    model: "neon",
    atRevision: { commit: "a".repeat(40), dirtyHash: null },
  },
  refs: {},
  relevantFiles: ["task.ts"],
  anchors: [{ type: "doc", path: "README.md", section: "概要" }],
  body: sentence + "\n[[engine]]",
};
const modulePage: WikiPageDraft = {
  ...overview,
  id: "core",
  aliases: ["engine"],
  title: "内核",
  kind: "module",
  layer: "L2",
  body: sentence + "\n[[overview]]",
};
const options: WikiQualityOptions = {
  requiredLayers: ["L2"],
  requiredSections: ["core"],
  resolutions: { overview: ["exact"], core: ["moved"] },
  modules: ["ui", "core"],
};
const diagram =
  "\n\n" +
  String.fromCharCode(96).repeat(3) +
  "mermaid\n%% title: 组件\n%% legend: 调用\n%% source: task.ts:1-2\nflowchart LR\nui --> core\n" +
  String.fromCharCode(96).repeat(3);
it("passes all automatic rules for a cited Chinese wiki with aliases and diagram", () => {
  const report = checkWikiQuality(
    [{ ...overview, body: "## 系统概览\n\n" + overview.body + diagram }, modulePage],
    options,
  );
  expect(report.violations).toEqual([]);
  expect(report.rules.every((r) => r.passed)).toBe(true);
});
const mutations: readonly [WikiQualityRule, Partial<WikiPageDraft>][] = [
  ["Q1", { title: "" }],
  ["Q1", { parentId: "core" }],
  ["Q1", { relevantFiles: [] }],
  ["Q2", { body: "事实一。事实二。[^1]" }],
  ["Q2", { body: "| 状态 | 动作 |\n| --- | --- |\n| 等待 | 请求作业。 |" }],
  ["Q3", { body: "事实。[^9]" }],
  [
    "Q3",
    {
      anchors: [
        {
          type: "code",
          path: "a",
          range: [1, 201],
          snippetHash: "x",
          snippet: "",
          rev: { commit: "a", dirtyHash: null },
        },
      ],
    },
  ],
  ["Q5", { body: "[[missing]]" }],
  ["Q5", { body: "[[overview]]" }],
  ["Q6_auto", { body: diagram.replace("legend", "other") }],
  ["Q6_auto", { body: diagram.replace("ui -->", "alien -->") }],
  ["Q7", { body: "## 空白\n\n## 下一节\n正文" }],
  ["Q7", { body: "重复\n\n重复" }],
  ["Q7", { body: "NaN-NaN TODO" }],
  ["Q8", { body: "太短了。[^1]" }],
  ["Q10_auto", { body: "This is an English paragraph." }],
];
it.each(mutations)("reports %s for %j", (rule, change) => {
  const result = checkWikiQuality(
    [
      { ...overview, ...change },
      rule === "Q1" && change.parentId ? { ...modulePage, parentId: "overview" } : modulePage,
    ],
    options,
  );
  expect(result.rules.find((r) => r.rule === rule)?.passed).toBe(false);
  expect(result.violations.some((v) => v.rule === rule)).toBe(true);
});
it("rejects lost and unchecked citations, and accepts exactly 95 percent coverage", () => {
  expect(
    checkWikiQuality([overview], { resolutions: { overview: ["lost"] } }).violations.some(
      (v) => v.rule === "Q3",
    ),
  ).toBe(true);
  expect(checkWikiQuality([overview]).violations.some((v) => v.rule === "Q3")).toBe(true);
  const page = { ...overview, body: "事实。[^1]".repeat(19) + "无引用。" };
  expect(checkWikiQuality([page], options).violations.some((v) => v.rule === "Q2")).toBe(false);
});
it("counts the citation after a quoted message without merging the next claim", () => {
  const cited = "检查器返回“当前工位尚未配置发行公钥。”。[^1]";
  const missing = (body: string) =>
    checkWikiQuality([{ ...overview, body }], options).violations.filter((v) => v.rule === "Q2");
  expect(missing(cited)).toHaveLength(0);
  expect(missing(cited + "用户重新检查。")).toHaveLength(1);
});
it("checks a structured table row against the evidence attached to the whole row", () => {
  const body = "| 状态 | 动作 |\n| --- | --- |\n| 等待 | 请求作业。没有作业时稍后重试。[^1] |";
  const report = checkWikiQuality([{ ...overview, body }], options);
  expect(report.violations.filter((v) => v.rule === "Q2")).toEqual([]);
});
