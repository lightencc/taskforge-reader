import type { ReaderAnchorStatus, ReaderCodeRef, ScopedThreadRef } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

import { ContextChip, ContextChipLabel } from "../components/ContextChip";
import { MarkdownLinkContext } from "../components/chat/ChatMarkdownMedia";
import { WorkspaceEntryIcon } from "../components/chat/WorkspaceEntryIcon";
import { Badge } from "../components/ui/badge";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../components/ui/preview-card";
import { useRenderedAppearance } from "../hooks/useTheme";
import { cn } from "../lib/utils";
import { documentChipKindForFileName } from "../pierre-icons";
import { useRightPanelStore } from "../rightPanelStore";

const MAX_SNIPPET_PREVIEW_LINES = 6;

const STATUS_META = {
  exact: {
    label: msg("Exact"),
    description: msg("Matches the referenced lines exactly."),
    badgeVariant: "success",
    dotClassName: "bg-success",
  },
  moved: {
    label: msg("Moved"),
    description: msg("Lines moved in the current workspace."),
    badgeVariant: "info",
    dotClassName: "bg-info",
  },
  changed: {
    label: msg("Needs review"),
    description: msg("Referenced lines changed since capture."),
    badgeVariant: "warning",
    dotClassName: "bg-warning",
  },
  lost: {
    label: msg("Stale / Lost"),
    description: msg("Referenced lines could not be found."),
    badgeVariant: "error",
    dotClassName: "bg-destructive",
  },
} as const satisfies Record<
  ReaderAnchorStatus,
  {
    readonly label: string;
    readonly description: string;
    readonly badgeVariant: "success" | "info" | "warning" | "error";
    readonly dotClassName: string;
  }
>;

function formatCodeRefRangeLabel(startLine: number, endLine?: number): string {
  return endLine !== undefined && endLine !== startLine
    ? `L${startLine}–${endLine}`
    : `L${startLine}`;
}

function formatCodeRefChipLabel(path: string, startLine: number, endLine?: number): string {
  const basename = path.split(/[/\\]/).at(-1) || path;
  return `${basename}:${formatCodeRefRangeLabel(startLine, endLine)}`;
}

function formatCodeRefRevLabel(rev: ReaderCodeRef["rev"] | null | undefined): string | null {
  if (!rev) return null;
  const commit = rev.commit ? rev.commit.slice(0, 7) : null;
  if (commit) {
    return `${commit}${rev.dirtyHash ? "+dirty" : ""}`;
  }
  return rev.dirtyHash ? "dirty" : null;
}

function formatCodeRefSnippetPreview(snippet: string | null | undefined): string | null {
  if (!snippet) return null;
  const trimmed = snippet.trimEnd();
  if (trimmed.length === 0) return null;
  const lines = trimmed.split(/\r\n|\n|\r/);
  if (lines.length <= MAX_SNIPPET_PREVIEW_LINES) {
    return lines.join("\n");
  }
  return `${lines.slice(0, MAX_SNIPPET_PREVIEW_LINES).join("\n")}\n…`;
}

export function openCodeRefInRightPanel(
  threadRef: ScopedThreadRef,
  options: {
    readonly codeRef: ReaderCodeRef | null;
    readonly path: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly keepTab?: boolean;
  },
): void {
  const { codeRef, keepTab = false } = options;
  if (codeRef !== null) {
    const resolvedStart = codeRef.resolvedRange?.[0] ?? codeRef.startLine;
    const resolvedEnd = codeRef.resolvedRange?.[1] ?? codeRef.endLine;
    useRightPanelStore.getState().openReaderCodeRef(threadRef, {
      path: codeRef.resolvedPath ?? codeRef.path,
      startLine: resolvedStart,
      endLine: resolvedEnd,
      rev: codeRef.rev,
      status: codeRef.status,
      ...(codeRef.sym !== undefined ? { sym: codeRef.sym } : {}),
      snippetHash: codeRef.snippetHash,
      snippet: codeRef.snippet,
      ...(codeRef.contextBefore !== undefined ? { contextBefore: codeRef.contextBefore } : {}),
      ...(codeRef.contextAfter !== undefined ? { contextAfter: codeRef.contextAfter } : {}),
      ...(codeRef.nodeId !== undefined ? { nodeId: codeRef.nodeId } : {}),
      ...(codeRef.reason !== undefined ? { relocationReason: codeRef.reason } : {}),
      ...(codeRef.commitUnreachable !== undefined
        ? { commitUnreachable: codeRef.commitUnreachable }
        : {}),
      keepTab,
    });
    return;
  }
  useRightPanelStore.getState().openReaderCodeRef(threadRef, {
    path: options.path,
    startLine: options.startLine,
    endLine: options.endLine,
    keepTab,
  });
}

export interface CodeRefChipProps {
  readonly threadRef: ScopedThreadRef | undefined;
  readonly codeRef: ReaderCodeRef | null;
  readonly path: string;
  readonly panelPath: string | null;
  readonly href: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly copyMarkdown: string;
  readonly spoken: boolean;
  readonly theme?: "light" | "dark" | undefined;
  readonly children?: ReactNode;
  readonly onOpenCodeRef?: ((keepTab: boolean) => void) | undefined;
}

