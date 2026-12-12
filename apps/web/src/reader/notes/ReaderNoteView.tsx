import { MessageId, type ReaderNoteEntry, type ReaderNoteSelection } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { LocateFixedIcon, PanelRightOpenIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { assistantCitationNavigation } from "~/lib/assistantCitationNavigation";
import { useRightPanelStore } from "~/rightPanelStore";
import { findNode, useModel } from "../model/model";
import { NodeAmendment } from "./NodeAmendment";
import { useNoteHost } from "./bridge";
import { noteQuote, noteSource } from "./noteContext";
import { ask, type NoteProps, useNotes } from "./notes";
import { pageSelector } from "./pageAnchor";

function useLabels() {
  const gt = useGT();
  return {
    exact: gt`Exact`,
    moved: gt`Moved`,
    changed: gt`Needs review`,
    lost: gt`Stale / Lost`,
    pending: gt`Not yet verified`,
  };
}

function useAction() {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return {
    busy,
    error: failed && (
      <p
        role="alert"
        className="text-xs text-destructive"
      >{gt`Could not update this note. Refresh and try again.`}</p>
    ),
    async run(action: () => Promise<void>) {
      setBusy(true);
      setFailed(false);
      try {
        await action();
      } catch {
        setFailed(true);
      }
      setBusy(false);
    },
  };
}

export function NoteEditor({
  workspace,
  note,
  selection,
  onClose,
  onSave,
}: {
  workspace: NoteProps["workspace"];
  note?: ReaderNoteEntry | undefined;
  selection?: ReaderNoteSelection | undefined;
  onClose: () => void;
  onSave: (id: string) => void;
}) {
  const gt = useGT();
  const [body, setBody] = useState(note?.body ?? "");
  const { saveNote, canEdit } = useNotes(workspace);
  const action = useAction();
  const submit = () => {
    if (body.trim() && canEdit && !action.busy)
      void action.run(async () => {
        onSave(await saveNote(body, selection, note?.id));
      });
  };
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <Textarea
        autoFocus
        disabled={action.busy}
        size="sm"
        rows={3}
        aria-label={gt`Note text`}
        placeholder={gt`Write a note…`}
        value={body}
        maxLength={8000}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submit();
          }
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      />
      <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs">
        <span className="me-auto text-muted-foreground">
          {note?.visibility === "shared" ? gt`Updates the shared file` : gt`Private to you`}
        </span>
        <Button
          size="xs"
          variant="ghost"
          disabled={action.busy}
          onClick={onClose}
        >{gt`Cancel`}</Button>
        <Button size="xs" disabled={!canEdit || action.busy || !body.trim()} onClick={submit}>
          {action.busy ? gt`Saving…` : gt`Save`}
        </Button>
      </div>
      {action.error}
    </div>
  );
}

