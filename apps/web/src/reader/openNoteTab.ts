import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRightPanelStore } from "../rightPanelStore";

export function openNoteTab(threadRef: ScopedThreadRef, noteId: string, title: string) {
  useRightPanelStore.getState().openReaderSurface(threadRef, {
    kind: "reader",
    subkind: "note",
    id: "reader:note:" + noteId,
    title,
    tabMode: "preview",
    content: { kind: "notes", noteId },
  });
}
