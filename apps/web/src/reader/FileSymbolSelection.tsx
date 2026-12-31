import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { hasUnsavedFiles } from "~/components/files/projectFilesQueryState";
import { Button } from "~/components/ui/button";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  openSymbolMap,
  querySymbol,
  SymbolButtons,
  symbolFileHash,
  symbolSurfaceId,
} from "./SymbolSelection";
import { identifySymbol, type IdentifiedSymbol, type Range } from "./symbolIdentify";
import type { SymbolTarget } from "./readerSurface";
import { useReaderWorkspace } from "./useReaderWorkspace";

function point(node: Node, offset: number) {
  const row = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    "[data-line]",
  );
  if (!row) return;
  const range = node.ownerDocument!.createRange();
  range.setStart(row, 0);
  range.setEnd(node, offset);
  return { line: Number(row.dataset.line) - 1, character: range.toString().length };
}

function selectionOf(root: ShadowRoot) {
  const range = root.ownerDocument.getSelection()?.getComposedRanges?.({ shadowRoots: [root] })[0];
  if (!range || !root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
  const start = point(range.startContainer, range.startOffset);
  const end = point(range.endContainer, range.endOffset);
  return start && end ? { start, end } : undefined;
}

function identifyFromShadowRoot(
  root: ShadowRoot,
  range: Range,
  cursor: boolean,
): IdentifiedSymbol | undefined {
  const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-line]"));
  if (rows.length === 0) return undefined;
  let minLine = Number.POSITIVE_INFINITY;
  let maxLine = 0;
  const byLine = new Map<number, string>();
  for (const row of rows) {
    const n = Number(row.dataset.line);
    if (!Number.isInteger(n) || n < 1) continue;
    if (n < minLine) minLine = n;
    if (n > maxLine) maxLine = n;
    byLine.set(n, (row.textContent ?? "").replace(/\r?\n$/, ""));
  }
  if (!Number.isFinite(minLine) || maxLine < minLine) return undefined;
  const windowLines: string[] = [];
  for (let line = minLine; line <= maxLine; line += 1) {
    windowLines.push(byLine.get(line) ?? "");
  }
  const offset = minLine - 1;
  const shiftedRange: Range = {
    start: { line: range.start.line - offset, character: range.start.character },
    end: { line: range.end.line - offset, character: range.end.character },
  };
  const hit = identifySymbol(windowLines.join("\n"), shiftedRange, cursor);
  if (!hit) return undefined;
  return {
    ...hit,
    line: hit.line + offset,
    ...(hit.selectionStartLine !== undefined
      ? { selectionStartLine: hit.selectionStartLine + offset }
      : {}),
    ...(hit.selectionEndLine !== undefined
      ? { selectionEndLine: hit.selectionEndLine + offset }
      : {}),
  };
}

export function symbolBar(
  editorRef: RefObject<{ getViewState: () => { selections?: readonly Range[] } } | null>,
  workspaceRoot: string,
  path: string | null,
  fileData: { readonly contents: string; readonly truncated?: boolean } | null | undefined,
  threadRef: ScopedThreadRef,
) {
  return (
    <FilePreviewSymbolBar
      workspaceRoot={workspaceRoot && !fileData?.truncated ? workspaceRoot : undefined}
      path={path}
      contents={fileData?.contents}
      threadRef={threadRef}
      editorRef={editorRef}
    />
  );
}

