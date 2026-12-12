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
    pending: gt`Open source to verify`,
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
    <div className="grid gap-2">
      <Textarea
        autoFocus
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
          {note?.visibility === "shared" ? gt`Updates the shared file` : gt`Personal`}
        </span>
        <Button
          size="xs"
          variant="ghost"
          disabled={action.busy}
          onClick={onClose}
        >{gt`Cancel`}</Button>
        <Button
          size="xs"
          disabled={!canEdit || action.busy || !body.trim()}
          onClick={submit}
        >{gt`Save`}</Button>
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
  const source = noteSource(anchor);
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
  return (
    <article className="grid min-w-0 gap-3 text-sm wrap-anywhere">
      <header className="flex flex-wrap items-center gap-1.5 text-xs">
        <strong className="min-w-0 flex-1 font-mono">{source}</strong>
        {close && <Button variant="ghost" size="xs" onClick={close}>{gt`Close`}</Button>}
      </header>
      <div className="flex flex-wrap gap-1">
        <Badge
          variant={
            note.status === "lost" ? "error" : note.status === "changed" ? "warning" : "outline"
          }
        >
          {labels[note.status ?? "pending"]}
        </Badge>
        <Badge variant="outline">{shared ? gt`Team` : gt`Personal`}</Badge>
        {note.sharedWithAI && <Badge variant="info">{gt`Shared with AI`}</Badge>}
      </div>
      {note.status === "moved" && note.resolvedRange && (
        <code className="text-xs">
          {note.resolvedPath}:{note.resolvedRange.join("–")}
        </code>
      )}
      <blockquote className="max-h-44 overflow-auto border-s-2 border-warning/60 ps-3 text-xs whitespace-pre-wrap text-muted-foreground">
        {noteQuote(anchor)}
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
          <p className="whitespace-pre-wrap">{note.body}</p>
          <div className="text-xs text-muted-foreground">{note.author}</div>
          <div className="flex flex-wrap gap-1">
            <Button
              size="xs"
              onClick={(e) => {
                ask(workspace, [note], e.currentTarget);
                close?.();
              }}
            >{gt`Ask AI`}</Button>
            {canEdit && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => setProposing(true)}
              >{gt`Propose as page summary`}</Button>
            )}
            {editable && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => setEditing(true)}
              >{gt`Edit`}</Button>
            )}
            <Button
              size="xs"
              variant="outline"
              onClick={locate}
              disabled={anchor.kind === "code" && note.status === "lost"}
            >
              <LocateFixedIcon />
              {gt`Locate`}
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                openNoteTab(note.id, source);
                close?.();
              }}
            >
              <PanelRightOpenIcon />
              {gt`Open in right panel`}
            </Button>
          </div>
          {editable && (
            <div className="flex flex-wrap gap-1 border-t pt-2">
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
              {host && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    close?.();
                    host.reattach(note);
                  }}
                >{gt`Reattach`}</Button>
              )}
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
                  variant="ghost"
                  onClick={() => setDeleting(true)}
                >{gt`Delete`}</Button>
              )}
            </div>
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

function ReaderNotesList(props: NoteProps) {
  const { workspace, open } = props;
  const gt = useGT();
  const labels = useLabels();
  const action = useAction();
  const { notes, canEdit, shareNote, loading, failed, refresh } = useEntries(workspace);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [selected, setSelected] = useState<string[]>([]);
  const filter = query.toLowerCase().trim();
  const entries = notes.filter(
    (n) =>
      (status === "all" || n.status === status) &&
      (noteSource(n.anchor) + " " + n.body).toLowerCase().includes(filter),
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
  };
  return (
    <section aria-label={gt`Notes`} className="grid min-w-0 gap-2 text-xs">
      <div className="flex items-center gap-1">
        <strong className="me-auto">
          {gt`Notes`} · {notes.length}
        </strong>
        <Button size="icon-xs" variant="ghost" aria-label={gt`Refresh notes`} onClick={refresh}>
          <RefreshCwIcon />
        </Button>
      </div>
      {failed ? (
        <span role="alert">{gt`Could not load notes.`}</span>
      ) : loading ? (
        <span>{gt`Loading notes…`}</span>
      ) : notes.length === 0 ? (
        <p className="text-muted-foreground">{gt`Select text or code to add a note.`}</p>
      ) : (
        <>
          <Input
            size="compact"
            type="search"
            placeholder={gt`Filter by page, file or note`}
            aria-label={gt`Filter notes`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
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
                >{gt`Share with team`}</Button>
              )}
            </div>
          )}
          {action.error}
          {Array.from(groups, ([name, group]) => (
            <div key={name} className="grid min-w-0 gap-1">
              <h4 className="font-mono wrap-anywhere text-muted-foreground">{name}</h4>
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
                    <span className="line-clamp-2 wrap-anywhere">{note.body}</span>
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
  const { notes, loading, failed } = useEntries(props.workspace);
  const note = notes.find((entry) => entry.id === noteId);
  return (
    <div className="min-h-0 overflow-auto p-3">
      {!noteId ? (
        <ReaderNotesList {...props} />
      ) : note ? (
        <NoteDetail key={note.id} {...props} note={note} />
      ) : (
        <p className="text-xs text-muted-foreground">
          {loading
            ? gt`Loading notes…`
            : failed
              ? gt`Could not load notes.`
              : gt`Note unavailable.`}
        </p>
      )}
    </div>
  );
}
