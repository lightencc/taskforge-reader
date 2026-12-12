import type { ReaderNoteEntry, ReaderNoteSelection } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { NotebookPenIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, useLayoutEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "~/components/ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";
import { noteTarget, type NoteHost, useHosts } from "./bridge";
import { noteQuote, noteSource } from "./noteContext";
import { ask, type NoteProps, useNotes } from "./notes";
import { capturePage, locatePage, pageIdentity, sourceSelector } from "./pageAnchor";
import { NoteDetail, NoteEditor } from "./ReaderNoteView";
import { NodeAmendment } from "./NodeAmendment";
import "./notes.css";

interface Overlay {
  left: number;
  top: number;
  content:
    | { mode: "view"; id: string }
    | {
        mode: "actions" | "add" | "right" | "evidence";
        selection: ReaderNoteSelection;
        id?: string;
      };
}

interface Mark {
  id: string;
  root: HTMLElement;
  status: ReaderNoteEntry["status"];
  range: Range | null;
}

function usePageMarks(notes: readonly ReaderNoteEntry[], { threadRef }: NoteProps["workspace"]) {
  const [snapshot, setSnapshot] = useState<{ notes: typeof notes; marks: Mark[] }>();
  const { threadId, environmentId } = threadRef;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Wiki cards and virtualized message rows mount outside the notes subtree.
  useEffect(() => {
    const pages = notes.filter((note) => note.anchor.kind === "page");
    if (!pages.length) return;
    const ids = new Set(pages.map((note) => note.anchor.nodeId));
    let frame = 0;
    const highlights = globalThis.CSS?.highlights;
    const highlight = highlights && new Highlight();
    function scan() {
      frame = 0;
      const found: Mark[] = [];
      highlight?.clear();
      for (const root of document.querySelectorAll<HTMLElement>(sourceSelector)) {
        const source = pageIdentity(root, { threadId, environmentId });
        if (!source || !ids.has(source.nodeId)) continue;
        for (const { anchor, id } of pages) {
          if (
            anchor.kind !== "page" ||
            anchor.nodeId !== source.nodeId ||
            anchor.messageThread !== source.messageThread
          )
            continue;
          const result = locatePage(root, anchor);
          if (result.range) highlight?.add(result.range);
          found.push({ id, root, ...result });
        }
      }
      setSnapshot({ notes, marks: found });
    }
    const observer = new MutationObserver((records) => {
      if (frame) return;
      for (const record of records) {
        const target =
          record.target instanceof Element ? record.target : record.target.parentElement;
        if (target?.closest("[data-reader-annotation]")) continue;
        const nodes = [...record.addedNodes, ...record.removedNodes];
        if (
          nodes.length &&
          nodes.every((n) => n instanceof Element && n.matches("[data-reader-annotation]"))
        )
          continue;
        const root = target?.closest<HTMLElement>(sourceSelector);
        if (
          record.type === "attributes" ||
          (root && ids.has(root.dataset.readerNodeId ?? root.dataset.assistantCitationSource)) ||
          nodes.some(
            (n) =>
              n instanceof Element &&
              (n.matches(sourceSelector) || n.querySelector(sourceSelector)),
          )
        ) {
          frame = requestAnimationFrame(scan);
          return;
        }
      }
    });
    frame = requestAnimationFrame(scan);
    if (highlight) highlights.set("reader-note", highlight);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-reader-node-id", "data-assistant-citation-source"],
    });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      if (highlight && highlights.get("reader-note") === highlight)
        highlights.delete("reader-note");
    };
  }, [notes, threadId, environmentId]);
  return snapshot?.notes === notes ? snapshot.marks : [];
}

export function ReaderSelectionHost(props: NoteProps) {
  const { workspace } = props;
  return (
    <SelectionLayer
      key={JSON.stringify([
        workspace.threadRef,
        workspace.projectId,
        workspace.workspaceRoot,
        workspace.draftTarget,
      ])}
      {...props}
    />
  );
}

