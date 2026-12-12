import { useModel, findNode } from "../model/model";
import { useNotes } from "../notes/notes";
import { noteSource } from "../notes/noteContext";
import { ReaderSelectionHost } from "../notes";
import { openNoteTab } from "../openNoteTab";
import { recordReaderAction } from "../paths";
import { openReaderContent } from "./readerCards";
import type { LegendListRef } from "@legendapp/list/react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ReaderContentRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  MessageSquarePlusIcon,
  PanelRightOpenIcon,
} from "lucide-react";
import { use, useLayoutEffect, useRef, type RefObject } from "react";
import { BackgroundThreadContext } from "~/components/chat/backgroundThread";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "~/components/chat/composerFocusRedirect";
import { measuredEndOffset, settleListScroll } from "~/components/chat/useTimelinePositionRestore";
import { Button } from "~/components/ui/button";
import type { ComposerHandleRef } from "~/composerHandleContext";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { useRightPanelStore } from "~/rightPanelStore";
import { registerCommands } from "~/shortcuts/dispatcher";
import type { ReaderWorkspace } from "../readerContent";
import { ReaderContentView, useReaderLabel } from "./ReaderContentView";
import { type ReaderChat, type Reading, useReading } from "./readerCards";
import { readerRowId } from "./readerRows";

interface ChatProps {
  listRef: RefObject<LegendListRef | null>;
  composerRef: ComposerHandleRef;
  inset: number;
}

export function ReaderCenter({ reader, ...chat }: ChatProps & { reader: ReaderChat | null }) {
  const background = use(BackgroundThreadContext);
  if (!reader || background) return null;
  const threadKey = scopedThreadKey(reader.workspace.threadRef);
  return (
    <>
      <ReaderSelectionHost
        workspace={reader.workspace}
        open={(content) => openReaderContent(reader.workspace, content)}
        openNoteTab={(id, title) => openNoteTab(reader.workspace.threadRef, id, title)}
      />
      <ReadingPane key={threadKey} threadKey={threadKey} workspace={reader.workspace} {...chat} />
    </>
  );
}

function restoreCard(list: LegendListRef, rowId: string, offset: number | undefined) {
  const index = list.getState().indexByKey(rowId);
  if (index === undefined) return;
  let cancelled = false;
  const scroll = list.scrollToIndex({
    index,
    animated: false,
    viewOffset: -(offset ?? 0),
  });
  void scroll.then(() => {
    if (offset === undefined || cancelled) return;
    return settleListScroll(
      list,
      (viewport) => {
        const state = list.getState();
        const current = state.indexByKey(rowId);
        const row = current === undefined ? null : state.elementAtIndex(current);
        if (!row) return undefined;
        const top = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        return Math.max(
          0,
          Math.min(measuredEndOffset(viewport), viewport.scrollTop + top + offset),
        );
      },
      () => cancelled,
    );
  });
  return () => {
    cancelled = true;
  };
}