export function NoteDetail(props: NoteProps & { note: ReaderNoteEntry; close?: () => void }) {
  const { note, workspace, open, openNoteTab, close } = props;
  const { anchor } = note;
  const labels = useLabels();
  const gt = useGT();
  const navigate = useNavigate();
  const host = useNoteHost(workspace.draftTarget);
  const { canEdit, shareNote, deleteNote } = useNotes(workspace);
  const editable = canEdit && note.editable;
  const [editing, setEditing] = useState(false);
  const [proposing, setProposing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const action = useAction();
  const { data: model } = useModel(workspace);
  const source =
    anchor.kind === "code"
      ? noteSource(anchor)
      : anchor.messageThread
        ? gt`AI response`
        : (model && findNode(model, anchor.nodeId)?.title) || anchor.nodeId;
  function locate() {
    const { threadRef } = workspace;
    close?.();
    if (anchor.kind === "code") {
      useRightPanelStore.getState().openReaderCodeRef(threadRef, {
        path: anchor.path,
        startLine: anchor.range[0],
        endLine: anchor.range[1],
        snippet: anchor.snippet,
        snippetHash: anchor.snippetHash,
        rev: anchor.rev,
        ...(anchor.sym && { sym: anchor.sym }),
        ...(anchor.contextBefore && { contextBefore: anchor.contextBefore }),
        ...(anchor.contextAfter && { contextAfter: anchor.contextAfter }),
        ...(anchor.nodeId && { nodeId: anchor.nodeId }),
      });
    } else if (anchor.messageThread) {
      void navigate(
        assistantCitationNavigation(
          {
            ...pageSelector(anchor),
            version: 1,
            environmentId: threadRef.environmentId,
            threadId: anchor.messageThread,
            messageId: MessageId.make(anchor.nodeId),
          },
          null,
        ),
      );
    } else {
      host?.locate(note.id);
      open({ kind: "wiki-page", nodeId: anchor.nodeId });
    }
  }
  const shared = note.visibility === "shared";
  const needsRepair = note.status === "lost" || note.status === "changed";
  const reattach = editable && host && (
    <Button
      size="xs"
      variant={needsRepair ? "outline" : "ghost"}
      onClick={() => {
        close?.();
        host.reattach(note);
      }}
    >{gt`Reattach`}</Button>
  );
  return (
    <article className="grid min-w-0 grid-cols-1 gap-3 text-sm wrap-anywhere">
      <header className="flex flex-wrap items-center gap-1.5 text-xs">
        <strong className="min-w-0 font-medium">{source}</strong>
        <Badge
          variant={
            note.status === "lost" ? "error" : note.status === "changed" ? "warning" : "outline"
          }
        >
          {labels[note.status ?? "pending"]}
        </Badge>
        <span className="text-muted-foreground">{shared ? gt`Team` : gt`Personal`}</span>
        {note.sharedWithAI && <Badge variant="info">{gt`Shared with AI`}</Badge>}
        {close && (
          <div className="ms-auto">
            <Button variant="ghost" size="xs" onClick={close}>{gt`Close`}</Button>
          </div>
        )}
      </header>
      {note.status === "lost" && (
        <p className="text-xs text-warning-foreground">{gt`The original selection is missing. The saved text is shown below.`}</p>
      )}
      {note.status === "changed" && (
        <p className="text-xs text-warning-foreground">{gt`The source has changed. Check it against the saved text below.`}</p>
      )}
      {note.status === "moved" && note.resolvedRange && (
        <code className="text-xs text-muted-foreground">
          → {note.resolvedPath ?? source}:{note.resolvedRange.join("–")}
        </code>
      )}
      <blockquote className="max-h-44 overflow-auto border-s-2 border-warning/60 ps-3 text-xs whitespace-pre-wrap text-muted-foreground">
        {anchor.kind === "code" ? <code>{noteQuote(anchor)}</code> : anchor.quote}
      </blockquote>
      {proposing ? (
        <NodeAmendment
          workspace={workspace}
          open={open}
          nodeId={anchor.kind === "page" && anchor.messageThread ? undefined : anchor.nodeId}
          summary={note.body}
          close={() => setProposing(false)}
          onSaved={close}
        />
      ) : editing ? (
        <NoteEditor
          workspace={workspace}
          note={note}
          onClose={() => setEditing(false)}
          onSave={() => setEditing(false)}
        />
      ) : (
        <>
          <p className="leading-relaxed whitespace-pre-wrap">{note.body}</p>
          <div className="truncate text-xs text-muted-foreground">
            {note.author.replace(/\s*<[^>]+>$/, "") || note.author}
          </div>
          <div className="flex flex-wrap gap-1">
            <Button
              size="xs"
              onClick={(e) => {
                ask(workspace, [note], e.currentTarget);
                close?.();
              }}
            >{gt`Ask AI`}</Button>
            {editable && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => setEditing(true)}
              >{gt`Edit`}</Button>
            )}
            {!(anchor.kind === "code" && note.status === "lost") && (
              <Button size="xs" variant="ghost" onClick={locate}>
                <LocateFixedIcon />
                {gt`Locate`}
              </Button>
            )}
            <div className="in-[[data-right-panel-surface-content]]:hidden">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  openNoteTab(note.id, source);
                  close?.();
                }}
              >
                <PanelRightOpenIcon />
                {gt`Open in right panel`}
              </Button>
            </div>
            {needsRepair && reattach}
          </div>
          {canEdit && (
            <details className="border-t pt-2 text-xs">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                {editable ? gt`Sharing and more actions` : gt`More actions`}
              </summary>
              {editable && (
                <p className="mt-2 text-muted-foreground">
                  {shared
                    ? gt`Team members can read this note in the repository.`
                    : gt`Sharing saves this note in the repository for your team.`}
                </p>
              )}
              <div className="mt-1 flex flex-wrap gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setProposing(true)}
                >{gt`Propose as page summary`}</Button>
                {editable && (
                  <>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={action.busy}
                      onClick={() =>
                        void action.run(() => shareNote(note.id, shared ? "withdraw" : "share"))
                      }
                    >
                      {shared ? gt`Withdraw from team` : gt`Share with team`}
                    </Button>
                    {shared && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={action.busy}
                        onClick={() =>
                          void action.run(() =>
                            shareNote(note.id, note.sharedWithAI ? "revokeAI" : "allowAI"),
                          )
                        }
                      >
                        {note.sharedWithAI ? gt`Revoke AI access` : gt`Allow AI to read`}
                      </Button>
                    )}
                    {!needsRepair && reattach}
                    {deleting ? (
                      <>
                        <Button
                          size="xs"
                          variant="destructive"
                          disabled={action.busy}
                          onClick={() =>
                            void action.run(async () => {
                              await deleteNote(note.id);
                              if (close) close();
                              else open({ kind: "notes" });
                            })
                          }
                        >{gt`Confirm deletion`}</Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => setDeleting(false)}
                        >{gt`Cancel`}</Button>
                      </>
                    ) : (
                      <Button
                        size="xs"
                        variant="ghost-destructive"
                        onClick={() => setDeleting(true)}
                      >{gt`Delete`}</Button>
                    )}
                  </>
                )}
              </div>
            </details>
          )}
        </>
      )}
      {action.error}
    </article>
  );
}

