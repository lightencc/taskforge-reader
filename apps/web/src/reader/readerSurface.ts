import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  ReaderProjectionDiffInput,
  ReaderContentRef,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { StoreApi } from "zustand";
import { readLocalStorageValue, useLocalStorage } from "../hooks/useLocalStorage";
import type {
  FileTabMode,
  RightPanelStoreState as PanelState,
  RightPanelSurface,
  ThreadRightPanelState,
} from "../rightPanelStore";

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

export function otherTabs(tabs: readonly RightPanelSurface[], surface: RightPanelSurface) {
  return tabs.filter((entry) => entry.id !== surface.id);
}

export function canCloseInBatch(surface: RightPanelSurface) {
  return surface.kind !== "reader" || surface.tabMode !== "kept";
}

export function closeAllExceptPinnedTabs(current: ThreadRightPanelState): ThreadRightPanelState {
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

export interface SymbolTarget {
  readonly workspaceRoot: string;
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly name: string;
  readonly fileHash: string;
  readonly selectionStartLine?: number;
  readonly selectionEndLine?: number;
  readonly selectedText?: string;
}

export interface ReaderSurface {
  readonly kind: "reader";
  readonly id: string;
  readonly symbolTarget?: SymbolTarget;
  readonly fileHash?: string;
  readonly focus?: {
    readonly line: number;
    readonly column: number;
    readonly provenance?: "full-text";
  };
  readonly subkind: "symbol-wiki" | "coderef" | "page" | "note" | "projection-diff";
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

type ReaderCodeRefTarget = Omit<ReaderSurface, "id" | "kind" | "subkind"> & {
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
    ...(target.fileHash ? [target.fileHash] : []),
    ...(target.focus ? [target.focus.line, target.focus.column] : []),
  ]);
  return {
    ...target,
    id: `reader:coderef:${id}`,
    kind: "reader",
    subkind: "coderef",
    tabMode: keepTab ? "kept" : "preview",
  };
}

function openReaderSurface(
  current: ThreadRightPanelState,
  next: ReaderSurface,
): ThreadRightPanelState {
  const existing = current.surfaces.find((entry) => entry.id === next.id);
  const preview = next.tabMode === "preview" && (!existing || isPreview(existing));
  const replaced = existing ?? (preview ? current.surfaces.find(isPreview) : undefined);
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
export function isPreview(
  surface: RightPanelSurface,
): surface is (FileSurface | ReaderSurface) & { tabMode: "preview" } {
  return (
    (surface.kind === "reader" || (surface.kind === "file" && surface.attachment === undefined)) &&
    surface.tabMode === "preview"
  );
}

function keptSurface(
  surface: (FileSurface | ReaderSurface) & { tabMode: "preview" },
): RightPanelSurface {
  if (surface.kind === "reader") return keepReaderTab(surface);
  const { tabMode: _tabMode, ...kept } = surface;
  return kept;
}

export function keepReaderTab(surface: ReaderSurface): ReaderSurface {
  return surface.tabMode === "preview" ? { ...surface, tabMode: "kept" } : surface;
}

export interface PanelActions {
  openReaderCodeRef: (ref: ScopedThreadRef, target: ReaderCodeRefTarget) => true;
  openReaderSurface: (ref: ScopedThreadRef, surface: ReaderSurface) => true;
  keepSurface: (ref: ScopedThreadRef, surfaceId: string) => void;
}

type Update = (
  state: PanelState,
  key: string,
  update: (current: ThreadRightPanelState) => ThreadRightPanelState,
) => Partial<PanelState>;

export function panelActions(
  set: StoreApi<PanelState>["setState"],
  userAction: Update,
  automaticUpdate: Update,
  host: (ref: ScopedThreadRef) => ScopedThreadRef,
): PanelActions {
  const open = (ref: ScopedThreadRef, surface: ReaderSurface): true => {
    set((state) =>
      userAction(state, scopedThreadKey(ref), (current) => openReaderSurface(current, surface)),
    );
    return true;
  };
  return {
    openReaderCodeRef: (ref, target) => open(ref, readerCodeRefSurface(target)),
    openReaderSurface: open,
    keepSurface: (ref, id) =>
      set((state) => {
        const key = scopedThreadKey(host(ref));
        const existing = state.byThreadKey[key]?.surfaces.find((entry) => entry.id === id);
        if (!existing || !isPreview(existing)) return state;
        const kept = keptSurface(existing);
        return automaticUpdate(state, key, (current) => ({
          ...current,
          surfaces: current.surfaces.map((surface) => (surface.id === id ? kept : surface)),
        }));
      }),
  };
}
