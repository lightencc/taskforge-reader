import * as NodeCrypto from "node:crypto";
import type { AnchorRevision, DocAnchor, InvariantEntry, ReaderNode } from "@taskforge-reader/core";
export function isIntentDocument(path: string) {
  return /^(?:invariants\.md|STRATEGY\.md|(?:rules|docs\/architecture)\/[^/]+\.md)$/i.test(path);
}
export function importDocument(path: string, content: string, rev: AnchorRevision) {
  const nodes: ReaderNode[] = [];
  const sourceLines: number[] = [];
  const invariants: InvariantEntry[] = [];
  let section = "",
    headers: string[] = [],
    fence = "";
  const seen = new Set<string>();
  for (const [index, line] of content.split(/\r?\n/).entries()) {
    const delimiter = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter.startsWith(fence)) fence = "";
      continue;
    }
    if (fence) continue;
    const heading = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (heading) {
      section = heading[1]!.trim();
      headers = [];
      continue;
    }
    let statement = "",
      why = "",
      guard = "",
      automatic = "";
    if (/^\s*\|/.test(line)) {
      const cells = line
        .trim()
        .replace(/^\||\|$/g, "")
        .split(/(?<!\\)\|/)
        .map((x) => x.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      if (!headers.length) {
        headers = cells;
        continue;
      }
      const field = (pattern: RegExp) => cells[headers.findIndex((h) => pattern.test(h))] ?? "";
      statement = field(/不变量|invariant|statement|constraint/i);
      why = field(/为什么|why|rationale/i);
      guard = field(/守护它|guard|check/i);
      automatic = field(/自动|automatic/i);
    } else {
      headers = [];
      statement = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)/)?.[1]?.trim() ?? "";
    }
    if (!statement) continue;
    const kind = /(invariants\.md|^rules\/)/i.test(path)
      ? "invariant"
      : /strategy/i.test(path)
        ? "intent"
        : "decision";
    const id =
      kind +
      "." +
      NodeCrypto.createHash("sha256")
        .update(JSON.stringify([path, section, statement]))
        .digest("hex")
        .slice(0, 16);
    if (seen.has(id)) continue;
    seen.add(id);
    sourceLines.push(index + 1);
    const anchors: DocAnchor[] = [{ type: "doc", path, section }];
    if (kind === "invariant")
      invariants.push({ id, statement, scope: [], anchors, ...(guard ? { check: guard } : {}) });
    nodes.push({
      schemaVersion: 1,
      id,
      aliases: [],
      kind,
      layer: "L1",
      title: statement,
      summary: why || statement,
      status: "draft",
      provenance: { author: "human", atRevision: rev },
      anchors,
      refs: {},
      body: { statement, scope: [], why, guard, automatic },
    });
  }
  return { nodes, invariants, sourceLines };
}
