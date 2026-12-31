import { beforeEach, describe, expect, it } from "vite-plus/test";
import { getWorkspaceSymbolWikiHistory, useReaderSidebarStore } from "./readerSidebarStore";
import type { SymbolTarget } from "./readerSurface";

function makeTarget(workspaceRoot: string, name: string, line: number): SymbolTarget {
  return {
    workspaceRoot,
    path: "main.go",
    line,
    column: 6,
    name,
    fileHash: "abc123",
  };
}

describe("readerSidebarStore Symbol Wiki history", () => {
  beforeEach(() => {
    useReaderSidebarStore.setState({
      activeTab: "read",
      revealCount: 0,
      historyByWorkspace: {},
    });
  });

  it("pushes symbols, navigates back/forward, and trims forward branch on new navigation", () => {
    const store = useReaderSidebarStore.getState();
    store.openSymbolWiki(makeTarget("/repo-a", "listen", 207));
    store.openSymbolWiki(makeTarget("/repo-a", "listenDaemon", 224));
    store.openSymbolWiki(makeTarget("/repo-a", "prepareDaemonEnv", 280));

    expect(useReaderSidebarStore.getState().activeTab).toBe("symbol-wiki");
    let history = getWorkspaceSymbolWikiHistory(
      useReaderSidebarStore.getState().historyByWorkspace,
      "/repo-a",
    );
    expect(history.entries.map((entry) => entry.target.name)).toEqual([
      "listen",
      "listenDaemon",
      "prepareDaemonEnv",
    ]);
    expect(history.index).toBe(2);

    // Go back twice -> listen
    useReaderSidebarStore.getState().goBackSymbolWiki("/repo-a");
    useReaderSidebarStore.getState().goBackSymbolWiki("/repo-a");
    history = getWorkspaceSymbolWikiHistory(
      useReaderSidebarStore.getState().historyByWorkspace,
      "/repo-a",
    );
    expect(history.index).toBe(0);
    expect(history.entries[history.index]?.target.name).toBe("listen");

    // Go forward once -> listenDaemon
    useReaderSidebarStore.getState().goForwardSymbolWiki("/repo-a");
    history = getWorkspaceSymbolWikiHistory(
      useReaderSidebarStore.getState().historyByWorkspace,
      "/repo-a",
    );
    expect(history.index).toBe(1);
    expect(history.entries[history.index]?.target.name).toBe("listenDaemon");

    // Opening a new symbol trims forward branch (prepareDaemonEnv)
    useReaderSidebarStore.getState().openSymbolWiki(makeTarget("/repo-a", "setEnv", 241));
    history = getWorkspaceSymbolWikiHistory(
      useReaderSidebarStore.getState().historyByWorkspace,
      "/repo-a",
    );
    expect(history.entries.map((entry) => entry.target.name)).toEqual([
      "listen",
      "listenDaemon",
      "setEnv",
    ]);
    expect(history.index).toBe(2);
  });

  it("deduplicates consecutive opens of the active symbol and isolates workspaces", () => {
    const store = useReaderSidebarStore.getState();
    store.openSymbolWiki(makeTarget("/repo-a", "listenDaemon", 224));
    store.openSymbolWiki(makeTarget("/repo-a", "listenDaemon", 224));
    store.openSymbolWiki(makeTarget("/repo-b", "CaliSlopeAndIntercept", 427));

    const historyA = getWorkspaceSymbolWikiHistory(
      useReaderSidebarStore.getState().historyByWorkspace,
      "/repo-a",
    );
    const historyB = getWorkspaceSymbolWikiHistory(
      useReaderSidebarStore.getState().historyByWorkspace,
      "/repo-b",
    );
    expect(historyA.entries).toHaveLength(1);
    expect(historyB.entries).toHaveLength(1);
    expect(historyB.entries[0]?.target.name).toBe("CaliSlopeAndIntercept");

    // Jump and clear
    useReaderSidebarStore.getState().openSymbolWiki(makeTarget("/repo-a", "listen", 207));
    useReaderSidebarStore.getState().jumpToSymbolWikiHistory("/repo-a", 0);
    expect(
      getWorkspaceSymbolWikiHistory(useReaderSidebarStore.getState().historyByWorkspace, "/repo-a")
        .index,
    ).toBe(0);
    useReaderSidebarStore.getState().clearSymbolWikiHistory("/repo-a");
    expect(
      getWorkspaceSymbolWikiHistory(useReaderSidebarStore.getState().historyByWorkspace, "/repo-a"),
    ).toEqual({ entries: [], index: -1 });
  });
});
