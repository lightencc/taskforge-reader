import type {
  ReaderAction,
  ReaderPathAnchor,
  ReaderPathEntry,
  ReaderTourInput,
} from "@t3tools/contracts";

export function locationLabel({ path, startLine, endLine }: ReaderPathAnchor) {
  return path + ":" + startLine + (endLine && endLine !== startLine ? "-" + endLine : "");
}

type Labels = Record<ReaderAction["kind"], string>;

export function pathMarkdown(
  entries: readonly ReaderPathEntry[],
  title: string,
  labels: Labels,
  titles: ReadonlyMap<string, string>,
) {
  const lines = ["# " + title, ""];
  for (const entry of entries) {
    lines.push(
      "## " +
        [labels[entry.kind], entry.nodeId && titles.get(entry.nodeId)].filter(Boolean).join(" · "),
      "",
      entry.at,
      "",
    );
    for (const anchor of entry.anchors ?? []) lines.push("- `" + locationLabel(anchor) + "`");
    if (entry.note) lines.push("", entry.note);
    lines.push("");
  }
  return lines.join("\n");
}

export function pathTour(
  entries: readonly ReaderPathEntry[],
  title: string,
  labels: Labels,
  titles: ReadonlyMap<string, string>,
): ReaderTourInput {
  return {
    title,
    goal: entries
      .map(
        (item) =>
          (item.nodeId && titles.get(item.nodeId)) ?? item.anchors?.[0]?.path ?? labels[item.kind],
      )
      .join(" → "),
    steps: entries.map(({ kind, nodeId, anchors }) => ({
      title: (nodeId && titles.get(nodeId)) ?? anchors?.[0]?.path ?? labels[kind],
      summary: labels[kind],
      ...(nodeId ? { nodeId } : {}),
      anchors: anchors ?? [],
    })),
  };
}
