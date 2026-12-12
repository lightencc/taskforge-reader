import type { ReaderNode, AnchorStatus, ArchitectureModel } from "./types.ts";
import { wrapUntrustedReaderData } from "./security.ts";

export interface MapInput {
  nodes: readonly ReaderNode[];
  architecture?: ArchitectureModel;
  maxTokens?: number;
  wrap?: boolean;
  anchorStatuses?: Readonly<Record<string, readonly AnchorStatus[]>>;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function citations(anchors: unknown) {
  const result: string[] = [];
  for (const anchor of list(anchors)) {
    if (!record(anchor)) continue;
    if (anchor.type === "external" && typeof anchor.url === "string") result.push(anchor.url);
    if (typeof anchor.path !== "string") continue;
    if (anchor.type === "doc" && typeof anchor.section === "string")
      result.push(anchor.path + "#" + anchor.section);
    if (
      anchor.type === "code" &&
      Array.isArray(anchor.range) &&
      anchor.range.length === 2 &&
      anchor.range.every(Number.isSafeInteger)
    )
      result.push(anchor.path + ":" + anchor.range.join("-"));
  }
  return result.sort().join(", ");
}

function architectureDetails(model: Record<string, unknown> | ArchitectureModel) {
  const modules = list(model.modules)
    .filter(record)
    .map((m) => m.id)
    .filter((id) => typeof id === "string")
    .sort();
  const layers = list(model.layers).filter((layer) => typeof layer === "string");
  const rules: string[] = [];
  for (const rule of list(model.rules).filter(record)) {
    if (typeof rule.allow === "string") rules.push("allow: " + rule.allow);
    if (typeof rule.forbid === "string") rules.push("forbid: " + rule.forbid);
  }
  const details: string[] = [];
  if (modules.length) details.push("Modules: " + modules.join(", "));
  if (layers.length) details.push("Layers: " + layers.join(" -> "));
  if (rules.length) details.push("Rules: " + rules.sort().join("; "));
  return details;
}

function nodeSection(node: ReaderNode) {
  const details: string[] = [];
  const anchors = citations(node.anchors);
  if (anchors) details.push("Anchors: " + anchors);
  const body = node.body;
  if (record(body)) {
    if (node.kind === "architecture") details.push(...architectureDetails(body));
    if (node.kind === "invariant") {
      if (typeof body.statement === "string") details.push("Statement: " + body.statement);
      const scope = list(body.scope)
        .filter((s) => typeof s === "string")
        .sort();
      if (scope.length) details.push("Scope: " + scope.join(", "));
    }
    if (node.kind === "flow") {
      if (typeof body.trigger === "string") details.push("Trigger: " + body.trigger);
      for (const [i, step] of list(body.steps).entries()) {
        if (
          !record(step) ||
          typeof step.from !== "string" ||
          typeof step.to !== "string" ||
          typeof step.action !== "string"
        )
          continue;
        const refs = citations(step.anchors);
        details.push(
          `${i + 1}. ${step.from} -> ${step.to}: ${step.action}` + (refs ? " (" + refs + ")" : ""),
        );
      }
    }
  }
  const heading = "## " + node.layer + " " + node.title + " (" + node.id + ")";
  return [heading, node.summary, details.join("\n")].filter(Boolean).join("\n\n");
}

export function generateMapMarkdown(input: MapInput): string {
  const confirmed = input.nodes
    .filter((n) => n.status === "confirmed")
    .sort((a, b) => {
      for (const key of ["layer", "kind", "id"] as const) {
        if (a[key] < b[key]) return -1;
        if (a[key] > b[key]) return 1;
      }
      return 0;
    });
  const healthy = confirmed.filter((n) => {
    const states =
      input.anchorStatuses?.[n.id] ??
      n.anchors.map((a) => (a.type === "code" ? a.status : undefined));
    return states.length > 0 && states.every((s) => s === "exact" || s === "moved");
  }).length;
  const envelope = (content: string) =>
    input.wrap === false ? content : wrapUntrustedReaderData("MAP.md", content);
  const header =
    "# MAP\n\nTheory health: " +
    healthy +
    "/" +
    confirmed.length +
    " confirmed nodes with healthy anchors; needs-review: " +
    input.nodes.filter((n) => n.status === "needs-review").length +
    "; stale: " +
    input.nodes.filter((n) => n.status === "stale").length +
    ".";
  // UTF-8 bytes bound the token count without coupling this package to a provider tokenizer.
  const encoder = new TextEncoder();
  const size = (value: string) => encoder.encode(value).length;
  const sections = [header];
  let remaining = (input.maxTokens ?? Infinity) - size(envelope(header));
  if (!(remaining >= 0)) return "";
  const overhead = size(envelope(""));
  function append(content: string) {
    const section = "\n\n" + content;
    const cost = size(envelope(section)) - overhead;
    if (cost <= remaining) {
      sections.push(section);
      remaining -= cost;
    }
  }
  if (input.architecture) {
    const details = architectureDetails(input.architecture);
    if (details.length) append("## Architecture\n\n" + details.join("\n"));
  }
  for (const node of confirmed) append(nodeSection(node));
  return envelope(sections.join(""));
}
