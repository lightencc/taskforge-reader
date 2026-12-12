import type { ReaderNoteEntry, ReaderNoteSelection } from "@t3tools/contracts";
import { create } from "zustand";
import type { ComposerThreadTarget } from "~/composerDraftStore";

export function noteTarget(target: ComposerThreadTarget) {
  return JSON.stringify(
    typeof target === "string" ? target : [target.environmentId, target.threadId],
  );
}

export interface NoteHost {
  readonly notes: readonly ReaderNoteEntry[];
  readonly canEdit: boolean;
  readonly select: (
    selection: ReaderNoteSelection,
    mode: "actions" | "add" | "right" | "evidence",
  ) => void;
  readonly edit: (note: ReaderNoteEntry, rect: DOMRect) => void;
  readonly reattach: (note: ReaderNoteEntry) => void;
  readonly locate: (id: string) => void;
}

export const useHosts = create<Record<string, NoteHost | undefined>>(() => ({}));

export function useNoteHost(target: ComposerThreadTarget) {
  return useHosts((hosts) => hosts[noteTarget(target)]);
}
