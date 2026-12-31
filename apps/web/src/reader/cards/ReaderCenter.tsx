import "./reading.css";
import type { GenerateMap } from "../paths/CodemapHome";
import { resolveComposerDraftKey, useComposerDraftStore } from "~/composerDraftStore";
import { readerQuestions } from "../readerCodeRefContext";
import { useModel, findNode } from "../model/model";
import { useNotes } from "../notes/notes";
import { displayName } from "./readerText";
import { invokeCodeRefAsk } from "../codeRefAskHandler";
import { READER_NOTE_KIND } from "../readerDraftRecords";
import { sanitizeComposerContextLabel } from "@t3tools/shared/composerContextReferences";
import { randomUUID } from "~/lib/utils";
import { noteSource, noteRecord } from "../notes/noteContext";
import { ReaderSelectionHost } from "../notes";
import { openNoteTab } from "../openNoteTab";
import { recordReaderAction } from "../paths";
import { openReaderContent } from "./readerCards";
import type { LegendListRef } from "@legendapp/list/react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ComposerContextId, UnknownContextRecord, type ReaderContentRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  MinusIcon,
  PanelRightOpenIcon,
} from "lucide-react";
import { createCodemapContextRecord, setReaderChatMode } from "../readerComposerMode";
import type { ReaderModelPickerConfig } from "../readerModelPicker";
import { ReaderWorkProgressStrip, type ReaderWorkProgress } from "../readerWorkProgress";
import { ReaderFloatingChatBar } from "./ReaderFloatingChatBar";
import { use, useLayoutEffect, useRef, useState, type RefObject } from "react";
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
  isWorking?: boolean | undefined;
  workProgress?: ReaderWorkProgress | undefined;
  modelPicker?: ReaderModelPickerConfig | undefined;
  generateMap?: GenerateMap | undefined;
  sendOpenMessage?:
    | ((prompt: string, records?: readonly UnknownContextRecord[]) => Promise<void>)
    | undefined;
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
  isWorking,
  workProgress,
  modelPicker,
  generateMap,
  sendOpenMessage,
}: ChatProps & {
  threadKey: string;
  workspace: ReaderWorkspace;
}) {
  const [reading, setReading] = useReading(threadKey);
  const gt = useGT();
  const view = useOwnerWindow();
  const background = use(BackgroundThreadContext);
  const previous = useRef<Reading | null>(null);
  const [chatPage, setChatPage] = useState<string | null>(null);
  const lastQuestion = useRef<{ page: string; id: ComposerContextId } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = reading?.stack[reading.index];
  const positionKey = JSON.stringify([threadKey, reading?.cardId, content]);

  const showChat = chatPage === positionKey;
  const { draftTarget } = workspace;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open the map once per newly visited repository, preserving restored reading sessions and subsequent chat drafts.
  useLayoutEffect(() => {
    if (typeof draftTarget !== "string" || reading || background) return;
    const key =
      "reader.first-map:" +
      JSON.stringify([
        workspace.threadRef.environmentId,
        workspace.projectId,
        workspace.workspaceRoot,
      ]);
    if (readLocalStorageValue(key, false, Schema.Boolean)) return;
    writeLocalStorageValue(key, true, false, Schema.Boolean);
    openReaderContent(workspace, { kind: "atlas", view: "map" });
  }, [workspace, reading, draftTarget, background]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Selection, note and code questions also target this thread's composer.
  useLayoutEffect(() => {
    if (!reading) return;
    const reveal = (event: Event) => {
      if (
        event instanceof CustomEvent &&
        event.detail === resolveComposerDraftKey(useComposerDraftStore.getState(), draftTarget)
      ) {
        setChatPage(positionKey);
      }
    };
    readerQuestions.addEventListener("ask", reveal);
    return () => readerQuestions.removeEventListener("ask", reveal);
  }, [reading, draftTarget, positionKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the existing editor only after it becomes interactive.
  useLayoutEffect(() => {
    if (showChat) composerRef.current?.focusAtEnd();
  }, [showChat, composerRef]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Return to the original card after the floating conversation releases the timeline.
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
          !(
            event.target instanceof Element &&
            event.target.closest("[data-codemap-guide],[data-reader-floating-chat]")
          ) &&
          !event.isComposing &&
          event.keyCode !== 229 &&
          !view.document.querySelector(
            `${TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR},[data-thread-find-bar]`,
          ),
        onKeyDown: (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (showChat) setChatPage(null);
          else setReading(null);
        },
      },
    );
  }, [reading, setReading, background, view, showChat]);

  const { notes } = useNotes(workspace);
  if (!reading || !content) return null;
  const { stack, index } = reading;
  const open = (next: ReaderContentRef) => {
    setReading({
      ...reading,
      stack: [stack[0], ...stack.slice(1, index + 1), next],
      index: index + 1,
    });
  };
  const activeNote =
    content.kind === "notes" && content.noteId
      ? notes.find((n) => n.id === content.noteId)
      : undefined;
  const repoName = workspace.workspaceRoot.split(/[\\/]/).filter(Boolean).at(-1) || gt`repository`;
  const buildContextNote = (title: string, note?: UnknownContextRecord) => {
    const page = scroller.current?.querySelector<HTMLElement>(
      "[data-reader-node-id], [data-reader-atlas]",
    );
    const nodeId =
      page?.dataset.readerNodeId ??
      (content.kind === "wiki-page" || content.kind === "diagram" ? content.nodeId : undefined);
    const selection = view.getSelection();
    const excerpt =
      selection?.rangeCount &&
      scroller.current?.contains(selection.getRangeAt(0).commonAncestorContainer)
        ? selection.toString().trim()
        : "";
    const step = scroller.current?.querySelector<HTMLElement>("[data-reader-step]");
    const source = (
      page?.querySelector("h1, h2")?.textContent ||
      step?.querySelector("h3")?.textContent ||
      title
    ).slice(0, 1024);
    const quote = excerpt || page?.dataset.readerSummary || step?.dataset.readerStep || "";
    const record =
      note ??
      UnknownContextRecord.make({
        version: 1,
        kind: READER_NOTE_KIND,
        contextId: ComposerContextId.make(randomUUID()),
        label: sanitizeComposerContextLabel(source, READER_NOTE_KIND),
        payload: {
          content,
          source,
          nodeId: nodeId ?? null,
          quote: quote.length > 8000 ? quote.slice(0, 7999) + "…" : quote,
          body: "",
        },
      });
    return { nodeId, source, excerpt, record };
  };
  const ask = (title: string, note?: UnknownContextRecord) => {
    setChatPage(positionKey);
    const last = lastQuestion.current;
    if (
      last?.page === positionKey &&
      useComposerDraftStore
        .getState()
        .getComposerDraft(draftTarget)
        ?.readerRecords?.some((r) => r.contextId === last.id)
    )
      return;
    const { nodeId, source, excerpt, record } = buildContextNote(title, note);
    if (typeof workspace.draftTarget !== "string" && nodeId)
      void recordReaderAction(workspace, { kind: "ask", nodeId });
    lastQuestion.current = { page: positionKey, id: record.contextId };
    if (
      !invokeCodeRefAsk(
        note ? { ...record, label: sanitizeComposerContextLabel(title, READER_NOTE_KIND) } : record,
        workspace.draftTarget,
      )
    ) {
      composerRef.current?.insertTextAtEnd([source, excerpt].filter(Boolean).join("\n") + " ", {
        ensureLeadingBoundary: true,
      });
    }
  };
  const submitFloatingChat = async (prompt: string, mode: "ask" | "codemap") => {
    if (mode === "codemap") {
      const request = createCodemapContextRecord(gt`Codemap`);
      if (sendOpenMessage) {
        await sendOpenMessage(prompt, [request]);
        setChatPage(positionKey);
        return;
      }
      if (generateMap) {
        await generateMap(prompt, request);
        setChatPage(positionKey);
        return;
      }
      setReaderChatMode(draftTarget, "codemap");
      setChatPage(positionKey);
      composerRef.current?.insertTextAtEnd(prompt, { ensureLeadingBoundary: true });
      return;
    }
    if (sendOpenMessage) {
      const { nodeId, record } = buildContextNote(repoName);
      if (typeof workspace.draftTarget !== "string" && nodeId)
        void recordReaderAction(workspace, { kind: "ask", nodeId });
      const attachContext = content.kind === "wiki-page" || content.kind === "tour";
      await sendOpenMessage(prompt, attachContext ? [record] : undefined);
      setChatPage(positionKey);
      return;
    }
    setChatPage(positionKey);
    composerRef.current?.insertTextAtEnd(prompt, { ensureLeadingBoundary: true });
  };

  const collapse = () => {
    setChatPage(null);
    setReading(null);
  };
  return (
    <>
      <section
        data-reader-focus={showChat ? "chat" : "page"}
        className="@container/reading absolute inset-0 z-20 flex min-h-0 flex-col bg-background data-[reader-focus=chat]:[&>[data-reader-scroll]]:opacity-60"
        aria-label={gt`Reading view`}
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
            size="sm"
            aria-label={gt`Collapse reading view`}
            title={gt`Back to conversation`}
            onClick={collapse}
          >
            <ChevronsDownUpIcon />
            <span className="hidden @lg/reading:inline">{gt`Back to conversation`}</span>
          </Button>
        </header>
        <div
          key={positionKey}
          ref={mountPage}
          data-reader-scroll=""
          className={
            content.kind === "tour"
              ? "min-h-0 flex-1 overflow-auto overscroll-contain"
              : "min-h-0 flex-1 overflow-auto overscroll-contain pb-28"
          }
          onPointerDown={() => {
            if (showChat) setChatPage(null);
          }}
        >
          <div className={content.kind === "tour" ? "h-full" : undefined}>
            <ReaderContentView
              workspace={workspace}
              content={content}
              open={open}
              onAsk={(text) => {
                setChatPage(positionKey);
                composerRef.current?.insertTextAtEnd(text, { ensureLeadingBoundary: true });
              }}
              onGenerate={
                generateMap &&
                (async (prompt, request) => {
                  await generateMap(prompt, request);
                  setChatPage(positionKey);
                })
              }
              workProgress={workProgress}
              modelPicker={modelPicker}
              onOpenProgress={() => setChatPage(positionKey)}
              onBackground={collapse}
            />
          </div>
        </div>
        {!showChat && !(content.kind === "codemaps" && !content.target) && (
          <ReaderFloatingChatBar
            draftTarget={draftTarget}
            repoName={repoName}
            isCodemapView={content.kind === "tour"}
            isWorking={isWorking}
            workProgress={workProgress}
            modelPicker={modelPicker}
            canSend={true}
            onSubmit={submitFloatingChat}
            onOpenConversation={() =>
              ask(
                activeNote ? noteSource(activeNote.anchor) : repoName,
                activeNote ? noteRecord(activeNote.anchor, activeNote) : undefined,
              )
            }
          />
        )}
        {!showChat && content.kind === "codemaps" && !content.target && workProgress?.working && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-4">
            <ReaderWorkProgressStrip
              progress={workProgress}
              onExpand={() => setChatPage(positionKey)}
              className="pointer-events-auto max-w-xl shadow-xl backdrop-blur-md"
            />
          </div>
        )}
      </section>
      {showChat && (
        <div
          data-reader-agent={typeof draftTarget === "string" ? "draft" : "thread"}
          style={
            typeof draftTarget === "string" ? { height: `calc(${inset}px + 2.75rem)` } : undefined
          }
          className="flex items-start rounded-2xl bg-popover shadow-2xl ring-1 ring-foreground/20"
        >
          <div className="flex h-10 w-full items-center justify-between border-b border-border ps-4 pe-2 text-sm font-medium">
            <span>{gt`Conversation`}</span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={gt`Minimize chat`}
              title={gt`Minimize chat`}
              onClick={() => setChatPage(null)}
            >
              <MinusIcon />
            </Button>
          </div>
        </div>
      )}
    </>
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
  const nodeId =
    note?.anchor.kind === "page"
      ? note.anchor.nodeId
      : content.kind === "wiki-page" || content.kind === "diagram"
        ? content.nodeId
        : undefined;
  const title =
    note?.anchor.kind === "code"
      ? noteSource(note.anchor)
      : note?.anchor.messageThread
        ? gt`Note on a reply`
        : displayName((data && findNode(data, nodeId)?.title) ?? "", fallback);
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
          <span className="hidden shrink-0 items-center gap-1 text-muted-foreground @xl/reading:flex">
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
