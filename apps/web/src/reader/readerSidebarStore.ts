import { create } from "zustand";
import type { SymbolTarget } from "./readerSurface";

export type ReaderSidebarTab = "read" | "codemap" | "symbol-wiki" | "git" | "history";

export interface SymbolWikiHistoryEntry {
  readonly id: string;
  readonly target: SymbolTarget;
  readonly visitedAt: string;
}

export interface SymbolWikiHistoryState {
  readonly entries: readonly SymbolWikiHistoryEntry[];
  readonly index: number;
}

const STORAGE_KEY = "reader.symbolWikiHistory.v1";
const MAX_HISTORY_ENTRIES = 50;
const EMPTY_HISTORY: SymbolWikiHistoryState = { entries: [], index: -1 };

function symbolWikiEntryId(
  target: Pick<SymbolTarget, "workspaceRoot" | "path" | "line" | "column" | "name">,
) {
  return JSON.stringify([
    target.workspaceRoot,
    target.path,
    target.line,
    target.column,
    target.name,
  ]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isSymbolTarget(value: unknown): value is SymbolTarget {
  return (
    isRecord(value) &&
    typeof value.workspaceRoot === "string" &&
    typeof value.path === "string" &&
    typeof value.line === "number" &&
    typeof value.column === "number" &&
    typeof value.name === "string" &&
    typeof value.fileHash === "string"
  );
}

function loadPersistedHistory(): Record<string, SymbolWikiHistoryState> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const restored: Record<string, SymbolWikiHistoryState> = {};
    for (const [root, value] of Object.entries(parsed)) {
      if (!isRecord(value) || !Array.isArray(value.entries) || typeof value.index !== "number")
        continue;
      const entries: SymbolWikiHistoryEntry[] = [];
      for (const item of value.entries) {
        if (
          isRecord(item) &&
          typeof item.id === "string" &&
          typeof item.visitedAt === "string" &&
          isSymbolTarget(item.target)
        ) {
          entries.push({ id: item.id, target: item.target, visitedAt: item.visitedAt });
        }
      }
      if (entries.length === 0) continue;
      const index = Math.max(0, Math.min(Math.trunc(value.index), entries.length - 1));
      restored[root] = { entries: entries.slice(-MAX_HISTORY_ENTRIES), index };
    }
    return restored;
  } catch {
    return {};
  }
}

function persistHistory(historyByWorkspace: Record<string, SymbolWikiHistoryState>) {
  if (typeof window === "undefined") return;
  try {
    // Keep only non-empty workspace histories and omit large selectedText payloads from localStorage.
    const compact: Record<string, SymbolWikiHistoryState> = {};
    for (const [root, state] of Object.entries(historyByWorkspace)) {
      if (state.entries.length === 0) continue;
      compact[root] = {
        index: state.index,
        entries: state.entries.map((entry) => {
          const { selectedText: _omit, ...rest } = entry.target;
          return { ...entry, target: rest };
        }),
      };
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore quota or storage unavailability.
  }
}

export interface ReaderSidebarStoreState {
  readonly activeTab: ReaderSidebarTab;
  readonly revealCount: number;
  readonly historyByWorkspace: Record<string, SymbolWikiHistoryState>;
  readonly setActiveTab: (tab: ReaderSidebarTab, reveal?: boolean) => void;
  readonly openSymbolWiki: (
    target: SymbolTarget,
    options?: { readonly activateTab?: boolean },
  ) => void;
  readonly goBackSymbolWiki: (workspaceRoot: string) => void;
  readonly goForwardSymbolWiki: (workspaceRoot: string) => void;
  readonly jumpToSymbolWikiHistory: (workspaceRoot: string, index: number) => void;
  readonly clearSymbolWikiHistory: (workspaceRoot: string) => void;
}

export const useReaderSidebarStore = create<ReaderSidebarStoreState>((set) => ({
  activeTab: "read",
  revealCount: 0,
  historyByWorkspace: loadPersistedHistory(),
  setActiveTab(tab, reveal = false) {
    set((state) => ({
      activeTab: tab,
      revealCount: reveal ? state.revealCount + 1 : state.revealCount,
    }));
  },
  openSymbolWiki(target, options) {
    const activateTab = options?.activateTab !== false;
    const id = symbolWikiEntryId(target);
    const visitedAt = new Date().toISOString();
    set((state) => {
      const current = state.historyByWorkspace[target.workspaceRoot] ?? EMPTY_HISTORY;
      const activeEntry = current.index >= 0 ? current.entries[current.index] : undefined;
      let nextHistory: SymbolWikiHistoryState;
      if (activeEntry?.id === id) {
        const updatedEntries = current.entries.map((entry, idx) =>
          idx === current.index ? { id, target, visitedAt } : entry,
        );
        nextHistory = { entries: updatedEntries, index: current.index };
      } else {
        const prefix = current.index >= 0 ? current.entries.slice(0, current.index + 1) : [];
        const appended = [...prefix, { id, target, visitedAt }];
        const trimmed =
          appended.length > MAX_HISTORY_ENTRIES
            ? appended.slice(appended.length - MAX_HISTORY_ENTRIES)
            : appended;
        nextHistory = { entries: trimmed, index: trimmed.length - 1 };
      }
      const historyByWorkspace = {
        ...state.historyByWorkspace,
        [target.workspaceRoot]: nextHistory,
      };
      persistHistory(historyByWorkspace);
      return {
        historyByWorkspace,
        ...(activateTab ? { activeTab: "symbol-wiki", revealCount: state.revealCount + 1 } : {}),
      };
    });
  },
  goBackSymbolWiki(workspaceRoot) {
    set((state) => {
      const current = state.historyByWorkspace[workspaceRoot];
      if (!current || current.index <= 0) return state;
      const historyByWorkspace = {
        ...state.historyByWorkspace,
        [workspaceRoot]: { ...current, index: current.index - 1 },
      };
      persistHistory(historyByWorkspace);
      return { historyByWorkspace };
    });
  },
  goForwardSymbolWiki(workspaceRoot) {
    set((state) => {
      const current = state.historyByWorkspace[workspaceRoot];
      if (!current || current.index >= current.entries.length - 1) return state;
      const historyByWorkspace = {
        ...state.historyByWorkspace,
        [workspaceRoot]: { ...current, index: current.index + 1 },
      };
      persistHistory(historyByWorkspace);
      return { historyByWorkspace };
    });
  },
  jumpToSymbolWikiHistory(workspaceRoot, index) {
    set((state) => {
      const current = state.historyByWorkspace[workspaceRoot];
      if (!current || index < 0 || index >= current.entries.length || index === current.index) {
        return state;
      }
      const historyByWorkspace = {
        ...state.historyByWorkspace,
        [workspaceRoot]: { ...current, index },
      };
      persistHistory(historyByWorkspace);
      return { historyByWorkspace };
    });
  },
  clearSymbolWikiHistory(workspaceRoot) {
    set((state) => {
      const historyByWorkspace = {
        ...state.historyByWorkspace,
        [workspaceRoot]: EMPTY_HISTORY,
      };
      persistHistory(historyByWorkspace);
      return { historyByWorkspace };
    });
  },
}));

export function getWorkspaceSymbolWikiHistory(
  historyByWorkspace: Record<string, SymbolWikiHistoryState>,
  workspaceRoot: string,
): SymbolWikiHistoryState {
  return historyByWorkspace[workspaceRoot] ?? EMPTY_HISTORY;
}
