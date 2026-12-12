import { executeAtomQuery, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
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
import {
  getProjectFileQueryAtom,
  useProjectFileQuery,
} from "~/components/files/projectFilesQueryState";
import { resolveCenteredFileLineScrollTop } from "~/components/files/fileLineReveal";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useTheme } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";
import { appAtomRegistry } from "~/rpc/atomRegistry";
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
  surface: ReaderSurface;
  threadRef: ScopedThreadRef;
  workspaceRoot?: string | undefined;
  draftTarget?: ComposerThreadTarget;
  loadCodeRef?: (
    surface: ReaderSurface,
    threadRef: ScopedThreadRef,
    workspaceRoot?: string,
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
): Promise<CodeRefResolution> {
  if (!surface.path) {
    throw new Error("File path unavailable.");
  }
  const input: ReaderResolveCodeRefInput = {
    threadId: threadRef.threadId,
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

  let rpcResult: ReaderResolveCodeRefResult | null = null;
  let rpcError: unknown;
  try {
    rpcResult = await resolveCodeRefViaRpc(threadRef.environmentId, input);
  } catch (error) {
    rpcError = error;
  }

  if (
    rpcResult !== null &&
    (rpcResult.fileContent !== null || rpcResult.codeRef.status === "lost")
  ) {
    return resolutionFromRpcResult(rpcResult, surface);
  }

  if (workspaceRoot) {
    const fallback = await executeAtomQuery(
      appAtomRegistry,
      getProjectFileQueryAtom(threadRef.environmentId, workspaceRoot, surface.path),
      { reportFailure: false },
    );
    if (fallback._tag === "Success" && fallback.value.exists !== false) {
      const base = rpcResult !== null ? resolutionFromRpcResult(rpcResult, surface) : {};
      return {
        ...base,
        contents: fallback.value.contents,
        truncated: fallback.value.truncated,
      };
    }
    if (rpcResult !== null) {
      return resolutionFromRpcResult(rpcResult, surface);
    }
    if (fallback._tag === "Failure") {
      throw squashAtomCommandFailure(fallback);
    }
  }

  if (rpcResult !== null) {
    return resolutionFromRpcResult(rpcResult, surface);
  }
  throw rpcError instanceof Error ? rpcError : new Error(String(rpcError));
}

export function CodeRefPanel(props: CodeRefPanelProps) {
  if (props.loadCodeRef) return <ResolvedCodeRef {...props} loadCodeRef={props.loadCodeRef} />;
  if (props.surface.status === "lost")
    return <CodeRefView {...props} result={{ status: "lost" }} />;
  return <WorkspaceCodeRef {...props} />;
}

function WorkspaceCodeRef(props: CodeRefPanelProps) {
  const gt = useGT();
  const { data, error } = useProjectFileQuery(
    props.threadRef.environmentId,
    props.workspaceRoot ?? "",
    props.surface.path ?? null,
    Boolean(props.workspaceRoot && props.surface.path),
  );
  return (
    <CodeRefView
      {...props}
      result={data ?? null}
      error={
        !props.workspaceRoot || !props.surface.path
          ? gt`Workspace or file path unavailable.`
          : error
      }
    />
  );
}

function ResolvedCodeRef(
  props: CodeRefPanelProps & Required<Pick<CodeRefPanelProps, "loadCodeRef">>,
) {
  const { surface, threadRef, workspaceRoot, loadCodeRef } = props;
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
    void loadCodeRef(surface, threadRef, workspaceRoot).then(
      (result) => {
        if (active) setLoaded({ surface, attempt, result });
      },
      (reason) => {
        if (active)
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
  }, [surface, threadRef, workspaceRoot, loadCodeRef, attempt]);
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
  const surface = { ...props.surface, ...result };
  const gt = useGT();
  const messages = useMessages();
  const [compare, setCompare] = useState(false);
  const lines = result?.contents?.split(/\r\n|\n|\r/);
  if (lines?.at(-1) === "") lines.pop();
  const start = surface.startLine ?? 1;
  const end = surface.endLine ?? start;
  const invalid =
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start ||
    (lines !== undefined && end > lines.length);
  const truncatedRange = result?.truncated && lines !== undefined && end >= lines.length;
  const current = lines?.slice(start - 1, end).join("\n");
  const status =
    invalid || (!lines && result)
      ? "lost"
      : (result?.status ??
        (lines &&
        surface.snippet != null &&
        current !== surface.snippet &&
        surface.status !== "lost"
          ? "changed"
          : (surface.status ?? "exact")));
  const [label, variant] = statuses[status];

  const reason = surface.relocationReason;
  const movedReason =
    reason === "file-renamed"
      ? gt`The file was renamed.`
      : reason === "symbol-unique"
        ? gt`Found the same symbol at a new location.`
        : reason === "hash-context-unique"
          ? gt`The code and surrounding lines match.`
          : reason;

  return (
    <section className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col text-sm">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2 text-xs wrap-anywhere">
        <strong className="min-w-0 truncate font-mono">{surface.path}</strong>
        <span className="shrink-0 font-mono text-muted-foreground">
          {start === end ? `L${start}` : `L${start}–${end}`}
        </span>
        {surface.sym && <code className="min-w-0 truncate">{surface.sym}</code>}
        {(surface.rev?.commit || surface.rev?.dirtyHash) && (
          <code
            className="text-muted-foreground"
            aria-label={
              surface.rev.dirtyHash ? gt`Includes local changes` : (surface.rev.commit ?? undefined)
            }
          >
            {surface.rev.commit?.slice(0, 8)}
            {surface.rev.dirtyHash && "+dirty"}
          </code>
        )}
        {((result && !truncatedRange && !error) || surface.status === "lost") && (
          <Badge variant={variant}>{messages(label)}</Badge>
        )}
        {status === "moved" && movedReason && (
          <span className="text-muted-foreground">{movedReason}</span>
        )}
        {status === "changed" && surface.snippet != null && result && !truncatedRange && (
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
      {error && (
        <div className="flex flex-wrap items-center gap-2 p-3 text-xs wrap-anywhere">
          <p role="alert">{error}</p>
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
              surface={surface}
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
}

const rangeCSS = `
[data-line], [data-column-number] { opacity: .56; }
[data-line]:hover, [data-column-number]:hover, [data-reader-range] { opacity: 1; }
[data-reader-range] { background: color-mix(in srgb, var(--primary, #558bea) 14%, transparent); }
[data-column-number][data-reader-range] { box-shadow: inset 3px 0 var(--primary, #558bea); }
[data-column-number][data-reader-note] { opacity: 1; box-shadow: inset 4px 0 var(--warning, #cc8800); }
`;

function CodeRange({
  surface,
  start,
  end,
  contents,
  lines,
  threadRef,
  draftTarget,
  onAskSelection,
}: CodeRefPanelProps & { start: number; end: number; contents: string; lines: string[] }) {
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
  const [selection, setSelection] = useState<SelectedLineRange | null>(null);
  const { resolvedTheme } = useTheme();
  const theme = useDiffThemeName(resolvedTheme);
  const revealed = useRef<HTMLElement | null>(null);
  return (
    <>
      <Virtualizer className="file-preview-virtualizer min-h-0 flex-1 overflow-auto">
        <File
          file={{ name: surface.path ?? "", contents }}
          options={{
            disableFileHeader: true,
            enableLineSelection: true,
            onLineSelectionEnd: setSelection,
            unsafeCSS: rangeCSS,
            theme,
            themeType: resolvedTheme,
            preferredHighlighter: PREFERRED_HIGHLIGHTER,
            onPostRender(host, instance, phase) {
              if (phase === "unmount") {
                revealed.current = null;
                return;
              }
              for (const row of host.shadowRoot?.querySelectorAll<HTMLElement>(
                "[data-line], [data-column-number]",
              ) ?? []) {
                const n = Number(row.dataset.line ?? row.dataset.columnNumber);
                row.toggleAttribute("data-reader-range", n >= start && n <= end);
                row.toggleAttribute("data-reader-note", byLine.has(n));
              }
              const scroller = host.closest<HTMLElement>(".file-preview-virtualizer");
              if (!scroller || revealed.current === host || !(instance instanceof VirtualizedFile))
                return;
              const estimatedLine = instance.getLinePosition(start);
              if (!estimatedLine || !scroller.clientHeight) return;
              host.style.minHeight = `${Math.ceil(instance.height)}px`;
              const viewportTop = scroller.getBoundingClientRect().top;
              const top = resolveCenteredFileLineScrollTop({
                scrollTop: scroller.scrollTop,
                scrollHeight: scroller.scrollHeight,
                viewportTop,
                viewportHeight: scroller.clientHeight,
                fileTop: scroller.scrollTop + host.getBoundingClientRect().top - viewportTop,
                estimatedLine,
              });
              scroller.scrollTo({
                top,
                behavior: "instant",
              });
              revealed.current = host;
            },
          }}
          lineAnnotations={Array.from(byLine, ([lineNumber, metadata]) => ({
            lineNumber,
            metadata,
          }))}
          renderAnnotation={({ metadata }) =>
            metadata.map((note) => (
              <button
                key={note.id}
                type="button"
                className="flex w-full items-center gap-2 border-s-2 border-warning bg-warning/10 px-3 py-1 text-start text-xs hover:bg-warning/20"
                onClick={(event) => host?.edit(note, event.currentTarget.getBoundingClientRect())}
              >
                <span className="line-clamp-2 whitespace-pre-wrap wrap-anywhere">{note.body}</span>
              </button>
            ))
          }
          selectedLines={selection}
        />
      </Virtualizer>
      {selection && (
        <CodeRefSelectionPopover
          surface={surface}
          startLine={Math.min(selection.start, selection.end)}
          endLine={Math.max(selection.start, selection.end)}
          lines={lines}
          threadRef={threadRef}
          target={draftTarget ?? threadRef}
          onAskSelection={onAskSelection}
          dismiss={() => setSelection(null)}
        />
      )}
    </>
  );
}