function ReadingPane({
  threadKey,
  workspace,
  listRef,
  composerRef,
  inset,
}: ChatProps & {
  threadKey: string;
  workspace: ReaderWorkspace;
}) {
  const [reading, setReading] = useReading(threadKey);
  const gt = useGT();
  const view = useOwnerWindow();
  const background = use(BackgroundThreadContext);
  const previous = useRef<Reading | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = reading?.stack[reading.index];
  const positionKey = JSON.stringify([threadKey, reading?.cardId, content]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reposition the virtual list after it regains the reader's height.
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = reading;
    const list = listRef.current;
    if (last && !reading && list) {
      return restoreCard(list, readerRowId(threadKey, last.cardId), last.offsetWithinRow);
    }
  }, [reading, listRef, threadKey]);

  const mountPage = (node: HTMLDivElement | null) => {
    if (!node) return;
    scroller.current = node;
    const key = `reader.scroll.v1:${positionKey}`;
    const offset = readLocalStorageValue(key, 0, Schema.Number);
    node.scrollTop = offset;
    const body = node.firstElementChild;
    const stop =
      body && node.scrollTop < offset
        ? observeResize(body, () => {
            node.scrollTop = offset;
            if (node.scrollTop >= offset) stop?.();
          })
        : undefined;
    const save = () => writeLocalStorageValue(key, node.scrollTop, 0, Schema.Number);
    view.addEventListener("pagehide", save);
    return () => {
      stop?.();
      view.removeEventListener("pagehide", save);
      save();
      scroller.current = null;
    };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The active reading pane handles Escape before the chat's stop shortcut.
  useLayoutEffect(() => {
    if (!reading || background) return;
    return registerCommands(
      {},
      {
        view,
        capture: true,
        when: (event) =>
          event.key === "Escape" &&
          !event.isComposing &&
          event.keyCode !== 229 &&
          !view.document.querySelector(
            `${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR},[data-thread-find-bar]`,
          ),
        onKeyDown: (event) => {
          event.preventDefault();
          event.stopPropagation();
          setReading(null);
        },
      },
    );
  }, [reading, setReading, background, view]);

  if (!reading || !content) return null;
  const { stack, index } = reading;
  const open = (next: ReaderContentRef) => {
    setReading({
      ...reading,
      stack: [stack[0], ...stack.slice(1, index + 1), next],
      index: index + 1,
    });
  };
  const ask = () => {
    if (
      typeof workspace.draftTarget !== "string" &&
      (content.kind === "wiki-page" || content.kind === "diagram") &&
      content.nodeId
    )
      void recordReaderAction(workspace, { kind: "ask", nodeId: content.nodeId });
    const selection = view.getSelection();
    const excerpt =
      selection?.rangeCount &&
      scroller.current?.contains(selection.getRangeAt(0).commonAncestorContainer)
        ? selection.toString().trim()
        : "";
    const ref = content.kind === "wiki-page" ? `[[${content.nodeId}]]` : JSON.stringify(content);
    composerRef.current?.insertTextAtEnd(
      excerpt ? `${ref}\n> ${excerpt.replaceAll("\n", "\n> ")}\n` : `${ref} `,
      { ensureLeadingBoundary: true },
    );
  };

  return (
    <section
      className="flex min-h-0 w-full shrink-0 flex-col border-b border-border bg-background"
      aria-label={gt`Reading view`}
      style={{ height: `max(0px, (100% - ${inset}px) * 0.65)` }}
    >
      <header className="flex items-center gap-1 border-b border-border/60 px-2 py-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Back`}
          disabled={!index}
          onClick={() => setReading({ ...reading, index: index - 1 })}
        >
          <ArrowLeftIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Forward`}
          disabled={index === stack.length - 1}
          onClick={() => setReading({ ...reading, index: index + 1 })}
        >
          <ArrowRightIcon />
        </Button>
        <Breadcrumb content={content} workspace={workspace} />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={gt`Ask about this content`}
          title={gt`Ask about this content`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={ask}
        >
          <MessageSquarePlusIcon />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={gt`Collapse reading view`}
          onClick={() => setReading(null)}
        >
          <ChevronsDownUpIcon />
          <span className="hidden sm:inline">{gt`Collapse`}</span>
        </Button>
      </header>
      <div
        key={positionKey}
        ref={mountPage}
        className="min-h-0 flex-1 overflow-auto overscroll-contain"
      >
        <div>
          <ReaderContentView
            workspace={workspace}
            content={content}
            open={open}
            onBackground={() => setReading(null)}
          />
        </div>
      </div>
    </section>
  );
}

function Breadcrumb({
  content,
  workspace,
}: {
  content: ReaderContentRef;
  workspace: ReaderWorkspace;
}) {
  const gt = useGT();
  const { typeLabel, title: fallback } = useReaderLabel(content);
  const { data } = useModel(workspace);
  const { notes } = useNotes(workspace);
  const note =
    content.kind === "notes" && content.noteId
      ? notes.find((n) => n.id === content.noteId)
      : undefined;
  const title = note
    ? noteSource(note.anchor)
    : (content.kind === "wiki-page" || content.kind === "diagram") && data
      ? (findNode(data, content.nodeId)?.title ?? fallback)
      : content.kind === "job"
        ? gt`Wiki generation`
        : fallback;
  const openPanel = () =>
    note
      ? openNoteTab(workspace.threadRef, note.id, title)
      : useRightPanelStore.getState().openReaderSurface(workspace.threadRef, {
          kind: "reader",
          subkind: "page",
          id: `reader:page:${JSON.stringify(content)}`,
          content,
          title,
          tabMode: "preview",
        });
  return (
    <>
      <div className="mx-1 flex min-w-0 flex-1 items-center gap-1 text-sm">
        {typeLabel !== title ? (
          <span className="hidden shrink-0 items-center gap-1 text-muted-foreground sm:flex">
            {typeLabel}
            <ChevronRightIcon className="size-3.5" />
          </span>
        ) : null}
        <span role="heading" aria-level={2} className="truncate font-medium">
          {title}
        </span>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={gt`Open in right panel`}
        title={gt`Open in right panel`}
        onClick={openPanel}
      >
        <PanelRightOpenIcon />
      </Button>
    </>
  );
}
