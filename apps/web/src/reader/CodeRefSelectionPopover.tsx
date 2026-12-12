import {
  COMPOSER_CONTEXT_LABEL_MAX_CHARS,
  ComposerContextId,
  type ScopedThreadRef,
  type UnknownContextRecord,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { Button } from "~/components/ui/button";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useRightPanelStore } from "~/rightPanelStore";
import { randomUUID } from "~/lib/utils";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { invokeCodeRefAsk, type CodeRefAskHandler } from "./codeRefAskHandler";
import { useNoteHost } from "./notes/bridge";
import type { ReaderSurface } from "./readerSurface";

export function CodeRefSelectionPopover({
  surface,
  startLine,
  endLine,
  lines,
  target,
  threadRef,
  onAskSelection,
  dismiss,
}: {
  surface: ReaderSurface;
  startLine: number;
  endLine: number;
  lines: readonly string[];
  target: ComposerThreadTarget;
  threadRef: ScopedThreadRef;
  onAskSelection?: CodeRefAskHandler | undefined;
  dismiss: () => void;
}) {
  const gt = useGT();
  const notes = useNoteHost(target);
  function addNote(mode: "add" | "right" | "evidence") {
    if (!surface.path || !notes) return;
    notes.select(
      {
        kind: "code",
        path: surface.path,
        range: [startLine, endLine],
        snippet: lines.slice(startLine - 1, endLine).join("\n"),
        ...(surface.nodeId ? { nodeId: surface.nodeId } : {}),
      },
      mode,
    );
    dismiss();
  }
  const [error, setError] = useState<string | null>(null);
  const label = `${surface.path}:${startLine}${endLine === startLine ? "" : `-${endLine}`}`;
  function ask(event: React.MouseEvent<HTMLButtonElement>) {
    const record: UnknownContextRecord = {
      kind: "reader-code-ref",
      version: 1,
      contextId: ComposerContextId.make(randomUUID()),
      label: label.slice(-COMPOSER_CONTEXT_LABEL_MAX_CHARS),
      payload: {
        path: surface.path,
        startLine,
        endLine,
        rev: surface.rev ?? { commit: null, dirtyHash: null },
        symbol: surface.sym ?? null,
        nodeId: surface.nodeId ?? null,
        code: lines
          .slice(startLine - 1, endLine)
          .join("\n")
          .slice(0, 8000)
          .replace(/[\uD800-\uDBFF]$/u, ""),
      },
    };
    if (!invokeCodeRefAsk(record, target, onAskSelection)) {
      setError(gt`The composer is unavailable.`);
      return;
    }
    const panel = useRightPanelStore.getState();
    panel.setMaximized(threadRef, false);
    if (event.currentTarget.closest('[data-preview-panel-mode="sheet"]')) panel.close(threadRef);
    dismiss();
    requestWorkspaceFocus({ area: "composer", selector: '[contenteditable="true"]' });
  }

  return (
    <div
      role="group"
      aria-label={gt`Selected lines`}
      className="absolute inset-x-0 bottom-3 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-2 rounded-lg border bg-popover p-2 text-xs shadow-md"
    >
      <span>
        L{startLine}–{endLine}
      </span>
      {notes?.canEdit && (
        <>
          <Button size="sm" variant="outline" onClick={() => addNote("add")}>{gt`Add note`}</Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => addNote("right")}
          >{gt`Note in right panel`}</Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => addNote("evidence")}
          >{gt`Mark as evidence`}</Button>
        </>
      )}
      <Button size="sm" onClick={ask}>{gt`Ask AI`}</Button>
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          void writeTextToClipboard(label).then(dismiss, () =>
            setError(gt`Could not copy reference.`),
          )
        }
      >{gt`Copy ref`}</Button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}
