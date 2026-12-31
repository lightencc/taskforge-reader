import {
  COMPOSER_CONTEXT_LABEL_MAX_CHARS,
  ComposerContextId,
  type ScopedThreadRef,
  type UnknownContextRecord,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { CopyIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { Button } from "~/components/ui/button";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useRightPanelStore } from "~/rightPanelStore";
import { randomUUID } from "~/lib/utils";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { invokeCodeRefAsk, type CodeRefAskHandler } from "./codeRefAskHandler";
import { openReaderContent } from "./cards/readerCards";
import { useReaderWorkspace } from "./useReaderWorkspace";
import { useNoteHost } from "./notes/bridge";
import { SymbolButtons } from "./SymbolSelection";
import type { ReaderSurface } from "./readerSurface";

export function CodeRefSelectionPopover({
  surface,
  startLine,
  endLine,
  lines,
  target,
  threadRef,
  onAskSelection,
  openSymbol,
  symbolName,
  dismiss,
}: {
  surface: ReaderSurface;
  startLine: number;
  endLine: number;
  lines: readonly string[];
  target: ComposerThreadTarget;
  threadRef: ScopedThreadRef;
  openSymbol?: ((action: "wiki" | "map") => void) | undefined;
  symbolName?: string | undefined;
  onAskSelection?: CodeRefAskHandler | undefined;
  dismiss: () => void;
}) {
  const gt = useGT();
  const workspace = useReaderWorkspace(typeof target === "string" ? null : threadRef, target);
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
      className="flex max-h-[50%] shrink-0 flex-wrap items-center gap-1 overflow-auto border-t bg-popover px-2 py-1.5 text-xs text-popover-foreground"
    >
      <span className="me-1 font-mono text-muted-foreground">
        {startLine === endLine ? `L${startLine}` : `L${startLine}–${endLine}`}
      </span>
      {symbolName && (
        <code className="me-1 max-w-36 truncate rounded bg-muted px-1 py-0.5 font-mono text-foreground">
          {symbolName}
        </code>
      )}
      <Button size="xs" onClick={ask}>{gt`Ask AI`}</Button>
      {openSymbol ? (
        <SymbolButtons open={openSymbol} />
      ) : (
        workspace && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              useRightPanelStore.getState().close(threadRef);
              openReaderContent(workspace, { kind: "codemaps", location: label });
              dismiss();
            }}
          >{gt`Create code map`}</Button>
        )
      )}
      {notes?.canEdit && (
        <>
          <Button size="xs" variant="outline" onClick={() => addNote("add")}>{gt`Add note`}</Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => addNote("right")}
          >{gt`Note in right panel`}</Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => addNote("evidence")}
          >{gt`Mark as evidence`}</Button>
        </>
      )}
      <div className="ms-auto flex">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Copy reference`}
          title={gt`Copy reference`}
          onClick={() =>
            void writeTextToClipboard(label).then(dismiss, () =>
              setError(gt`Could not copy reference.`),
            )
          }
        >
          <CopyIcon />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`Clear selection`}
          title={gt`Clear selection`}
          onClick={dismiss}
        >
          <XIcon />
        </Button>
      </div>
      {error && (
        <span role="alert" className="basis-full text-destructive-foreground">
          {error}
        </span>
      )}
    </div>
  );
}
