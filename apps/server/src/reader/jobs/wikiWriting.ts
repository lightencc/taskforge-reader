import * as Schema from "effect/Schema";
import type { WikiModelTier } from "@taskforge-reader/core";
import { toJsonSchemaObject } from "@t3tools/provider-core/server/textGenerationUtils";
import framework from "../../../../../.agents/skills/reader-wiki/references/framework.json" with { type: "json" };

const strings = Schema.Array(Schema.String);
const sources = Schema.Array(Schema.Int);
const fact = Schema.Struct({ sources, text: Schema.String });
const topic = Schema.Struct({
  key: Schema.String,
  parent: Schema.String,
  title: Schema.String,
  kind: Schema.Literals([
    "overview",
    "tour",
    "intent",
    "architecture",
    "module",
    "flow",
    "entity",
    "state-machine",
  ]),
  goal: Schema.String,
  files: strings,
  keywords: strings,
});
const diagramGroup = Schema.Struct({
  title: Schema.String,
  nodes: Schema.Array(Schema.Int),
});
const diagram = Schema.Struct({
  type: Schema.Literals(["flowchart", "sequence", "state", "er"]),
  title: Schema.String,
  legend: Schema.String,
  caption: Schema.String,
  nodes: strings,
  groups: Schema.Array(diagramGroup),
  edges: Schema.Array(
    Schema.Struct({
      sources,
      from: Schema.Int,
      to: Schema.Int,
      label: Schema.String,
      style: Schema.Literals(["solid", "dashed"]),
    }),
  ),
});
const codeSnippet = Schema.Struct({
  sources,
  lang: Schema.String,
  title: Schema.String,
  content: Schema.String,
});
export const wikiSchemas = {
  plan: Schema.Struct({ system: Schema.String, glossary: strings, pages: Schema.Array(topic) }),
  article: Schema.Struct({
    summary: Schema.String,
    sections: Schema.Array(
      Schema.Struct({
        heading: Schema.String,
        paragraphs: Schema.Array(Schema.Array(fact)),
        steps: Schema.Array(fact),
        table: Schema.NullOr(
          Schema.Struct({
            headers: strings,
            rows: Schema.Array(Schema.Struct({ sources, cells: strings })),
          }),
        ),
        code: Schema.NullOr(codeSnippet),
        diagram: Schema.NullOr(diagram),
      }),
    ),
    related: Schema.Array(Schema.Struct({ key: Schema.String, reason: Schema.String })),
  }),
  audit: Schema.Struct({
    issues: Schema.Array(Schema.Struct({ key: Schema.String, reason: Schema.String })),
  }),
};
export type WikiPlan = typeof wikiSchemas.plan.Type;
export type Topic = typeof topic.Type;
export type Article = typeof wikiSchemas.article.Type;
export type WikiRequest = { task: keyof typeof wikiSchemas; tier: WikiModelTier; prompt: string };
export type WriteWiki = (request: WikiRequest) => Promise<unknown>;

export function wikiRequest(
  task: WikiRequest["task"],
  tier: WikiModelTier,
  data: unknown,
  chapter = false,
): WikiRequest {
  return {
    task,
    tier,
    prompt: [
      ...framework.common,
      ...framework[task],
      ...(chapter ? framework.chapter : []),
      "输出结构",
      JSON.stringify(toJsonSchemaObject(wikiSchemas[task])),
      "输入材料",
      JSON.stringify(data),
    ].join("\n"),
  };
}