function useEntries(workspace: NoteProps["workspace"]) {
  const state = useNotes(workspace);
  const host = useNoteHost(workspace.draftTarget);
  const notes = state.notes.map((note) => {
    if (note.anchor.kind !== "page") return note;
    const marked = host?.notes.find(
      (item) => item.id === note.id && item.updatedAt === note.updatedAt,
    );
    return marked ? { ...note, status: marked.status } : note;
  });
  return { ...state, notes };
}

function ReaderNotesList(props: NoteProps & { entries: ReturnType<typeof useEntries> }) {
  const { workspace, open } = props;
  const gt = useGT();
  const labels = useLabels();
  const action = useAction();
  const { notes, canEdit, shareNote, loading, failed, refresh } = props.entries;
  const { data: model } = useModel(workspace);
  const pageTitles = new Map(model?.nodes.map((node) => [node.id, node.title]));
  function sourceLabel(anchor: ReaderNoteEntry["anchor"]) {
    if (anchor.kind === "code") return anchor.path;
    return anchor.messageThread ? gt`AI response` : pageTitles.get(anchor.nodeId) || anchor.nodeId;
  }
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [selected, setSelected] = useState<string[]>([]);
  const filter = query.toLowerCase().trim();
  const entries = notes.filter(
    (n) =>
      (status === "all" || (n.status ?? "pending") === status) &&
      (sourceLabel(n.anchor) + " " + noteSource(n.anchor) + " " + n.body)
        .toLowerCase()
        .includes(filter),
  );
  const groups = new Map<string, ReaderNoteEntry[]>();
  for (const note of entries) {
    const name = note.anchor.kind === "code" ? note.anchor.path : note.anchor.nodeId;
    const group = groups.get(name);
    if (group) group.push(note);
    else groups.set(name, [note]);
  }
  const checked = entries.filter((n) => selected.includes(n.id));
  const personal = checked.filter((n) => n.visibility === "personal" && n.editable);
  const choices = {
    all: gt`All states`,
    exact: labels.exact,
    moved: labels.moved,
    changed: labels.changed,
    lost: labels.lost,
    pending: labels.pending,
  };
  return (
    <section aria-label={gt`Notes`} className="grid min-w-0 grid-cols-1 gap-3 text-xs">
      <div className="flex items-center gap-1">
        <strong className="me-auto text-sm font-medium">
          {gt`Notes`} ·{" "}
          {entries.length === notes.length ? notes.length : `${entries.length}/${notes.length}`}
        </strong>
        <Button size="icon-xs" variant="ghost" aria-label={gt`Refresh notes`} onClick={refresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      {failed ? (
        <span role="alert">{gt`Could not load notes.`}</span>
      ) : loading ? (
        <span role="status">{gt`Loading notes…`}</span>
      ) : notes.length === 0 ? (
        <div className="space-y-1 py-4">
          <p className="text-sm font-medium">{gt`No notes yet`}</p>
          <p className="text-muted-foreground">
            {canEdit
              ? gt`Select text in a Wiki page, AI response, code or diff, then choose “Add note”.`
              : gt`Shared notes will appear here.`}
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            <div className="min-w-0 flex-1 basis-52">
              <Input
                size="compact"
                type="search"
                placeholder={gt`Filter by page, file or note`}
                aria-label={gt`Filter notes`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="min-w-0 grow basis-32">
              <Select items={choices} value={status} onValueChange={(v) => setStatus(v ?? "all")}>
                <SelectTrigger size="compact" aria-label={gt`Note status`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {Object.entries(choices).map(([key, label]) => (
                    <SelectItem key={key} value={key}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>
          {entries.length === 0 && (
            <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
              {gt`No matching notes.`}
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setQuery("");
                  setStatus("all");
                }}
              >{gt`Clear filters`}</Button>
            </div>
          )}
          {checked.length > 0 && (
            <div className="flex flex-wrap gap-1">
              <Button
                size="xs"
                onClick={(e) => {
                  ask(workspace, checked, e.currentTarget);
                  setSelected([]);
                }}
              >
                {gt`Ask AI`} · {checked.length}
              </Button>
              {canEdit && personal.length > 0 && (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={action.busy}
                  onClick={() =>
                    void action.run(async () => {
                      for (const n of personal) await shareNote(n.id, "share");
                      setSelected([]);
                    })
                  }
                >
                  {gt`Share with team`} · {personal.length}
                </Button>
              )}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => setSelected([])}
              >{gt`Clear selection`}</Button>
            </div>
          )}
          {action.error}
          {Array.from(groups, ([name, group]) => (
            <div key={name} className="grid min-w-0 gap-1">
              <h4 className="font-medium wrap-anywhere text-muted-foreground">
                {sourceLabel(group[0]!.anchor)}
              </h4>
              {group.map((note) => (
                <div key={note.id} className="flex items-center gap-2">
                  <Checkbox
                    aria-label={note.body.slice(0, 80)}
                    checked={selected.includes(note.id)}
                    onCheckedChange={(value) =>
                      setSelected(
                        value ? [...selected, note.id] : selected.filter((id) => id !== note.id),
                      )
                    }
                  />
                  <button
                    type="button"
                    className="min-w-0 flex-1 rounded-md px-1.5 py-1 text-start hover:bg-accent"
                    onClick={() => open({ kind: "notes", noteId: note.id })}
                  >
                    <span className="line-clamp-2 text-sm wrap-anywhere">{note.body}</span>
                    <span className="text-muted-foreground">
                      {labels[note.status ?? "pending"]} ·{" "}
                      {note.visibility === "shared" ? gt`Team` : gt`Personal`}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

export function ReaderNoteView({ noteId, ...props }: NoteProps & { noteId?: string | undefined }) {
  const gt = useGT();
  const entries = useEntries(props.workspace);
  const { notes, loading, failed, refresh } = entries;
  const note = notes.find((entry) => entry.id === noteId);
  return (
    <div className="mx-auto min-h-0 w-full max-w-3xl overflow-auto p-3">
      {!noteId ? (
        <ReaderNotesList {...props} entries={entries} />
      ) : note ? (
        <NoteDetail key={note.id} {...props} note={note} />
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <p role={failed ? "alert" : "status"}>
            {loading
              ? gt`Loading notes…`
              : failed
                ? gt`Could not load notes.`
                : gt`Note unavailable.`}
          </p>
          {failed ? (
            <Button size="xs" variant="outline" onClick={refresh}>{gt`Retry`}</Button>
          ) : (
            !loading && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => props.open({ kind: "notes" })}
              >{gt`All notes`}</Button>
            )
          )}
        </div>
      )}
    </div>
  );
}
