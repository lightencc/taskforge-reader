import { recordReaderAction } from "../paths/commands";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  READER_WS_METHODS,
  type ProjectId,
  type ReaderNoteEntry,
  type ReaderNoteSelection,
  type ReaderShareNoteInput,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Stream from "effect/Stream";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { mergeReaderRecords } from "../readerCodeRefContext";
import { noteRecord } from "./noteContext";

export interface NoteProps {
  workspace: {
    threadRef: ScopedThreadRef;
    projectId: ProjectId;
    workspaceRoot: string;
    draftTarget: ComposerThreadTarget;
  };
  open: (ref: { kind: "notes"; noteId?: string } | { kind: "wiki-page"; nodeId: string }) => void;
  openNoteTab: (noteId: string, title: string) => void;
}

const subscription = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  tag: READER_WS_METHODS.subscribeNotes,
  label: "reader:notes",
  idleTtlMs: 0,
  transform: (stream) => stream.pipe(Stream.rechunk(1)),
});
const save = createEnvironmentRpcCommand(connectionAtomRuntime, {
  tag: READER_WS_METHODS.saveNote,
  label: "reader:save-note",
});
const remove = createEnvironmentRpcCommand(connectionAtomRuntime, {
  tag: READER_WS_METHODS.deleteNote,
  label: "reader:delete-note",
});
const share = createEnvironmentRpcCommand(connectionAtomRuntime, {
  tag: READER_WS_METHODS.shareNote,
  label: "reader:share-note",
});

const empty: readonly ReaderNoteEntry[] = [];
export function useNotes({
  threadRef,
  projectId,
  workspaceRoot,
  draftTarget,
}: NoteProps["workspace"]) {
  const { environmentId, threadId } = threadRef;
  const scope = {
    projectId,
    workspaceRoot,
    ...(typeof draftTarget === "string" ? {} : { threadId }),
  };
  const atom = subscription({ environmentId, input: scope });
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const canEdit = useAtomValue(save.permissionAtom(environmentId));
  return {
    canEdit,
    refresh,
    loading: AsyncResult.isInitial(result),
    failed: AsyncResult.isFailure(result),
    notes: AsyncResult.isSuccess(result) ? result.value : empty,
    async saveNote(body: string, selection?: ReaderNoteSelection, id?: string) {
      const input = { ...scope, body, ...(selection ? { selection } : {}), ...(id ? { id } : {}) };
      const exit = await runAtomCommand(
        appAtomRegistry,
        save,
        { environmentId, input },
        { reportFailure: false },
      );
      if (exit._tag === "Failure") throw squashAtomCommandFailure(exit);
      if (!id && selection && typeof draftTarget !== "string") {
        void recordReaderAction(
          { threadRef, projectId, workspaceRoot, draftTarget },
          {
            kind: "note",
            noteId: exit.value,
            ...(selection.nodeId ? { nodeId: selection.nodeId } : {}),
            ...(selection.kind === "code"
              ? {
                  anchors: [
                    {
                      path: selection.path,
                      startLine: selection.range[0],
                      endLine: selection.range[1],
                    },
                  ],
                }
              : {}),
          },
        );
      }
      return exit.value;
    },
    async deleteNote(id: string) {
      const exit = await runAtomCommand(
        appAtomRegistry,
        remove,
        { environmentId, input: { ...scope, id } },
        { reportFailure: false },
      );
      if (exit._tag === "Failure") throw squashAtomCommandFailure(exit);
    },
    async shareNote(id: string, action: ReaderShareNoteInput["action"]) {
      const exit = await runAtomCommand(
        appAtomRegistry,
        share,
        { environmentId, input: { ...scope, id, action } },
        { reportFailure: false },
      );
      if (exit._tag === "Failure") throw squashAtomCommandFailure(exit);
    },
  };
}

export function ask(
  workspace: NoteProps["workspace"],
  items: readonly ReaderNoteEntry[] | ReaderNoteSelection,
  target: HTMLElement,
) {
  const records =
    "kind" in items ? [noteRecord(items)] : items.map((note) => noteRecord(note.anchor, note));
  mergeReaderRecords(workspace.draftTarget, records, true);
  const panel = useRightPanelStore.getState();
  panel.setMaximized(workspace.threadRef, false);
  if (target.closest('[data-preview-panel-mode="sheet"]')) panel.close(workspace.threadRef);
  requestWorkspaceFocus({ area: "composer", selector: '[contenteditable="true"]' });
}