function InlineNote({
  block,
  root,
  children,
}: {
  block: Element | null;
  root: HTMLElement;
  children: ReactNode;
}) {
  const [host] = useState(() => {
    const marker = document.createElement("div");
    marker.dataset.readerAnnotation = "";
    return marker;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Markdown owns its HTML. Mount beside the selected paragraph so React never portals into its innerHTML.
  useLayoutEffect(() => {
    if (block && block !== root && root.contains(block)) block.after(host);
    else root.append(host);
    return () => host.remove();
  }, [block, root, host]);
  return createPortal(children, host);
}

function SelectionLayer(props: NoteProps) {
  const { workspace, openNoteTab } = props;
  const { notes, canEdit } = useNotes(workspace);
  const gt = useGT();
  const marks = usePageMarks(notes, workspace);
  const entries = notes.map((note) => {
    const mark = marks.find((m) => m.id === note.id);
    return mark ? { ...note, status: mark.status } : note;
  });
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const locating = useRef<string | null>(null);
  const position = useRef({ left: 0, top: 0 });

  function show(content: Overlay["content"], at?: { left: number; top: number }) {
    const point = at ?? position.current;
    setOverlay({
      content,
      left: point.left,
      top: point.top + 8,
    });
  }

  const select = useStableCallback<Parameters<NoteHost["select"]>, void>((selection, mode) => {
    if (moving) {
      show({ mode: "add", selection, id: moving });
      setMoving(null);
    } else show({ mode, selection });
  });
  const edit = useStableCallback((note: ReaderNoteEntry, rect: DOMRect) =>
    show({ mode: "view", id: note.id }, { left: rect.left, top: rect.bottom }),
  );
  const reveal = useStableCallback(() => {
    const mark = marks.find((m) => m.id === locating.current);
    if (!mark) return;
    mark.range?.startContainer.parentElement?.scrollIntoView({ block: "center" });
    locating.current = null;
  });

  const key = noteTarget(workspace.draftTarget);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Code and diff panels live in separate branches of the React tree.
  useEffect(() => {
    reveal();
    const host: NoteHost = {
      notes: entries,
      canEdit,
      select,
      edit,
      reattach: (note) => setMoving(note.id),
      locate: (id) => {
        locating.current = id;
        reveal();
      },
    };
    useHosts.setState({ [key]: host });
    return () => {
      if (useHosts.getState()[key] === host) useHosts.setState({ [key]: undefined });
    };
  }, [key, entries, canEdit, select, edit, reveal]);

  const onSelect = useStableCallback((event?: PointerEvent) => {
    if (event?.target instanceof Element && event.target.closest("[data-reader-annotation]"))
      return;
    if (overlay && overlay.content.mode !== "actions") return;
    const selection = document.getSelection();
    if (selection?.rangeCount !== 1 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const page = capturePage(range, workspace.threadRef);
    if (!page) return;
    const rect = range.getBoundingClientRect();
    position.current = { left: rect.left, top: rect.bottom };
    select(page, "actions");
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native selection events span the timeline, Wiki and shadow DOM code views.
  useEffect(() => {
    function pointer(event: PointerEvent) {
      position.current = { left: event.clientX, top: event.clientY };
      if (event.target instanceof Element && event.target.closest("[data-reader-annotation]"))
        return;
      setOverlay((state) =>
        state?.content.mode === "actions" || state?.content.mode === "view" ? null : state,
      );
    }
    function keydown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      setOverlay(null);
      setMoving(null);
      locating.current = null;
    }
    function release(event: KeyboardEvent) {
      if (event.key === "Shift") onSelect();
    }
    document.addEventListener("pointerdown", pointer, true);
    document.addEventListener("pointerup", onSelect);
    document.addEventListener("keydown", keydown);
    document.addEventListener("keyup", release);
    return () => {
      document.removeEventListener("pointerdown", pointer, true);
      document.removeEventListener("pointerup", onSelect);
      document.removeEventListener("keydown", keydown);
      document.removeEventListener("keyup", release);
    };
  }, [onSelect]);

  const content = overlay?.content;
  const current = entries.find((n) => n.id === content?.id);
  const close = () => setOverlay(null);
  return (
    <>
      {marks.map(({ id, root, range }) => {
        const note = entries.find((n) => n.id === id);
        if (!range || !note) return null;
        const block = range.endContainer.parentElement?.closest("p,li,blockquote,pre");
        return (
          <InlineNote
            key={id + (root.closest("[data-right-panel-surface-content]") ? ":panel" : ":center")}
            block={block ?? null}
            root={root}
          >
            <button
              data-reader-annotation=""
              type="button"
              className="my-1 flex max-w-full items-start gap-1.5 rounded-md border-s-2 border-warning/70 bg-warning/10 px-2 py-1 text-start text-xs font-normal hover:bg-warning/20"
              onClick={(event) => {
                event.stopPropagation();
                edit(note, event.currentTarget.getBoundingClientRect());
              }}
            >
              <NotebookPenIcon className="size-3.5 shrink-0" />
              <span className="line-clamp-2 wrap-anywhere">{note.body}</span>
            </button>
          </InlineNote>
        );
      })}
      {moving &&
        createPortal(
          <div
            data-reader-annotation=""
            className="fixed inset-x-2 bottom-8 z-[60] mx-auto flex w-fit max-w-[calc(100vw-1rem)] items-center gap-2 rounded-lg border bg-popover p-2 text-xs text-popover-foreground shadow"
          >
            {gt`Select a new passage or code range to reattach this note.`}
            <Button size="xs" variant="ghost" onClick={() => setMoving(null)}>{gt`Cancel`}</Button>
          </div>,
          document.body,
        )}
      {content &&
        overlay &&
        createPortal(
          <div
            data-reader-annotation=""
            role="dialog"
            aria-label={content.mode === "actions" ? gt`Selection actions` : gt`Selection note`}
            className="fixed z-[60] grid max-h-[min(70vh,28rem)] w-[min(21rem,calc(100vw-1rem))] grid-cols-1 gap-2 overflow-auto rounded-xl border bg-popover p-2.5 text-popover-foreground shadow-lg"
            style={{
              left: `clamp(8px, ${overlay.left}px, 100vw - 21rem - 8px)`,
              top: `clamp(8px, ${overlay.top}px, 100vh - ${content.mode === "actions" ? "7rem" : "min(70vh, 28rem)"} - 8px)`,
            }}
          >
            {content.mode === "view" ? (
              current && <NoteDetail key={current.id} {...props} note={current} close={close} />
            ) : noteQuote(content.selection).length > 8000 ||
              !noteQuote(content.selection).trim() ? (
              <>
                <p className="text-xs">{gt`Select between 1 and 8,000 characters.`}</p>
                <Button size="xs" onClick={close}>{gt`Close`}</Button>
              </>
            ) : content.mode === "evidence" ? (
              <NodeAmendment
                workspace={workspace}
                open={props.open}
                nodeId={content.selection.nodeId}
                evidence={content.selection}
                close={close}
              />
            ) : content.mode === "actions" ? (
              <div className="flex flex-wrap items-center gap-1">
                {canEdit && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => show({ ...content, mode: "add" }, overlay)}
                  >{gt`Add note`}</Button>
                )}
                <Button
                  size="xs"
                  onClick={(event) => {
                    ask(workspace, content.selection, event.currentTarget);
                    close();
                  }}
                >{gt`Ask AI`}</Button>
                {canEdit && (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => show({ ...content, mode: "right" }, overlay)}
                  >{gt`Note in right panel`}</Button>
                )}
                <div className="ms-auto">
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Close`}
                    onClick={close}
                  >
                    <XIcon />
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="text-xs font-medium">
                  {content.id
                    ? gt`Reattach note`
                    : content.mode === "right"
                      ? gt`Note in right panel`
                      : gt`Add note`}
                </div>
                <blockquote className="line-clamp-3 border-s-2 border-warning/60 ps-2 text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                  {content.selection.kind === "code"
                    ? content.selection.snippet
                    : content.selection.quote}
                </blockquote>
                <NoteEditor
                  workspace={workspace}
                  note={current}
                  selection={content.selection}
                  onClose={close}
                  onSave={(id) => {
                    if (content.mode === "right") {
                      const source = content.selection;
                      openNoteTab(
                        id,
                        source.kind === "code"
                          ? noteSource(source)
                          : source.messageThread
                            ? gt`AI response`
                            : source.quote.slice(0, 60),
                      );
                    }
                    close();
                  }}
                />
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
