import type { SelectedLineRange } from "@pierre/diffs";
import { FileDiff, Virtualizer } from "@pierre/diffs/react";
import type { ReaderProjectionDiffInput } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { useTheme } from "~/hooks/useTheme";
import { getRenderablePatch, useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { buildDiffReviewComment } from "~/reviewCommentContext";
import { useEnvironmentQuery } from "~/state/query";
import type { CodeRefPanelProps } from "../CodeRefPanel";
import { readerDiffSelection } from "../notes/diffSelection";
import { askAboutProjection } from "./projectionContext";
import { projectionDiff } from "./projectionState";

export function ProjectionDiff({
  threadRef,
  draftTarget,
  input,
}: Pick<CodeRefPanelProps, "threadRef" | "draftTarget"> & { input: ReaderProjectionDiffInput }) {
  const gt = useGT();
  const messages = useMessages();
  const { resolvedTheme } = useTheme();
  const theme = useDiffThemeName(resolvedTheme);
  const query = useEnvironmentQuery(
    projectionDiff({ environmentId: threadRef.environmentId, input }),
    messages,
  );
  const [selection, setSelection] = useState<SelectedLineRange | null>(null);
  if (query.error)
    return (
      <div className="space-y-2 p-4 text-sm wrap-anywhere">
        <p role="alert">{gt`Could not load the diff.`}</p>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{gt`Show details`}</summary>
          {query.error}
        </details>
        <Button variant="outline" size="sm" onClick={query.refresh}>{gt`Retry`}</Button>
      </div>
    );
  if (query.data === null)
    return <p role="status" className="p-4 text-sm text-muted-foreground">{gt`Loading diff…`}</p>;
  const patch = getRenderablePatch(query.data, "reader-projection", {}, messages);
  const file = patch?.kind === "files" && patch.files.length === 1 ? patch.files[0] : null;
  const selected =
    file && selection
      ? buildDiffReviewComment({
          id: "selection",
          sectionId: input.head,
          sectionTitle: input.path,
          filePath: input.path,
          fileDiff: file,
          range: selection,
          text: "",
        })
      : null;
  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs">
        <strong className="min-w-0 truncate font-mono">{input.path}</strong>
        <code className="text-muted-foreground">
          {input.base.slice(0, 7)} → {input.head.slice(0, 7)}
        </code>
        {selected ? (
          <Button
            size="xs"
            onClick={() =>
              askAboutProjection(
                draftTarget ?? threadRef,
                input.path + " · " + selected.rangeLabel,
                {
                  ...input,
                  range: selected.rangeLabel,
                  diff: selected.diff.slice(0, 8000),
                },
              )
            }
          >{gt`Ask about selection`}</Button>
        ) : null}
      </div>
      {file && file.hunks.length ? (
        <Virtualizer className="min-h-0 flex-1 overflow-auto">
          <FileDiff
            fileDiff={file}
            selectedLines={selection}
            options={{
              theme,
              themeType: resolvedTheme,
              diffStyle: "unified",
              disableFileHeader: true,
              enableLineSelection: true,
              onLineSelectionEnd: (range) => {
                setSelection(range);
                readerDiffSelection(draftTarget ?? threadRef)(range, {
                  item: { type: "diff", fileDiff: file },
                });
              },
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
            }}
          />
        </Virtualizer>
      ) : (
        <pre dir="ltr" className="overflow-auto p-3 font-mono text-xs">
          {query.data || gt`No changes in this file.`}
        </pre>
      )}
    </section>
  );
}