export function CodeRefChip({
  threadRef,
  codeRef,
  path,
  panelPath,
  href,
  startLine,
  endLine,
  copyMarkdown,
  spoken,
  theme,
  children,
  onOpenCodeRef,
}: CodeRefChipProps) {
  const gt = useGT();
  const messages = useMessages();
  const renderedTheme = useRenderedAppearance();
  const resolvedTheme = theme ?? renderedTheme;
  const [open, setOpen] = useState(false);

  const displayPath = codeRef?.resolvedPath ?? codeRef?.path ?? path;
  const effectiveStart = codeRef?.resolvedRange?.[0] ?? codeRef?.startLine ?? startLine;
  const effectiveEnd = codeRef?.resolvedRange?.[1] ?? codeRef?.endLine ?? endLine;
  const status = codeRef?.status ?? null;
  const statusMeta = status !== null ? STATUS_META[status] : null;
  const chipLabel = formatCodeRefChipLabel(displayPath, effectiveStart, effectiveEnd);
  const rangeLabel = formatCodeRefRangeLabel(effectiveStart, effectiveEnd);
  const revLabel = formatCodeRefRevLabel(codeRef?.rev);
  const snippetPreview = formatCodeRefSnippetPreview(codeRef?.snippet);
  const chipKind = documentChipKindForFileName(displayPath) ?? "mention";

  const handleClick = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    const keepTab = event.detail === 2 || event.metaKey || event.ctrlKey;
    if (onOpenCodeRef) {
      onOpenCodeRef(keepTab);
      return;
    }
    if (!threadRef) return;
    openCodeRefInRightPanel(threadRef, {
      codeRef,
      path: panelPath ?? displayPath,
      startLine: effectiveStart,
      endLine: effectiveEnd,
      keepTab,
    });
  };

  const preventMiddleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.button === 1) event.preventDefault();
  };

  const trigger =
    children === undefined ? (
      <ContextChip
        kind={chipKind}
        dir="ltr"
        render={<a href={href} />}
        className="chat-markdown-file-link"
        data-markdown-copy={copyMarkdown}
        data-spoken-file={spoken ? "" : undefined}
        data-reader-coderef=""
        data-reader-coderef-status={status ?? undefined}
        onClick={handleClick}
        onAuxClick={preventMiddleClick}
      >
        <WorkspaceEntryIcon
          path={displayPath}
          environmentId={threadRef?.environmentId}
          theme={resolvedTheme}
        />
        <ContextChipLabel>{chipLabel}</ContextChipLabel>
        {statusMeta ? (
          <span className="inline-flex shrink-0 items-center gap-1">
            <span
              aria-hidden="true"
              data-reader-coderef-dot={status}
              className={cn("inline-block size-1.5 shrink-0 rounded-full", statusMeta.dotClassName)}
            />
            <Badge variant={statusMeta.badgeVariant} size="sm">
              {messages(statusMeta.label)}
            </Badge>
          </span>
        ) : null}
      </ContextChip>
    ) : (
      <a
        href={href}
        className="inline-flex items-center gap-1 select-text"
        data-markdown-copy={copyMarkdown}
        data-reader-coderef=""
        data-reader-coderef-status={status ?? undefined}
        onClick={handleClick}
        onAuxClick={preventMiddleClick}
      >
        <MarkdownLinkContext value>{children}</MarkdownLinkContext>
        {statusMeta ? (
          <span
            aria-label={messages(statusMeta.label)}
            data-reader-coderef-dot={status}
            className={cn("inline-block size-1.5 shrink-0 rounded-full", statusMeta.dotClassName)}
          />
        ) : null}
      </a>
    );

  return (
    <PreviewCard open={open} onOpenChange={setOpen}>
      <PreviewCardTrigger render={trigger} delay={150} closeDelay={100} />
      <PreviewCardPopup align="start" className="w-80">
        <div className="grid gap-1.5 p-2.5 text-xs">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <span className="min-w-0 truncate font-mono text-foreground">
              {displayPath}:{rangeLabel}
            </span>
            {statusMeta ? (
              <Badge variant={statusMeta.badgeVariant} size="sm">
                {messages(statusMeta.label)}
              </Badge>
            ) : null}
          </div>
          {revLabel !== null || (codeRef?.sym != null && codeRef.sym.length > 0) ? (
            <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
              {revLabel !== null ? <code className="font-mono">{revLabel}</code> : null}
              {codeRef?.sym ? (
                <Badge variant="outline" size="sm">
                  {codeRef.sym}
                </Badge>
              ) : null}
            </div>
          ) : null}
          {statusMeta ? (
            <p className="text-muted-foreground">
              {messages(statusMeta.description)}
              {codeRef?.reason && status !== "exact" ? ` (${codeRef.reason})` : ""}
            </p>
          ) : (
            <p className="text-muted-foreground">{gt`Click to inspect code reference.`}</p>
          )}
          {snippetPreview !== null ? (
            <pre className="max-h-36 overflow-x-auto rounded-sm border border-border bg-muted p-2 font-mono text-xs leading-snug text-foreground">
              <code>{snippetPreview}</code>
            </pre>
          ) : null}
        </div>
      </PreviewCardPopup>
    </PreviewCard>
  );
}
