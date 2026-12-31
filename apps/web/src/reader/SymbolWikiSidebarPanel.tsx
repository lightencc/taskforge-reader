import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { ReaderCodeEvidence } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BookMarkedIcon,
  CheckIcon,
  HistoryIcon,
  MoreVerticalIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentQuery } from "~/state/query";
import { atlasTarget } from "./atlas/atlasTypes";
import { queries, statuses } from "./atlas/CodeIndex";
import type { ReaderNavigationProps } from "./readerContent";
import { getWorkspaceSymbolWikiHistory, useReaderSidebarStore } from "./readerSidebarStore";
import { SymbolWikiPanel } from "./SymbolWikiPanel";

export function SymbolWikiSidebarPanel({ workspace }: ReaderNavigationProps) {
  const gt = useGT();
  const messages = useMessages();
  const historyByWorkspace = useReaderSidebarStore((state) => state.historyByWorkspace);
  const openSymbolWiki = useReaderSidebarStore((state) => state.openSymbolWiki);
  const goBack = useReaderSidebarStore((state) => state.goBackSymbolWiki);
  const goForward = useReaderSidebarStore((state) => state.goForwardSymbolWiki);
  const jumpToHistory = useReaderSidebarStore((state) => state.jumpToSymbolWikiHistory);
  const clearHistory = useReaderSidebarStore((state) => state.clearSymbolWikiHistory);

  const history = getWorkspaceSymbolWikiHistory(historyByWorkspace, workspace.workspaceRoot);
  const current = history.index >= 0 ? history.entries[history.index] : undefined;
  const canGoBack = history.index > 0;
  const canGoForward = history.index >= 0 && history.index < history.entries.length - 1;

  const status = useEnvironmentQuery(statuses(atlasTarget(workspace)), messages);
  const [searchText, setSearchText] = useState("");
  const [searching, setSearching] = useState(false);
  const [matches, setMatches] = useState<readonly ReaderCodeEvidence[] | null>(null);

  async function searchSymbols() {
    const query = searchText.trim();
    const snapshot = status.data?.state === "ready" ? status.data.snapshot?.id : undefined;
    if (!query || !snapshot) return;
    setSearching(true);
    const req = atlasTarget(workspace);
    const result = await executeAtomQuery(
      appAtomRegistry,
      queries({
        ...req,
        input: {
          ...req.input,
          query: { operation: "definition", query, snapshot },
        },
      }),
      { refresh: true, reportFailure: false },
    );
    setSearching(false);
    setMatches(result._tag === "Success" ? result.value.evidence : []);
  }

  function openEvidenceSymbol(item: ReaderCodeEvidence) {
    openSymbolWiki({
      workspaceRoot: workspace.workspaceRoot,
      path: item.path,
      line: item.startLine,
      column: item.column,
      name: item.name || searchText.trim(),
      fileHash: item.fileHash.replace(/^sha256:/, ""),
    });
  }

  const orderedHistory = history.entries.map((entry, idx) => ({ entry, idx })).toReversed();

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between gap-1 border-b border-sidebar-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          <BookMarkedIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{gt`Symbol Wiki`}</span>
          {history.entries.length > 1 && (
            <span className="shrink-0 font-mono text-2xs font-normal text-muted-foreground">
              {history.index + 1}/{history.entries.length}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={!canGoBack}
            aria-label={gt`Previous symbol`}
            onClick={() => goBack(workspace.workspaceRoot)}
          >
            <ArrowLeftIcon />
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            disabled={!canGoForward}
            aria-label={gt`Next symbol`}
            onClick={() => goForward(workspace.workspaceRoot)}
          >
            <ArrowRightIcon />
          </Button>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={history.entries.length === 0}
                  aria-label={gt`Symbol browsing history`}
                />
              }
            >
              <MoreVerticalIcon />
            </MenuTrigger>
            <MenuPopup align="end" className="max-h-80 w-64 overflow-y-auto">
              {orderedHistory.map(({ entry, idx }) => {
                const fileName = entry.target.path.split("/").at(-1) ?? entry.target.path;
                const active = idx === history.index;
                return (
                  <MenuItem
                    key={`${entry.id}-${idx}`}
                    onClick={() => jumpToHistory(workspace.workspaceRoot, idx)}
                  >
                    <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block truncate font-mono text-xs font-medium">
                          {entry.target.name}
                        </span>
                        <span className="block truncate font-mono text-2xs text-muted-foreground">
                          {fileName}:{entry.target.line}
                        </span>
                      </span>
                      {active && <CheckIcon className="size-3.5 shrink-0 text-primary" />}
                    </span>
                  </MenuItem>
                );
              })}
              {history.entries.length > 0 && (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={() => clearHistory(workspace.workspaceRoot)}>
                    <Trash2Icon />
                    {gt`Clear history`}
                  </MenuItem>
                </>
              )}
            </MenuPopup>
          </Menu>
        </div>
      </header>

      {current ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <SymbolWikiPanel
            key={`${current.id}:${current.target.fileHash}`}
            workspace={workspace}
            target={current.target}
            embedded
          />
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 text-xs">
          <div className="space-y-2 rounded-lg border border-dashed border-sidebar-border p-3">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <HistoryIcon className="size-3.5 text-muted-foreground" />
              <span>{gt`Inspect any symbol`}</span>
            </div>
            <p className="leading-relaxed text-muted-foreground">
              {gt`Select a symbol or code block in any file and click “View Wiki”, or right-click an identifier. Visited symbols stay in history so you can step back and forward.`}
            </p>
          </div>

          {status.data?.state === "ready" && (
            <div className="space-y-2">
              <form
                className="flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void searchSymbols();
                }}
              >
                <Input
                  size="sm"
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                  placeholder={gt`Find symbol`}
                  aria-label={gt`Find symbol`}
                  className="flex-1"
                />
                <Button type="submit" size="xs" disabled={searching || !searchText.trim()}>
                  {gt`Find`}
                </Button>
              </form>

              {searching && (
                <p role="status" className="text-muted-foreground">
                  {gt`Searching index…`}
                </p>
              )}

              {matches && matches.length === 0 && !searching && (
                <p className="text-muted-foreground">{gt`No matching symbols found.`}</p>
              )}

              {matches && matches.length > 0 && (
                <ul className="space-y-1">
                  {matches.slice(0, 10).map((item) => (
                    <li key={`${item.path}:${item.startLine}:${item.column}:${item.name}`}>
                      <button
                        type="button"
                        className="w-full rounded-md border border-sidebar-border/80 bg-background/60 px-2 py-1.5 text-left hover:border-primary/60 hover:text-primary"
                        onClick={() => openEvidenceSymbol(item)}
                      >
                        <span className="block truncate font-mono font-medium text-foreground">
                          {item.name}
                        </span>
                        <span className="block truncate font-mono text-2xs text-muted-foreground">
                          {item.path}:{item.startLine}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
