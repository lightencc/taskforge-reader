import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { hasUnsavedFiles } from "~/components/files/projectFilesQueryState";
import { Button } from "~/components/ui/button";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import { openSymbolMap, querySymbol, SymbolButtons, symbolFileHash } from "./SymbolSelection";
import { useReaderWorkspace } from "./useReaderWorkspace";

type Point = { line: number; character: number };
type Range = { start: Point; end: Point };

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

function identify(contents: string, range: Range, cursor: boolean) {
  const { start, end } = range;
  if (start.line !== end.line || (!cursor && start.character === end.character)) return;
  const line = contents.split(/\r\n?|\n/)[start.line];
  if (!line) return;
  for (const token of line.matchAll(/[\p{ID_Start}_$][\p{ID_Continue}$\u200c\u200d]*/gu)) {
    const name = token[0];
    const last = token.index + name.length;
    if (
      name.length <= 256 &&
      (cursor
        ? start.character >= token.index && start.character <= last
        : start.character === token.index && end.character === last)
    ) {
      return { line: start.line + 1, column: token.index + 1, name };
    }
  }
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
  const workspace =
    path && contents !== undefined && current?.workspaceRoot === workspaceRoot ? current : null;
  const [selected, setSelected] = useState<ReturnType<typeof identify>>();
  const [navigation, setNavigation] = useState<AbortController>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel pending map navigation when its source panel closes.
  useEffect(() => () => navigation?.abort(), [navigation]);
  const dismiss = useEffectEvent(() => {
    navigation?.abort();
    setNavigation(undefined);
    setSelected(undefined);
  });
  const readSelection = useEffectEvent((container: HTMLElement) => {
    if (contents === undefined) return;
    const root = container.querySelector("diffs-container")?.shadowRoot;
    const selections = editorRef.current?.getViewState().selections;
    const range =
      (root && selectionOf(root)) ?? (selections?.length === 1 ? selections[0] : undefined);
    setSelected(range ? identify(contents, range, false) : undefined);
  });
  const open = useEffectEvent(
    async (token: NonNullable<typeof selected>, action: "wiki" | "map") => {
      if (!workspace || !path || contents === undefined) return;
      dismiss();
      const symbolTarget = {
        ...token,
        path,
        workspaceRoot: workspace.workspaceRoot,
        fileHash: symbolFileHash(contents),
      };
      if (action === "map" && !hasUnsavedFiles(threadRef.environmentId, workspace.workspaceRoot)) {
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
        id: "reader:symbol:" + JSON.stringify(symbolTarget),
        subkind: "symbol-wiki",
        title: token.line + ":" + token.column + " · " + token.name,
        path,
        startLine: token.line,
        symbolTarget,
      });
    },
  );
  const onContextMenu = useEffectEvent((event: MouseEvent) => {
    const api = readLocalApi();
    const container = anchorRef.current?.parentElement;
    if (!api || !workspace || !container || contents === undefined) return;
    const root = container.querySelector("diffs-container")?.shadowRoot;
    if (!root) return;
    const caret = root.ownerDocument.caretPositionFromPoint?.(event.clientX, event.clientY, {
      shadowRoots: [root],
    });
    const at = caret && root.contains(caret.offsetNode) && point(caret.offsetNode, caret.offset);
    const token = at ? identify(contents, { start: at, end: at }, true) : undefined;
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
