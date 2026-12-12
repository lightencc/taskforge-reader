import type { ReaderNode, AnchorStatus } from "./types.ts";
import { wrapUntrustedReaderData } from "./security.ts";

export interface MapInput {
  nodes: readonly ReaderNode[];
  maxTokens?: number;
  wrap?: boolean;
  anchorStatuses?: Readonly<Record<string, readonly AnchorStatus[]>>;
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
  for (const node of confirmed) {
    const section =
      "\n\n## " + node.layer + " " + node.title + " (" + node.id + ")\n\n" + node.summary;
    const cost = size(envelope(section)) - overhead;
    if (cost <= remaining) {
      sections.push(section);
      remaining -= cost;
    }
  }
  return envelope(sections.join(""));
}
