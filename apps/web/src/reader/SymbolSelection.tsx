import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import {
  createEnvironmentRpcCommand,
  executeAtomQuery,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { READER_WS_METHODS, type ReaderSymbolWiki, type ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BookOpenIcon, RouteIcon } from "lucide-react";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { hasUnsavedFiles } from "~/components/files/projectFilesQueryState";
import { Button } from "~/components/ui/button";
import { connectionAtomRuntime } from "~/connection/runtime";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { readLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { atlasTarget } from "./atlas/atlasTypes";
import { queries } from "./atlas/CodeIndex";
import { openReaderContent } from "./cards/readerCards";
import type { ReaderWorkspace } from "./readerContent";
import type { SymbolTarget } from "./readerSurface";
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

export function symbolFileHash(contents: string) {
  return bytesToHex(sha256(utf8ToBytes(contents)));
}

const recheckSymbol = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:recheck-symbol",
  tag: READER_WS_METHODS.queryWorkspaceCode,
});

export async function querySymbol(
  workspace: ReaderWorkspace,
  target: SymbolTarget,
  phase: "declaration" | "details",
  {
    snapshot,
    signal,
    includeRevision,
    recheck,
  }: {
    snapshot?: string;
    signal?: AbortSignal;
    includeRevision?: boolean;
    recheck?: boolean;
  } = {},
) {
  const request = atlasTarget(workspace);
  const { path, line, column, name, fileHash } = target;
  const input = {
    ...request,
    input: {
      ...request.input,
      query: {
        operation: "symbolWiki" as const,
        at: { path, line, column },
        query: name,
        symbol: { fileHash, phase },
        ...(includeRevision ? { includeRevision } : {}),
        ...(snapshot ? { snapshot } : {}),
      },
    },
  };
  const result = recheck
    ? await runAtomCommand(appAtomRegistry, recheckSymbol, input, { reportFailure: false, signal })
    : await executeAtomQuery(appAtomRegistry, queries(input), {
        refresh: true,
        reportFailure: false,
        signal,
      });
  return result._tag === "Success" ? result.value : null;
}

export function openSymbolMap(
  workspace: ReaderWorkspace,
  wiki: ReaderSymbolWiki,
  gt: ReturnType<typeof useGT>,
) {
  const { path, line, column } = wiki.position;
  const name = wiki.definition.name;
  const location = path + ":" + line + ":" + column;
  useRightPanelStore.getState().close(workspace.threadRef);
  openReaderContent(workspace, {
    kind: "codemaps",
    location,
    question: gt`How does ${{ name }} at ${{ location }} work? Show its callers and callees with source references.`,
  });
}

export function SymbolButtons({ open }: { open: (action: "wiki" | "map") => void }) {
  const gt = useGT();
  return (
    <>
      <Button size="xs" variant="outline" onClick={() => open("wiki")}>
        <BookOpenIcon />
        {gt`View Wiki`}
      </Button>
      <Button size="xs" variant="outline" onClick={() => open("map")}>
        <RouteIcon />
        {gt`Generate code map`}
      </Button>
    </>
  );
}

export function SymbolSelection({
  children,
  workspaceRoot,
  path,
  contents,
  threadRef,
  target,
  selection,
  renderActions,
}: {
  children: ReactNode;
  workspaceRoot: string | undefined;
  path: string;
  contents: string;
  threadRef: ScopedThreadRef;
  target: ComposerThreadTarget;
  selection?: () => Range | undefined;
  renderActions?: (
    line: number,
    open: (action: "wiki" | "map") => void,
    dismiss: () => void,
  ) => ReactNode;
}) {
  const gt = useGT();
  const current = useReaderWorkspace(typeof target === "string" ? null : threadRef, target);
  const workspace = current?.workspaceRoot === workspaceRoot ? current : null;
  const [selected, setSelected] = useState<ReturnType<typeof identify>>();
  const [navigation, setNavigation] = useState<AbortController>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel pending map navigation when its source panel closes.
  useEffect(() => () => navigation?.abort(), [navigation]);
  const dismiss = () => {
    navigation?.abort();
    setNavigation(undefined);
    setSelected(undefined);
  };
  function readSelection(container: HTMLElement) {
    const root = container.querySelector("diffs-container")?.shadowRoot;
    const range = (root && selectionOf(root)) ?? selection?.();
    setSelected(range ? identify(contents, range, false) : undefined);
  }
  async function open(token: NonNullable<typeof selected>, action: "wiki" | "map") {
    if (!workspace) return;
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
  }
  function contextMenu(event: MouseEvent<HTMLDivElement>) {
    const api = readLocalApi();
    if (!api || !workspace) return;
    const root = event.currentTarget.querySelector("diffs-container")?.shadowRoot;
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
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        onContextMenuCapture={contextMenu}
        onPointerUpCapture={(event) => {
          if (event.button === 0) readSelection(event.currentTarget);
        }}
        onKeyUpCapture={(event) => {
          if (event.key === "Escape") dismiss();
          else readSelection(event.currentTarget);
        }}
        onDoubleClickCapture={(event) => readSelection(event.currentTarget)}
      >
        {children}
      </div>
      {navigation && (
        <div className="flex items-center justify-between border-t bg-popover p-1.5 text-xs">
          <span role="status">{gt`Checking…`}</span>
          <Button size="xs" variant="ghost" onClick={dismiss}>{gt`Cancel`}</Button>
        </div>
      )}
      {workspace &&
        selected &&
        (renderActions ? (
          renderActions(selected.line, (action) => void open(selected, action), dismiss)
        ) : (
          <div className="flex flex-wrap items-center gap-1 border-t bg-popover p-1.5 text-xs">
            <code className="max-w-36 truncate px-1">{selected.name}</code>
            <SymbolButtons open={(action) => void open(selected, action)} />
            <Button size="xs" variant="ghost" onClick={dismiss}>{gt`Close`}</Button>
          </div>
        ))}
    </div>
  );
}
