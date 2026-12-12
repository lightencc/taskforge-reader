import type { ReaderProjectionDiffInput, ReaderContentRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { readLocalStorageValue, useLocalStorage } from "../hooks/useLocalStorage";
import type { FileTabMode, RightPanelSurface, ThreadRightPanelState } from "../rightPanelStore";

const rememberPanel = "reader.rememberPanel";

export function useRememberPanel() {
  return useLocalStorage(rememberPanel, false, Schema.Boolean);
}

export function restorePanel(thread: ThreadRightPanelState) {
  if (
    thread.surfaces.some((s) => s.kind === "reader") &&
    !readLocalStorageValue(rememberPanel, false, Schema.Boolean)
  ) {
    thread.isOpen = false;
    delete thread.maximized;
  }
}
export function closeToRight(tabs: readonly RightPanelSurface[], index: number) {
  return tabs.filter((tab, i) => i <= index || !canCloseInBatch(tab));
}

export function canCloseInBatch(surface: RightPanelSurface) {
  return surface.kind !== "reader" || surface.tabMode !== "kept";
}

export function keepPinned(current: ThreadRightPanelState): ThreadRightPanelState {
  const surfaces = current.surfaces.filter((surface) => !canCloseInBatch(surface));
  if (surfaces.length === current.surfaces.length) return current;
  const active = surfaces.find((surface) => surface.id === current.activeSurfaceId) ?? surfaces[0];
  return {
    ...current,
    surfaces,
    isOpen: current.isOpen && !!active,
    activeSurfaceId: active?.id ?? null,
  };
}

export interface ReaderSurface {
  readonly kind: "reader";
  readonly id: string;
  readonly subkind: "coderef" | "page" | "note" | "projection-diff";
  readonly projectionDiff?: ReaderProjectionDiffInput;
  readonly tabMode?: FileTabMode;
  readonly path?: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly rev?: { readonly commit: string | null; readonly dirtyHash: string | null } | null;
  readonly status?: "exact" | "moved" | "changed" | "lost";
  readonly sym?: string | null;
  readonly snippetHash?: string | null;
  readonly snippet?: string | null;
  readonly contextBefore?: string | null;
  readonly contextAfter?: string | null;
  readonly nodeId?: string | null;
  readonly title?: string;
  readonly content?: ReaderContentRef;
  readonly revealRequestId?: number;
  readonly relocationReason?: string;
  readonly commitUnreachable?: boolean;
}

export type ReaderCodeRefTarget = Omit<ReaderSurface, "id" | "kind" | "subkind"> & {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly keepTab?: boolean;
};

export function readerCodeRefSurface({ keepTab, ...target }: ReaderCodeRefTarget): ReaderSurface {
  const id = JSON.stringify([
    target.path,
    target.startLine,
    target.endLine,
    target.rev?.commit,
    target.rev?.dirtyHash,
    target.nodeId,
  ]);
  return {
    ...target,
    id: `reader:coderef:${id}`,
    kind: "reader",
    subkind: "coderef",
    tabMode: keepTab ? "kept" : "preview",
  };
}

export function openReaderSurface(
  current: ThreadRightPanelState,
  next: ReaderSurface,
): ThreadRightPanelState {
  const existing = current.surfaces.find((entry) => entry.id === next.id);
  const preview = next.tabMode === "preview" && (!existing || isPreviewSurface(existing));
  const replaced = existing ?? (preview ? current.surfaces.find(isPreviewSurface) : undefined);
  const surface: ReaderSurface = {
    ...next,
    tabMode: preview ? "preview" : "kept",
    revealRequestId: (existing?.kind === "reader" ? (existing.revealRequestId ?? 0) : 0) + 1,
  };
  return {
    ...current,
    isOpen: true,
    activeSurfaceId: surface.id,
    surfaces: replaced
      ? current.surfaces.map((entry) => (entry === replaced ? surface : entry))
      : [...current.surfaces, surface],
  };
}

type FileSurface = Extract<RightPanelSurface, { kind: "file" }>;
export function isPreviewSurface(
  surface: RightPanelSurface,
): surface is (FileSurface | ReaderSurface) & { tabMode: "preview" } {
  return (
    (surface.kind === "reader" || (surface.kind === "file" && surface.attachment === undefined)) &&
    surface.tabMode === "preview"
  );
}

export function keptSurface(
  surface: (FileSurface | ReaderSurface) & { tabMode: "preview" },
): RightPanelSurface {
  if (surface.kind === "reader") return { ...surface, tabMode: "kept" };
  const { tabMode: _tabMode, ...kept } = surface;
  return kept;
}
