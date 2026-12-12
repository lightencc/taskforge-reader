export type PermissionMode = "read-only" | "workspace-write" | "full-access";
interface InputSchema {
  type?: string | string[];
  const?: unknown;
  enum?: string[];
  anyOf?: InputSchema[];
  items?: InputSchema;
  properties?: Record<string, InputSchema>;
  required?: string[];
  additionalProperties?: boolean | InputSchema;
  minItems?: number;
  maxItems?: number;
}
export function acceptsInput(schema: InputSchema, value: unknown): boolean {
  if (schema.anyOf) return schema.anyOf.some((option) => acceptsInput(option, value));
  if (Object.hasOwn(schema, "const")) return schema.const === value;
  if (schema.enum) return typeof value === "string" && schema.enum.includes(value);
  const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  if (Array.isArray(schema.type)) return schema.type.includes(type);
  if (schema.type === "integer") return Number.isSafeInteger(value);
  if (schema.type && type !== schema.type) return false;
  if (Array.isArray(value) && schema.items) {
    const items = schema.items;
    return (
      value.length >= (schema.minItems ?? 0) &&
      value.length <= (schema.maxItems ?? Infinity) &&
      value.every((v) => acceptsInput(items, v))
    );
  }
  if (schema.type === "object" && value !== null && typeof value === "object") {
    if (schema.required?.some((k) => !Object.hasOwn(value, k))) return false;
    return Object.entries(value).every(([k, v]) => {
      if (schema.properties && Object.hasOwn(schema.properties, k))
        return acceptsInput(schema.properties[k]!, v);
      const extra = schema.additionalProperties;
      return typeof extra === "object" ? acceptsInput(extra, v) : extra !== false;
    });
  }
  return true;
}
const text = { type: "string" };
const number = { type: "integer" };
const flag = { type: "boolean" };
const object = { type: "object" };
const array = (items: InputSchema) => ({ type: "array", items });
const fields = (properties: Record<string, InputSchema>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const rev = {
  anyOf: [text, fields({ commit: text, dirtyHash: { type: ["string", "null"] } }, ["commit"])],
};
const anchor = fields(
  {
    type: { const: "code" },
    path: text,
    range: { ...array(number), minItems: 2, maxItems: 2 },
    rev,
    sym: text,
    snippetHash: text,
    snippet: text,
    nodeId: text,
  },
  ["path", "range"],
);
const evidence = {
  anyOf: [
    anchor,
    fields({ type: { const: "doc" }, path: text, section: text }, ["type", "path", "section"]),
    fields({ type: { const: "external" }, url: text }, ["type", "url"]),
  ],
};
function tool(
  name: string,
  description: string,
  inputSchema: InputSchema,
  readOnlyHint: boolean,
  idempotentHint: boolean,
) {
  return {
    name,
    description,
    inputSchema,
    annotations: { readOnlyHint, destructiveHint: false, idempotentHint },
  };
}
export function readerTools(mode: PermissionMode) {
  return [
    tool(
      "reader_get_model",
      "Read confirmed model nodes. Use the returned cursor for the next page.",
      fields({
        layer: text,
        nodeId: text,
        query: text,
        includeDrafts: flag,
        cursor: text,
        limit: number,
        maxBytes: number,
      }),
      true,
      true,
    ),
    tool(
      "reader_check_anchors",
      "Resolve code anchors. Registration requires write permission.",
      fields({ anchors: array(anchor), register: mode === "read-only" ? { const: false } : flag }, [
        "anchors",
      ]),
      mode === "read-only",
      true,
    ),
    tool(
      "reader_propose_update",
      "Store a pending JSON Patch proposal for human review.",
      fields(
        {
          targetNodeId: text,
          patch: array(
            fields(
              {
                op: { enum: ["add", "replace", "remove", "copy", "move", "test"] },
                path: text,
                from: text,
                value: {},
              },
              ["op", "path"],
            ),
          ),
          rationale: text,
          evidence: array(evidence),
          proposedBy: fields({ thread: text, model: text, branch: text, rev: text }, [
            "thread",
            "model",
            "branch",
            "rev",
          ]),
        },
        ["patch", "rationale", "evidence", "proposedBy"],
      ),
      false,
      false,
    ),
    tool(
      "reader_get_job",
      "Read a job snapshot by id or the latest job for a project.",
      fields({ jobId: text, projectId: text }),
      true,
      true,
    ),
    tool(
      "reader_submit_wiki_draft",
      "Validate draft pages and save their quality reports for revision.",
      fields(
        {
          pages: array({
            type: "object",
            properties: {
              id: text,
              status: { const: "draft" },
              aliases: array(text),
              body: text,
              anchors: array(object),
              title: text,
              summary: text,
              kind: text,
              layer: text,
              provenance: object,
              refs: object,
              relevantFiles: array(text),
            },
            required: ["id", "status", "body", "anchors", "aliases"],
          }),
          glossary: { type: "object", additionalProperties: text },
          moduleIds: array(text),
          knownSymbols: array(text),
        },
        ["pages"],
      ),
      false,
      false,
    ),
  ];
}
