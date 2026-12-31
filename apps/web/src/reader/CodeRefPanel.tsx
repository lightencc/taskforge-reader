import type {
  ReaderNoteEntry,
  ReaderResolveCodeRefInput,
  ReaderResolveCodeRefResult,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { VirtualizedFile, type SelectedLineRange } from "@pierre/diffs";
import { File, Virtualizer } from "@pierre/diffs/react";
import { msg, useMessages, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useClientSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { collectFindRuns, findRunRange } from "~/components/chat/threadFindHighlights";
import { symbolFileHash, symbolSurfaceId, SymbolSelection } from "./SymbolSelection";
import { identifySymbolInLineRange } from "./symbolIdentify";
import { openReaderContent } from "./cards/readerCards";
import { useReaderWorkspace } from "./useReaderWorkspace";
import { useRightPanelStore } from "~/rightPanelStore";
import { CodeRefSelectionPopover } from "./CodeRefSelectionPopover";
import type { CodeRefAskHandler } from "./codeRefAskHandler";
import { resolveCodeRefViaRpc } from "./readerCodeRefStore";
import { useNoteHost } from "./notes/bridge";
import type { ReaderSurface } from "./readerSurface";

export interface CodeRefResolution extends Pick<
  ReaderSurface,
  | "startLine"
  | "endLine"
  | "path"
  | "status"
  | "commitUnreachable"
  | "relocationReason"
  | "snippet"
  | "sym"
> {
  contents?: string;
  truncated?: boolean;
}

export interface CodeRefPanelProps {
  guide?: React.ReactNode;
  hideHeader?: boolean;
  accent?: "default" | "codemap";
  citationVerification?: "legacy" | "current" | "versioned";
  renderGuideFooter?: (verified: boolean) => React.ReactNode;
  onGuideStale?: (stale: boolean) => void;
  surface: ReaderSurface;
  threadRef: ScopedThreadRef;
  workspaceRoot?: string | undefined;
  draftTarget?: ComposerThreadTarget;
  draftProjectId?: ReaderResolveCodeRefInput["projectId"];
  loadCodeRef?: (
    surface: ReaderSurface,
    threadRef: ScopedThreadRef,
    workspaceRoot?: string,
    draftProjectId?: ReaderResolveCodeRefInput["projectId"],
  ) => Promise<CodeRefResolution>;
  onAskSelection?: CodeRefAskHandler;
}

function resolutionFromRpcResult(
  result: ReaderResolveCodeRefResult,
  surface: ReaderSurface,
): CodeRefResolution {
  const { codeRef, fileContent, oldSnippet } = result;
  const resolvedStart = codeRef.resolvedRange?.[0] ?? codeRef.startLine;
  const resolvedEnd = codeRef.resolvedRange?.[1] ?? codeRef.endLine;
  const resolvedSnippet =
    oldSnippet ?? (codeRef.snippet.length > 0 ? codeRef.snippet : (surface.snippet ?? undefined));
  return {
    path: codeRef.resolvedPath ?? codeRef.path,
    startLine: resolvedStart,
    endLine: resolvedEnd,
    status: codeRef.status,
    ...(codeRef.reason !== undefined ? { relocationReason: codeRef.reason } : {}),
    ...(codeRef.commitUnreachable !== undefined
      ? { commitUnreachable: codeRef.commitUnreachable }
      : {}),
    ...(codeRef.sym !== undefined ? { sym: codeRef.sym } : {}),
    ...(resolvedSnippet !== undefined ? { snippet: resolvedSnippet } : {}),
    ...(fileContent !== null ? { contents: fileContent } : {}),
  };
}

export async function resolveReaderCodeRef(
  surface: ReaderSurface,
  threadRef: ScopedThreadRef,
  workspaceRoot?: string,
  draftProjectId?: ReaderResolveCodeRefInput["projectId"],
): Promise<CodeRefResolution> {
  if (!surface.path) {
    throw new Error("File path unavailable.");
  }
  const input: ReaderResolveCodeRefInput = {
    ...(draftProjectId ? { projectId: draftProjectId } : { threadId: threadRef.threadId }),
    ...(workspaceRoot ? { cwd: workspaceRoot } : {}),
    path: surface.path,
    startLine: surface.startLine ?? 1,
    ...(surface.endLine !== undefined ? { endLine: surface.endLine } : {}),
    ...(surface.rev ? { rev: surface.rev } : {}),
    ...(surface.snippetHash ? { snippetHash: surface.snippetHash } : {}),
    ...(surface.snippet ? { snippet: surface.snippet } : {}),
    ...(surface.contextBefore !== undefined ? { contextBefore: surface.contextBefore } : {}),
    ...(surface.contextAfter !== undefined ? { contextAfter: surface.contextAfter } : {}),
    ...(surface.sym ? { sym: surface.sym } : {}),
  };

  const result = await resolveCodeRefViaRpc(threadRef.environmentId, input);
  return resolutionFromRpcResult(result, surface);
}

export function CodeRefPanel(props: CodeRefPanelProps) {
  if (props.loadCodeRef) return <ResolvedCodeRef {...props} loadCodeRef={props.loadCodeRef} />;
  if (props.surface.status === "lost")
    return <CodeRefView {...props} result={{ status: "lost" }} />;
  return <ResolvedCodeRef {...props} loadCodeRef={resolveReaderCodeRef} />;
}

function ResolvedCodeRef(
  props: CodeRefPanelProps & Required<Pick<CodeRefPanelProps, "loadCodeRef">>,
) {
  const { surface, threadRef, workspaceRoot, draftProjectId, loadCodeRef, citationVerification } =
    props;
  const reportStale = useStableCallback((stale: boolean) => props.onGuideStale?.(stale));
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    surface: ReaderSurface;
    attempt: number;
    result?: CodeRefResolution;
    error?: string;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- load the resolved anchor and discard replies after navigation
  useEffect(() => {
    let active = true;
    void loadCodeRef(surface, threadRef, workspaceRoot, draftProjectId).then(
      (result) => {
        if (!active) return;
        if (
          citationVerification &&
          result.status === "exact" &&
          result.contents
            ?.split(/\r\n?|\n/)
            .slice((surface.startLine ?? 1) - 1, surface.endLine ?? surface.startLine ?? 1)
            .join("\n") !== surface.snippet
        ) {
          result = {
            ...result,
            status: "changed",
            ...(surface.snippet !== undefined ? { snippet: surface.snippet } : {}),
          };
        }
        reportStale(result.status !== "exact");
        setLoaded({ surface, attempt, result });
      },
      (reason) => {
        if (!active) return;
        reportStale(true);
        setLoaded({
          surface,
          attempt,
          error: reason instanceof Error ? reason.message : String(reason),
        });
      },
    );
    return () => {
      active = false;
    };
  }, [
    surface,
    threadRef,
    workspaceRoot,
    draftProjectId,
    loadCodeRef,
    attempt,
    reportStale,
    citationVerification,
  ]);
  return (
    <CodeRefView
      {...props}
      result={
        loaded?.surface === surface && loaded.attempt === attempt ? (loaded.result ?? null) : null
      }
      retry={() => {
        setAttempt(attempt + 1);
      }}
      error={loaded?.surface === surface && loaded.attempt === attempt ? loaded.error : undefined}
    />
  );
}

const statuses = {
  exact: [msg("Exact"), "success"],
  moved: [msg("Moved"), "info"],
  changed: [msg("Needs review"), "warning"],
  lost: [msg("Stale / Lost"), "error"],
} as const;

function CodeRefView(
  props: CodeRefPanelProps & {
    result: CodeRefResolution | null;
    error?: string | null | undefined;
    retry?: () => void;
  },
) {
  const { result, error } = props;
  const contents = result?.contents;
  const indexed = props.surface.fileHash !== undefined && contents !== undefined;
  const changedFile = indexed && props.surface.fileHash !== "sha256:" + symbolFileHash(contents);
  const surface = { ...props.surface, ...result, ...(changedFile ? { rev: null } : {}) };
  const gt = useGT();
  const messages = useMessages();
  const [compare, setCompare] = useState(false);
  const lines = contents?.split(/\r\n|\n|\r/);
  const start = surface.startLine ?? 1;
  const end = surface.endLine ?? start;
  // Wiki excerpts can include the final newline. Keep that boundary only for an exact snippet.
  if (
    lines?.at(-1) === "" &&
    !(end === lines.length && start < end && surface.snippet === lines.slice(start - 1).join("\n"))
  )
    lines.pop();
  const invalid =
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start ||
    (lines !== undefined && end > lines.length);
  const truncatedRange = result?.truncated && lines !== undefined && end >= lines.length;
  const current = lines?.slice(start - 1, end).join("\n");
  const ambiguous = result?.status === "lost" && result.relocationReason === "ambiguous-match";
  const ambiguousGuide =
    props.guide != null && ambiguous && current !== undefined && current === props.surface.snippet;
  // A decorator may precede the relocation parser's symbol span. Identical
  // indexed bytes and a known name position disambiguate the original range.
  const exactPosition =
    ambiguous &&
    indexed &&
    !changedFile &&
    !result.truncated &&
    surface.path === props.surface.path &&
    start === props.surface.startLine &&
    end === props.surface.endLine &&
    surface.focus &&
    surface.focus.provenance !== "full-text" &&
    surface.focus.line >= start &&
    surface.focus.line <= end &&
    surface.focus.column > 0 &&
    surface.focus.column <= (lines?.[surface.focus.line - 1]?.length ?? 0);
  let status = result?.status ?? surface.status ?? "exact";
  if (ambiguousGuide) status = "changed";
  else if (invalid || (!lines && result)) status = "lost";
  else if (exactPosition) status = "exact";
  else if (
    status !== "lost" &&
    (changedFile ||
      (!result?.status && lines && surface.snippet != null && current !== surface.snippet))
  )
    status = "changed";
  const [label, variant] = statuses[status];
  const unversioned =
    status !== "exact"
      ? null
      : props.citationVerification === "legacy"
        ? gt`Older map, revision unverified`
        : props.citationVerification === "current"
          ? gt`Text checked at submission, no original revision`
          : null;
  const focus = indexed && status === "exact" ? surface.focus : undefined;

  const reason = surface.relocationReason;
  const movedReason =
    reason === "file-renamed"
      ? gt`The file was renamed.`
      : reason === "symbol-unique"
        ? gt`Found the same symbol at a new location.`
        : reason === "hash-context-unique"
          ? gt`The code and surrounding lines match.`
          : reason;

  const showCompactStatusBar = props.hideHeader && status !== "exact";

  const panel = (
    <section className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col text-sm">
      {!props.hideHeader ? (
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2 text-xs wrap-anywhere">
          <strong className="min-w-0 truncate font-mono">{surface.path}</strong>
          <span className="shrink-0 font-mono text-muted-foreground">
            {start === end ? `L${start}${focus ? ":" + focus.column : ""}` : `L${start}–${end}`}
          </span>
          {focus && start !== end && (
            <span className="font-mono">
              L{focus.line}:{focus.column}
            </span>
          )}
          {surface.sym && <code className="min-w-0 truncate">{surface.sym}</code>}
          {(surface.rev?.commit || surface.rev?.dirtyHash) && (
            <code
              className="text-muted-foreground"
              aria-label={
                surface.rev.dirtyHash
                  ? gt`Includes local changes`
                  : (surface.rev.commit ?? undefined)
              }
            >
              {surface.rev.commit?.slice(0, 8)}
              {surface.rev.dirtyHash && "+dirty"}
            </code>
          )}
          {((result && !truncatedRange && !error) || surface.status === "lost") && (
            <Badge variant={unversioned ? "outline" : variant}>
              {unversioned ?? messages(label)}
            </Badge>
          )}
          {status === "moved" && movedReason && (
            <span className="text-muted-foreground">{movedReason}</span>
          )}
          {status === "changed" &&
            !ambiguousGuide &&
            surface.snippet != null &&
            result &&
            !truncatedRange && (
              <Button
                size="xs"
                variant="outline"
                aria-expanded={compare}
                onClick={() => setCompare(!compare)}
              >
                {compare ? gt`Hide comparison` : gt`Compare snippets`}
              </Button>
            )}
        </header>
      ) : showCompactStatusBar ? (
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-1.5 text-xs">
          {((result && !truncatedRange && !error) || surface.status === "lost") && (
            <Badge variant={unversioned ? "outline" : variant}>
              {unversioned ?? messages(label)}
            </Badge>
          )}
          {status === "moved" && movedReason && (
            <span className="text-muted-foreground">{movedReason}</span>
          )}
          {status === "changed" &&
            !ambiguousGuide &&
            surface.snippet != null &&
            result &&
            !truncatedRange && (
              <Button
                size="xs"
                variant="outline"
                aria-expanded={compare}
                onClick={() => setCompare(!compare)}
              >
                {compare ? gt`Hide comparison` : gt`Compare snippets`}
              </Button>
            )}
        </div>
      ) : null}
      {error && (
        <div className="flex flex-wrap items-center gap-2 p-3 text-xs wrap-anywhere">
          <p role="alert">
            {props.guide ? gt`The referenced lines could not be located in this version.` : error}
          </p>
          {props.retry && (
            <Button size="xs" variant="outline" onClick={props.retry}>{gt`Retry`}</Button>
          )}
        </div>
      )}
      {truncatedRange && (
        <p
          role="alert"
          className="p-3"
        >{gt`The file preview ends before this range can be verified.`}</p>
      )}
      {status === "lost" || error || truncatedRange ? (
        <div className="space-y-2 overflow-auto p-3 text-xs">
          {!error && !truncatedRange && (
            <p className="text-muted-foreground">{gt`The referenced lines could not be located in this version.`}</p>
          )}
          {surface.commitUnreachable && <p>{gt`Original commit unreachable`}</p>}
          {surface.snippet && (
            <>
              <h3 className="font-medium">{gt`Saved snippet`}</h3>
              <pre className="overflow-auto rounded-md bg-muted/50 p-2">{surface.snippet}</pre>
            </>
          )}
        </div>
      ) : !result ? (
        <p role="status" className="p-3">{gt`Loading code reference…`}</p>
      ) : (
        lines &&
        result.contents !== undefined && (
          <>
            {compare && status === "changed" && (
              <div className="grid max-h-[45%] grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-2 overflow-auto border-b p-3 text-xs">
                <div className="min-w-0 space-y-1">
                  <h3 className="font-medium">{gt`Saved snippet`}</h3>
                  <pre className="overflow-auto rounded-md bg-destructive/5 p-2">
                    {surface.snippet}
                  </pre>
                </div>
                <div className="min-w-0 space-y-1">
                  <h3 className="font-medium">{gt`Current lines`}</h3>
                  <pre className="overflow-auto rounded-md bg-success/5 p-2">{current}</pre>
                </div>
              </div>
            )}
            <CodeRange
              key={JSON.stringify([surface.id, surface.revealRequestId, start, end])}
              {...props}
              guide={status === "changed" && !ambiguousGuide ? undefined : props.guide}
              surface={surface}
              focus={focus}
              start={start}
              end={end}
              lines={lines}
              contents={result.contents}
            />
          </>
        )
      )}
    </section>
  );
  return (
    <>
      {panel}
      {props.renderGuideFooter?.(
        result?.status === "exact" &&
          status === "exact" &&
          !result.truncated &&
          !surface.commitUnreachable &&
          surface.path === props.surface.path &&
          start === (props.surface.startLine ?? 1) &&
          end === (props.surface.endLine ?? props.surface.startLine ?? 1) &&
          !!current &&
          current === props.surface.snippet,
      )}
    </>
  );
}

const rangeCSS = `
::highlight(reader-symbol) { color: var(--foreground); background-color: color-mix(in srgb, var(--primary, #558bea) 38%, transparent); text-decoration: underline; }
[data-line], [data-column-number] { opacity: .56; }
[data-line]:hover, [data-column-number]:hover, [data-reader-range] { opacity: 1; }
[data-reader-range] { background: color-mix(in srgb, var(--primary, #558bea) 14%, transparent); }
[data-column-number][data-reader-range] { box-shadow: inset 3px 0 var(--primary, #558bea); }
[data-column-number][data-reader-note] { opacity: 1; box-shadow: inset 4px 0 var(--warning, #cc8800); }
`;

const codemapRangeCSS = `
::highlight(reader-symbol) { color: var(--foreground); background-color: color-mix(in srgb, #8b5cf6 32%, transparent); text-decoration: underline; }
[data-line], [data-column-number] { opacity: 1; }
[data-reader-range] { background: color-mix(in srgb, #8b5cf6 16%, transparent); }
[data-column-number][data-reader-range] { box-shadow: inset 3px 0 #8b5cf6; color: #7c3aed; font-weight: 600; }
[data-column-number][data-reader-note] { opacity: 1; box-shadow: inset 4px 0 var(--warning, #cc8800); }
`;

function CodeRange({
  workspaceRoot,
  guide,
  accent = "default",
  surface,
  focus,
  start,
  end,
  contents,
  lines,
  threadRef,
  draftTarget,
  onAskSelection,
}: CodeRefPanelProps & {
  focus: ReaderSurface["focus"];
  start: number;
  end: number;
  contents: string;
  lines: string[];
}) {
  const host = useNoteHost(draftTarget ?? threadRef);
  const byLine = new Map<number, ReaderNoteEntry[]>();
  for (const note of host?.notes ?? []) {
    if (
      note.anchor.kind !== "code" ||
      note.resolvedPath !== surface.path ||
      !note.resolvedRange ||
      (note.status !== "exact" && note.status !== "moved")
    )
      continue;
    const [first, last] = note.resolvedRange;
    if (lines.slice(first - 1, last).join("\n") !== note.anchor.snippet) continue;
    const group = byLine.get(first);
    if (group) group.push(note);
    else byLine.set(first, [note]);
  }
  const guideLine = Math.max(1, start - 1);
  if (guide && !byLine.has(guideLine)) byLine.set(guideLine, []);
  const workspace = useReaderWorkspace(
    typeof draftTarget === "string" ? null : threadRef,
    draftTarget ?? threadRef,
  );
  const [selection, setSelection] = useState<SelectedLineRange | null>(null);
  const lineSelectionStart = selection ? Math.min(selection.start, selection.end) : null;
  const lineSelectionEnd = selection ? Math.max(selection.start, selection.end) : null;
  const lineSelectionSymbol =
    lineSelectionStart !== null && lineSelectionEnd !== null
      ? identifySymbolInLineRange(contents, lineSelectionStart, lineSelectionEnd)
      : undefined;
  const { resolvedTheme } = useTheme();
  const wordWrap = useClientSettings((settings) => settings.wordWrap);
  const theme = useDiffThemeName(resolvedTheme);
  const revealed = useRef<HTMLElement | null>(null);
  const revealedGuide = useRef<HTMLElement | null>(null);
  const painted = useRef<Range | null>(null);
  const revealedColumn = useRef<HTMLElement | null>(null);
  function openLineRangeSymbol(action: "wiki" | "map") {
    if (!lineSelectionSymbol || !surface.path || !workspace) return;
    setSelection(null);
    if (action === "map") {
      const location = `${surface.path}:${lineSelectionSymbol.line}:${lineSelectionSymbol.column}`;
      useRightPanelStore.getState().close(threadRef);
      openReaderContent(workspace, { kind: "codemaps", location });
      return;
    }
    const symbolTarget = {
      ...lineSelectionSymbol,
      path: surface.path,
      workspaceRoot: workspace.workspaceRoot,
      fileHash: symbolFileHash(contents),
    };
    useRightPanelStore.getState().openReaderSurface(threadRef, {
      kind: "reader",
      id: symbolSurfaceId(symbolTarget),
      subkind: "symbol-wiki",
      title: `${lineSelectionSymbol.line}:${lineSelectionSymbol.column} · ${lineSelectionSymbol.name}`,
      path: surface.path,
      startLine: lineSelectionSymbol.line,
      symbolTarget,
    });
  }
  return (
    <>
      <SymbolSelection
        workspaceRoot={workspaceRoot}
        path={surface.path ?? ""}
        contents={contents}
        threadRef={threadRef}
        target={draftTarget ?? threadRef}
        renderActions={(line, open, dismiss, endLine, symbolName) => (
          <CodeRefSelectionPopover
            surface={surface}
            startLine={line}
            endLine={endLine ?? line}
            lines={lines}
            threadRef={threadRef}
            target={draftTarget ?? threadRef}
            onAskSelection={onAskSelection}
            openSymbol={open}
            symbolName={symbolName}
            dismiss={dismiss}
          />
        )}
      >
        <Virtualizer
          className={
            guide
              ? "file-preview-virtualizer min-h-0 flex-1 overflow-auto pb-28"
              : "file-preview-virtualizer min-h-0 flex-1 overflow-auto"
          }
        >
          <File
            file={{ name: surface.path ?? "", contents }}
            options={{
              disableFileHeader: true,
              enableLineSelection: true,
              overflow: wordWrap ? "wrap" : "scroll",
              onLineSelectionEnd: setSelection,
              unsafeCSS:
                accent === "codemap"
                  ? codemapRangeCSS
                  : guide
                    ? rangeCSS + "[data-line] { opacity: 1; }"
                    : rangeCSS,
              theme,
              themeType: resolvedTheme,
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
              onPostRender(host, instance, phase) {
                if (painted.current) {
                  CSS.highlights.get("reader-symbol")?.delete(painted.current);
                  painted.current = null;
                }
                if (phase === "unmount") {
                  revealed.current = null;
                  revealedGuide.current = null;
                  revealedColumn.current = null;
                  return;
                }
                for (const row of host.shadowRoot?.querySelectorAll<HTMLElement>(
                  "[data-line], [data-column-number]",
                ) ?? []) {
                  const n = Number(row.dataset.line ?? row.dataset.columnNumber);
                  row.toggleAttribute("data-reader-range", n >= start && n <= end);
                  row.toggleAttribute("data-reader-note", Boolean(byLine.get(n)?.length));
                }
                if (focus && typeof Highlight !== "undefined" && CSS.highlights) {
                  const row = host.shadowRoot?.querySelector(`[data-line="${focus.line}"]`);
                  const run = row && collectFindRuns(row)[0];
                  if (run) {
                    const offset = focus.column - 1;
                    const token = run.text
                      .slice(offset)
                      .match(/^[\p{ID_Continue}$\u200c\u200d]+/u)?.[0];
                    const range = findRunRange(run, offset, token?.length ?? 1);
                    if (range) {
                      const highlight = CSS.highlights.get("reader-symbol") ?? new Highlight();
                      highlight.add(range);
                      CSS.highlights.set("reader-symbol", highlight);
                      painted.current = range;
                      if (!wordWrap) {
                        const code = row.closest<HTMLElement>("[data-code]");
                        if (code?.clientWidth && revealedColumn.current !== code) {
                          const box = code.getBoundingClientRect();
                          const match = range.getBoundingClientRect();
                          if (match.left < box.left || match.right > box.right)
                            code.scrollLeft += match.left - box.left - box.width / 3;
                          revealedColumn.current = code;
                        }
                      }
                    }
                  }
                }
                const scroller = host.closest<HTMLElement>(".file-preview-virtualizer");
                if (!scroller || !(instance instanceof VirtualizedFile)) return;
                if (revealed.current === host) {
                  if (guide && !focus && revealedGuide.current !== host) {
                    const row = host.shadowRoot?.querySelector<HTMLElement>(
                      `[data-line="${start}"]`,
                    );
                    const banner = scroller.querySelector<HTMLElement>("[data-codemap-guide]");
                    if (row && banner) {
                      const bannerRect = banner.getBoundingClientRect();
                      const viewport = scroller.getBoundingClientRect();
                      if (bannerRect.height > 0 && viewport.height > 0) {
                        const clearance = 16;
                        const floatingReserve = 120;
                        if (
                          bannerRect.top < viewport.top + clearance ||
                          bannerRect.bottom > viewport.bottom - floatingReserve
                        ) {
                          scroller.scrollTop += bannerRect.top - viewport.top - clearance;
                        }
                        revealedGuide.current = host;
                      }
                    }
                  }
                  return;
                }
                const line = focus?.line ?? start;
                if (!scroller.clientHeight || !instance.getLinePosition(line)) return;
                host.style.minHeight = `${Math.ceil(instance.height)}px`;
                // Recompute the target as virtual rows acquire their wrapped heights.
                instance.scrollToLine(line, "center", (result) => {
                  if (result !== "settled" || !host.isConnected) return;
                  if (painted.current) {
                    const token = painted.current.getBoundingClientRect();
                    const viewport = scroller.getBoundingClientRect();
                    if (token.top < viewport.top || token.bottom > viewport.bottom)
                      scroller.scrollTop +=
                        token.top - viewport.top - (viewport.height - token.height) / 2;
                    return;
                  }
                  if (guide && !focus && revealedGuide.current !== host) {
                    const row = host.shadowRoot?.querySelector<HTMLElement>(
                      `[data-line="${start}"]`,
                    );
                    const banner = scroller.querySelector<HTMLElement>("[data-codemap-guide]");
                    if (row && banner) {
                      const bannerRect = banner.getBoundingClientRect();
                      const viewport = scroller.getBoundingClientRect();
                      if (bannerRect.height > 0 && viewport.height > 0) {
                        const clearance = 16;
                        const floatingReserve = 120;
                        if (
                          bannerRect.top < viewport.top + clearance ||
                          bannerRect.bottom > viewport.bottom - floatingReserve
                        ) {
                          scroller.scrollTop += bannerRect.top - viewport.top - clearance;
                        }
                        revealedGuide.current = host;
                      }
                    }
                  }
                });
                revealed.current = host;
              },
            }}
            lineAnnotations={Array.from(byLine, ([lineNumber, metadata]) => ({
              lineNumber,
              metadata,
            }))}
            renderAnnotation={({ metadata, lineNumber }) => (
              <>
                {metadata.map((note) => (
                  <button
                    key={note.id}
                    type="button"
                    className="flex w-full items-center gap-2 border-s-2 border-warning bg-warning/10 px-3 py-1 text-start text-xs hover:bg-warning/20"
                    onClick={(event) =>
                      host?.edit(note, event.currentTarget.getBoundingClientRect())
                    }
                  >
                    <span className="line-clamp-2 whitespace-pre-wrap wrap-anywhere">
                      {note.body}
                    </span>
                  </button>
                ))}
                {lineNumber === guideLine && guide}
              </>
            )}
            selectedLines={selection}
          />
        </Virtualizer>
      </SymbolSelection>
      {selection && lineSelectionStart !== null && lineSelectionEnd !== null && (
        <CodeRefSelectionPopover
          surface={surface}
          startLine={lineSelectionStart}
          endLine={lineSelectionEnd}
          lines={lines}
          threadRef={threadRef}
          target={draftTarget ?? threadRef}
          onAskSelection={onAskSelection}
          openSymbol={
            lineSelectionSymbol && workspace && workspace.workspaceRoot === workspaceRoot
              ? openLineRangeSymbol
              : undefined
          }
          symbolName={lineSelectionSymbol?.name}
          dismiss={() => setSelection(null)}
        />
      )}
    </>
  );
}
