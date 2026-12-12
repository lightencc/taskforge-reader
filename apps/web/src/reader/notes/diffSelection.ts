import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import type { ReaderNoteSelection } from "@t3tools/contracts";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { resolveFileDiffPath } from "~/lib/diffRendering";
import { buildDiffReviewComment } from "~/reviewCommentContext";
import { noteTarget, useHosts } from "./bridge";

export function diffSelection(
  fileDiff: FileDiffMetadata,
  range: SelectedLineRange,
): ReaderNoteSelection | null {
  const path = resolveFileDiffPath(fileDiff);
  const comment = buildDiffReviewComment({
    id: "",
    sectionId: "",
    sectionTitle: "",
    filePath: path,
    fileDiff,
    range,
    text: "",
  });
  if (!comment) return null;
  const { diff } = comment;
  const headers = [...diff.matchAll(/^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/gm)];
  const header = headers[0];
  if (!header) return null;
  const added = Number(header[4]) > 0;
  const start = Number(header[added ? 3 : 1]);
  const size = Number(header[added ? 4 : 2]);
  const snippet = diff
    .split("\n")
    .filter((line) => line.startsWith(" ") || line.startsWith(added ? "+" : "-"))
    .map((line) => line.slice(1))
    .join("\n");
  return { kind: "code", path, range: [start, start + size - 1], snippet: snippet || diff, diff };
}

export function readerDiffSelection(target: ComposerThreadTarget) {
  return (
    range: SelectedLineRange | null,
    { item }: { item: { type: string; fileDiff?: FileDiffMetadata } },
  ) => {
    const host = useHosts.getState()[noteTarget(target)];
    if (!range || !host || item.type !== "diff" || !item.fileDiff) return;
    const selection = diffSelection(item.fileDiff, range);
    if (selection) host.select(selection, "actions");
  };
}