function FilePreviewSymbolBar({
  workspaceRoot,
  path,
  contents,
  threadRef,
  editorRef,
}: {
  workspaceRoot: string | undefined;
  path: string | null;
  contents: string | undefined;
  threadRef: ScopedThreadRef;
  editorRef: RefObject<{ getViewState: () => { selections?: readonly Range[] } } | null>;
}) {
  const gt = useGT();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const draftId = useComposerDraftStore((store) => {
    for (const [id, session] of Object.entries(store.draftThreadsByThreadKey)) {
      if (
        session.environmentId === threadRef.environmentId &&
        session.threadId === threadRef.threadId
      )
        return id as Parameters<typeof store.getDraftSession>[0];
    }
    return null;
  });
  const current = useReaderWorkspace(draftId ? null : threadRef, draftId ?? threadRef);
  const workspace = path && current?.workspaceRoot === workspaceRoot ? current : null;
  const [selected, setSelected] = useState<IdentifiedSymbol>();
  const [navigation, setNavigation] = useState<AbortController>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel pending map navigation when its source panel closes.
  useEffect(() => () => navigation?.abort(), [navigation]);
  const dismiss = useEffectEvent(() => {
    navigation?.abort();
    setNavigation(undefined);
    setSelected(undefined);
  });
  const readSelection = useEffectEvent((container: HTMLElement) => {
    const root = container.querySelector("diffs-container")?.shadowRoot;
    const selections = editorRef.current?.getViewState().selections;
    const range =
      (root && selectionOf(root)) ?? (selections?.length === 1 ? selections[0] : undefined);
    if (!range) {
      setSelected(undefined);
      return;
    }
    const identified =
      contents !== undefined
        ? identifySymbol(contents, range, false)
        : root
          ? identifyFromShadowRoot(root, range, false)
          : undefined;
    setSelected(identified);
  });
  const open = useEffectEvent(async (token: IdentifiedSymbol, action: "wiki" | "map") => {
    if (!workspace || !path) return;
    dismiss();
    const symbolTarget: SymbolTarget = {
      ...token,
      path,
      workspaceRoot: workspace.workspaceRoot,
      fileHash: contents !== undefined ? symbolFileHash(contents) : "",
    };
    if (
      action === "map" &&
      symbolTarget.fileHash &&
      !hasUnsavedFiles(threadRef.environmentId, workspace.workspaceRoot)
    ) {
      const controller = new AbortController();
      setNavigation(controller);
      const result = await querySymbol(workspace, symbolTarget, "details", {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setNavigation(undefined);
      if (result?.wiki && !hasUnsavedFiles(threadRef.environmentId, workspace.workspaceRoot)) {
        openSymbolMap(workspace, result.wiki, gt);
        return;
      }
    }
    useRightPanelStore.getState().openReaderSurface(threadRef, {
      kind: "reader",
      id: symbolSurfaceId(symbolTarget),
      subkind: "symbol-wiki",
      title: token.line + ":" + token.column + " · " + token.name,
      path,
      startLine: token.line,
      symbolTarget,
    });
  });
  const onContextMenu = useEffectEvent((event: MouseEvent) => {
    const api = readLocalApi();
    const container = anchorRef.current?.parentElement;
    if (!api || !workspace || !container) return;
    const root = container.querySelector("diffs-container")?.shadowRoot;
    if (!root) return;
    const caret = root.ownerDocument.caretPositionFromPoint?.(event.clientX, event.clientY, {
      shadowRoots: [root],
    });
    const at = caret && root.contains(caret.offsetNode) && point(caret.offsetNode, caret.offset);
    const token = at
      ? contents !== undefined
        ? identifySymbol(contents, { start: at, end: at }, true)
        : identifyFromShadowRoot(root, { start: at, end: at }, true)
      : undefined;
    if (!token) return;
    event.preventDefault();
    event.stopPropagation();
    void api.contextMenu
      .show(
        [
          { id: "wiki", label: gt`View Wiki` },
          { id: "map", label: gt`Generate code map` },
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      )
      .then((id) => {
        if (id === "wiki" || id === "map") void open(token, id);
      });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attach capture listeners to the parent preview container while mounted.
  useEffect(() => {
    const container = anchorRef.current?.parentElement;
    if (!container) return;
    const onPointerUp = (event: PointerEvent) => {
      if (event.button === 0) readSelection(container);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
      else readSelection(container);
    };
    const onDoubleClick = () => readSelection(container);
    container.addEventListener("contextmenu", onContextMenu, true);
    container.addEventListener("pointerup", onPointerUp, true);
    container.addEventListener("keyup", onKeyUp, true);
    container.addEventListener("dblclick", onDoubleClick, true);
    return () => {
      container.removeEventListener("contextmenu", onContextMenu, true);
      container.removeEventListener("pointerup", onPointerUp, true);
      container.removeEventListener("keyup", onKeyUp, true);
      container.removeEventListener("dblclick", onDoubleClick, true);
    };
  }, []);
  return (
    <>
      <span ref={anchorRef} className="hidden" />
      {navigation && (
        <div className="flex items-center justify-between border-t bg-popover p-1.5 text-xs">
          <span role="status">{gt`Checking…`}</span>
          <Button size="xs" variant="ghost" onClick={dismiss}>{gt`Cancel`}</Button>
        </div>
      )}
      {workspace && selected && (
        <div className="flex flex-wrap items-center gap-1 border-t bg-popover p-1.5 text-xs">
          <code className="max-w-36 truncate px-1">{selected.name}</code>
          <SymbolButtons open={(action) => void open(selected, action)} />
          <Button size="xs" variant="ghost" onClick={dismiss}>{gt`Close`}</Button>
        </div>
      )}
    </>
  );
}
