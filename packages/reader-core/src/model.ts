import { parse, stringify } from "yaml";
import { validateJsonPatch } from "./jsonPatch.ts";
import type { CorrectionRecord } from "./types.ts";
import { validateRepoRelativePath } from "./security.ts";

export function parseReaderYaml(text: string): unknown {
  return parse(text, { maxAliasCount: 0 });
}
export function stringifyReaderYaml(value: unknown): string {
  return stringify(value, { lineWidth: 0, blockQuote: "literal" });
}
export function parseCorrectionsJsonl(text: string): CorrectionRecord[] {
  return mergeCorrections(
    text
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((line, i) => {
        const r = JSON.parse(line);
        if (
          !r ||
          !["id", "author", "nodeId", "createdAt"].every((k) => typeof r[k] === "string" && r[k]) ||
          !validateJsonPatch(r.patch)
        )
          throw new TypeError("Invalid correction on record " + (i + 1));
        return r as CorrectionRecord;
      }),
  );
}
export function mergeCorrections(
  ...groups: ReadonlyArray<readonly CorrectionRecord[]>
): CorrectionRecord[] {
  const rows = new Map<string, CorrectionRecord>();
  for (const group of groups) for (const row of group) if (!rows.has(row.id)) rows.set(row.id, row);
  return [...rows.values()];
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function strings(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((element) => typeof element === "string" && element.trim())
  );
}
export function validateReaderModel(nodes: readonly unknown[], config?: unknown) {
  const errors: string[] = [];
  const names = new Set<string>();
  const references: { id: string; ref: string }[] = [];
  if (config !== undefined && (!record(config) || config.schemaVersion !== 1))
    errors.push("Unsupported config schemaVersion");
  for (const node of nodes) {
    if (!record(node) || typeof node.id !== "string" || !node.id.trim()) {
      errors.push("Missing node id");
      continue;
    }
    const id = node.id;
    if (node.schemaVersion !== 1) errors.push(id + ": unsupported schemaVersion");
    if (!strings(node.aliases)) errors.push(id + ": invalid aliases");
    for (const name of [id, ...(strings(node.aliases) ? node.aliases : [])]) {
      if (names.has(name)) errors.push(id + ": duplicate id or alias " + name);
      names.add(name);
    }
    if (!record(node.refs)) errors.push(id + ": invalid refs");
    else
      for (const group of Object.values(node.refs)) {
        if (!strings(group)) errors.push(id + ": invalid reference list");
        else for (const ref of group) references.push({ id, ref });
      }
    if (typeof node.parentId === "string") references.push({ id, ref: node.parentId });
    if (!Array.isArray(node.anchors)) {
      errors.push(id + ": invalid anchors");
      continue;
    }
    for (const anchor of node.anchors) {
      if (!record(anchor) || !["code", "doc", "external"].includes(String(anchor.type))) {
        errors.push(id + ": invalid anchor type");
        continue;
      }
      if (
        anchor.type !== "external" &&
        (typeof anchor.path !== "string" || !validateRepoRelativePath(anchor.path).ok)
      )
        errors.push(id + ": unsafe anchor path");
      if (anchor.type === "code") {
        const range = anchor.range;
        if (
          !Array.isArray(range) ||
          range.length !== 2 ||
          !range.every(Number.isSafeInteger) ||
          range[0] < 1 ||
          range[1] < range[0]
        )
          errors.push(id + ": invalid anchor range");
      }
    }
  }
  for (const { id, ref } of references)
    if (!names.has(ref)) errors.push(id + ": unknown reference " + ref);
  return { ok: errors.length === 0, errors };
}
