import type { ReaderModelEvidence } from "@t3tools/contracts";

export function displayName(value: string, fallback: string) {
  return !value.trim() ||
    /(?:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|(?:^|\.)[\da-f]{16,}$|^node-\d+$)/i.test(value)
    ? fallback
    : value;
}

export function pageText(text: string, title: string, summary: string) {
  const body = text.replace(/^\s*#{1,6}[ \t]+([^\n]+)(?:\n|$)/, (line, heading: string) =>
    heading.trim() === title.trim() ? "" : line,
  );
  const plain = body
    .replace(/\n+\[\[(?:overview|architecture)\]\]\s*$/, "")
    .replace(/\[\^\d+\]/g, "")
    .replaceAll("`", "")
    .trim();
  const normalized = (s: string) => s.replace(/[。.!！]+$/u, "");
  return normalized(plain) === normalized(summary.trim()) || plain === title.trim()
    ? ""
    : body.trimEnd();
}

export function evidenceKey({ anchor, status }: ReaderModelEvidence) {
  if (anchor.type === "external") return anchor.url;
  if (anchor.type === "doc") return JSON.stringify([anchor.path, anchor.section]);
  return JSON.stringify([anchor.path, anchor.range, anchor.rev, anchor.snippetHash, status]);
}
