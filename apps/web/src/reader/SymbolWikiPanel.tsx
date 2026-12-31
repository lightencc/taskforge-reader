import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  ReaderCodeEvidence,
  ReaderCodeIndexStatus,
  ReaderCodeResult,
  ReaderSymbolWikiArticle,
  ReaderSymbolWikiSeeAlso,
} from "@t3tools/contracts";
import { useGT, useLocale, useMessages } from "gt-react";
import {
  BookOpenIcon,
  CheckIcon,
  CopyIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  RouteIcon,
} from "lucide-react";
import { Fragment, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { hasUnsavedFiles, subscribeUnsavedFiles } from "~/components/files/projectFilesQueryState";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { atlasTarget } from "./atlas/atlasTypes";
import { CodeIndex, LanguageHint, SemanticScope, statuses } from "./atlas/CodeIndex";
import { openReaderContent } from "./cards/readerCards";
import { invokeCodeRefAsk } from "./codeRefAskHandler";
import { buildReaderCodeRefContextRecord } from "./readerCodeRefContext";
import type { ReaderWorkspace } from "./readerContent";
import type { SymbolTarget } from "./readerSurface";
import {
  generateSymbolWikiCommand,
  openSymbolMap,
  querySymbol,
  symbolSurfaceId,
} from "./SymbolSelection";

type Props = { workspace: ReaderWorkspace; target: SymbolTarget };

function renderInlineCode(text: string) {
  const parts = text.split(/(`[^`]+`)/g);
  let offset = 0;
  return parts.map((part) => {
    const start = offset;
    offset += part.length;
    return part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code
        key={`code-${start}`}
        className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground"
      >
        {part.slice(1, -1)}
      </code>
    ) : (
      <Fragment key={`text-${start}`}>{part}</Fragment>
    );
  });
}

function CopyCodeButton({ text }: { text: string }) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      aria-label={copied ? gt`Copied` : gt`Copy code`}
      onClick={() => {
        void writeTextToClipboard(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  );
}

export function SymbolWikiPanel({ workspace, target }: Props) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const access = useFilesystemReadAccess(workspace.threadRef.environmentId, messages);
  const valid = workspace.workspaceRoot === target.workspaceRoot && access.canReadFiles;
  const status = useEnvironmentQuery(valid ? statuses(atlasTarget(workspace)) : null, messages);
  const dirty = useSyncExternalStore(subscribeUnsavedFiles, () =>
    hasUnsavedFiles(workspace.threadRef.environmentId, workspace.workspaceRoot),
  );
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    status.refresh();
    setAttempt((current) => current + 1);
  };
  if (valid && dirty) {
    return (
      <p role="alert" className="p-4 text-sm">{gt`Save your changes to inspect this symbol.`}</p>
    );
  }
  if (!valid) {
    return (
      <div className="space-y-2 p-4 text-sm">
        <p role="status">
          {workspace.workspaceRoot !== target.workspaceRoot
            ? gt`Source changed`
            : (access.error ?? gt`File read access is required to inspect this symbol.`)}
        </p>
        <Button size="xs" variant="outline" onClick={retry}>{gt`Retry`}</Button>
      </div>
    );
  }
  return (
    <SymbolPage
      key={JSON.stringify([workspace.projectId, workspace.workspaceRoot, target, locale, attempt])}
      workspace={workspace}
      target={target}
      locale={locale}
      live={status.data ?? null}
      retry={retry}
    />
  );
}

function SymbolPage({
  workspace,
  target,
  locale,
  live,
  retry,
}: Props & { locale: string; live: ReaderCodeIndexStatus | null; retry: () => void }) {
  const gt = useGT();
  const request = atlasTarget(workspace);
  const canGenerate = useAtomValue(generateSymbolWikiCommand.permissionAtom(request.environmentId));
  const [article, setArticle] = useState<ReaderSymbolWikiArticle | null>(null);
  const [generating, setGenerating] = useState(canGenerate);
  const [generateFailed, setGenerateFailed] = useState(false);
  const [evidenceState, setEvidenceState] = useState<{
    snapshotId: string;
    result: ReaderCodeResult | null;
  } | null>(null);
  const articleAbort = useRef<AbortController | null>(null);
  const { threadRef, workspaceRoot, draftTarget } = workspace;

  const requestLiveArticle = useEffectEvent((force: boolean, signal: AbortSignal) =>
    runAtomCommand(
      appAtomRegistry,
      generateSymbolWikiCommand,
      {
        ...request,
        input: {
          ...request.input,
          path: target.path,
          line: target.line,
          column: target.column,
          name: target.name,
          ...(target.fileHash ? { fileHash: target.fileHash } : {}),
          locale,
          ...(target.selectionStartLine !== undefined
            ? { selectionStartLine: target.selectionStartLine }
            : {}),
          ...(target.selectionEndLine !== undefined
            ? { selectionEndLine: target.selectionEndLine }
            : {}),
          ...(target.selectedText !== undefined ? { selectedText: target.selectedText } : {}),
          ...(force ? { force: true } : {}),
        },
      },
      { reportFailure: false, signal },
    ),
  );

  function triggerRegenerate() {
    articleAbort.current?.abort();
    const controller = new AbortController();
    articleAbort.current = controller;
    setGenerating(true);
    setGenerateFailed(false);
    void requestLiveArticle(true, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setGenerating(false);
      if (result._tag === "Success") {
        setArticle(result.value);
      } else {
        setGenerateFailed(true);
      }
    });
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch the real-time symbol Wiki article when the keyed symbol tab mounts.
  useEffect(() => {
    if (!canGenerate) return;
    const controller = new AbortController();
    articleAbort.current = controller;
    const { signal } = controller;
    async function load() {
      const result = await requestLiveArticle(false, signal);
      if (signal.aborted) return;
      setGenerating(false);
      if (result._tag === "Success") {
        setArticle(result.value);
      } else {
        setGenerateFailed(true);
      }
    }
    void load();
    return () => {
      controller.abort();
    };
  }, [canGenerate]);

  const snapshotId = live?.state === "ready" ? live.snapshot?.id : undefined;
  const queryEvidence = useEffectEvent((snap: string, signal: AbortSignal) =>
    querySymbol(workspace, target, "details", { snapshot: snap, signal }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Best-effort background lookup for verified callers/callees/LSP hints once the local index snapshot is ready.
  useEffect(() => {
    if (!snapshotId || !target.fileHash) return;
    const snap = snapshotId;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const details = await queryEvidence(snap, signal);
      if (signal.aborted) return;
      setEvidenceState({ snapshotId: snap, result: details });
    }
    void load();
    return () => controller.abort();
  }, [snapshotId, target.fileHash]);

  const indexResult =
    snapshotId && target.fileHash && evidenceState?.snapshotId === snapshotId
      ? evidenceState.result
      : null;
  const evidencePending = Boolean(
    snapshotId && target.fileHash && evidenceState?.snapshotId !== snapshotId,
  );
  const isGenerating = canGenerate && generating;

  const wiki = indexResult?.wiki;
  const service = indexResult?.service;

  function jumpToLocation(
    path: string,
    startLine: number,
    endLine: number,
    column: number,
    fileHash?: string,
    sym?: string,
  ) {
    useRightPanelStore.getState().openReaderCodeRef(threadRef, {
      path,
      startLine,
      endLine,
      ...(fileHash ? { fileHash } : {}),
      focus: { line: startLine, column },
      ...(sym ? { sym } : {}),
    });
  }

  function jumpToEvidence(item: ReaderCodeEvidence) {
    useRightPanelStore.getState().openReaderCodeRef(threadRef, {
      path: item.path,
      startLine: item.startLine,
      endLine: item.endLine,
      snippetHash: item.snippetHash,
      fileHash: item.fileHash,
      ...(item.provenance === "graphify"
        ? {}
        : { focus: { line: item.startLine, column: item.column } }),
    });
  }

  function openSeeAlso(item: ReaderSymbolWikiSeeAlso) {
    const targetPath = item.path ?? article?.definition.path ?? target.path;
    const targetLine = item.line ?? 1;
    const targetCol = item.column ?? 1;
    if (item.path && item.line) {
      const nextTarget: SymbolTarget = {
        workspaceRoot,
        path: targetPath,
        line: targetLine,
        column: targetCol,
        name: item.name,
        fileHash: article?.definition.fileHash ?? target.fileHash,
      };
      useRightPanelStore.getState().openReaderSurface(threadRef, {
        kind: "reader",
        id: symbolSurfaceId(nextTarget),
        subkind: "symbol-wiki",
        title: `${targetLine}:${targetCol} · ${item.name}`,
        path: targetPath,
        startLine: targetLine,
        symbolTarget: nextTarget,
      });
      return;
    }
    jumpToLocation(targetPath, targetLine, targetLine, targetCol, article?.definition.fileHash);
  }

  function addToChat() {
    const def = article?.definition;
    const path = def?.path ?? wiki?.definition.path ?? target.path;
    const startLine = def?.startLine ?? wiki?.definition.startLine ?? target.line;
    const endLine = def?.endLine ?? wiki?.definition.endLine ?? target.line;
    const code = def?.code ?? wiki?.code ?? target.selectedText ?? target.name;
    invokeCodeRefAsk(
      buildReaderCodeRefContextRecord({
        path,
        startLine,
        endLine,
        rev: {
          commit: live?.snapshot?.commit ?? null,
          dirtyHash: wiki?.definition.dirtyHash ?? null,
        },
        symbol: target.name,
        code,
      }),
      draftTarget,
    );
    useRightPanelStore.getState().setMaximized(threadRef, false);
  }

  function openCodeMap() {
    if (wiki) {
      openSymbolMap(workspace, wiki, gt);
      return;
    }
    const def = article?.definition;
    const locPath = def?.path ?? target.path;
    const locLine = def?.startLine ?? target.line;
    const locCol = def?.column ?? target.column;
    const location = `${locPath}:${locLine}:${locCol}`;
    useRightPanelStore.getState().close(threadRef);
    openReaderContent(workspace, {
      kind: "codemaps",
      location,
      question: gt`How does ${{ name: target.name }} at ${{ location }} work? Show its callers and callees with source references.`,
    });
  }

  const groups = {
    references: gt`References`,
    incomingCalls: gt`Callers`,
    outgoingCalls: gt`Callees`,
    candidate: gt`Possible matches · unverified`,
  };

  const def = article?.definition;
  const defBasename = def ? (def.path.split("/").at(-1) ?? def.path) : null;
  const defRangeLabel = def
    ? def.startLine === def.endLine
      ? `${defBasename}#L${def.startLine}`
      : `${defBasename}#L${def.startLine}-${def.endLine}`
    : null;
  const summaryParagraphs = article
    ? article.summary
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
    : [];

  return (
    <section
      aria-label={gt`Symbol Wiki`}
      className="h-full min-w-0 space-y-5 overflow-auto p-4 text-sm wrap-anywhere"
    >
      <header className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <BookOpenIcon className="size-3.5" />
            <span>{gt`Symbol Wiki`}</span>
            {article?.degraded && <Badge variant="outline">{gt`Static preview`}</Badge>}
            {article && !article.degraded && article.cached && (
              <Badge variant="outline">{gt`Cached`}</Badge>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {canGenerate && (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={isGenerating}
                aria-label={gt`Regenerate Wiki`}
                onClick={triggerRegenerate}
              >
                <RefreshCwIcon />
              </Button>
            )}
            <Button size="xs" variant="outline" onClick={addToChat}>
              <MessageSquarePlusIcon />
              {gt`Add to chat`}
            </Button>
            <Button size="xs" variant="outline" onClick={openCodeMap}>
              <RouteIcon />
              {gt`Generate code map`}
            </Button>
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <h2 className="font-mono text-lg font-semibold text-foreground">{target.name}</h2>
            <span className="font-mono text-xs text-muted-foreground">
              {article?.symbolKind ?? "symbol"} ({gt`symbol`})
            </span>
          </div>
          <p className="font-mono text-xs text-muted-foreground">
            {def
              ? `${def.path}:${def.startLine}`
              : `${target.path}:${target.line}:${target.column}`}
          </p>
        </div>

        {service && (service.state === "missing" || service.state === "installed") && (
          <p className="text-xs italic text-muted-foreground">
            {gt`Hint: Install or configure ${{ server: service.server }} for deeper cross-file symbol navigation.`}
          </p>
        )}
      </header>

      {isGenerating && !article && (
        <div role="status" className="space-y-2 rounded-lg border border-border/70 bg-muted/25 p-3">
          <p className="text-xs font-medium text-foreground">{gt`Generating live symbol Wiki…`}</p>
          <p className="text-xs text-muted-foreground">
            {gt`Analyzing definition, surrounding context, and usages for ${{ name: target.name }}.`}
          </p>
          {wiki && (
            <pre className="mt-2 overflow-x-auto rounded-md border bg-background p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap">
              {wiki.signature || wiki.definition.preview}
            </pre>
          )}
        </div>
      )}

      {generateFailed && !article && (
        <div role="alert" className="space-y-2 rounded-lg border border-destructive/40 p-3 text-xs">
          <p>{gt`Could not generate the live symbol Wiki.`}</p>
          <div className="flex gap-2">
            {canGenerate && (
              <Button size="xs" variant="outline" onClick={triggerRegenerate}>
                {gt`Retry`}
              </Button>
            )}
            <Button size="xs" variant="ghost" onClick={retry}>{gt`Refresh index`}</Button>
          </div>
        </div>
      )}

      {article && (
        <>
          {article.degraded && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <span>{gt`Showing static analysis preview because the AI model is unavailable.`}</span>
              {canGenerate && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={isGenerating}
                  onClick={triggerRegenerate}
                >
                  {gt`Retry`}
                </Button>
              )}
            </div>
          )}

          {summaryParagraphs.length > 0 && (
            <section className="space-y-2.5 text-sm leading-6 text-foreground">
              {summaryParagraphs.map((paragraph) => (
                <p key={paragraph}>{renderInlineCode(paragraph)}</p>
              ))}
            </section>
          )}

          {def && (
            <section className="space-y-3">
              <h3 className="text-base font-semibold text-foreground">{gt`Definition`}</h3>
              <div className="overflow-hidden rounded-lg border border-border bg-muted/35">
                <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-muted/50 px-3 py-1.5 text-xs">
                  <button
                    type="button"
                    className="min-w-0 truncate font-mono text-primary hover:underline"
                    onClick={() =>
                      jumpToLocation(
                        def.path,
                        def.startLine,
                        def.endLine,
                        def.column,
                        def.fileHash,
                        article.symbolName,
                      )
                    }
                  >
                    {defRangeLabel}
                  </button>
                  <CopyCodeButton text={def.code} />
                </div>
                <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
                  <code>{def.code}</code>
                </pre>
              </div>

              {article.params.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-foreground">{gt`Params`}</h4>
                  <ul className="list-disc space-y-1 ps-5 text-xs leading-5">
                    {article.params.map((param) => (
                      <li key={param.name}>
                        <code className="font-mono font-medium text-primary">{param.name}</code>
                        {param.description && <span>: {renderInlineCode(param.description)}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {article.returns.length > 0 && (
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-foreground">{gt`Returns`}</h4>
                  <ul className="list-disc space-y-1 ps-5 text-xs leading-5">
                    {article.returns.map((item) => (
                      <li key={`${item.type}:${item.description}`}>
                        {item.type && (
                          <code className="font-mono font-medium text-primary">{item.type}</code>
                        )}
                        {item.type && item.description && <span>: </span>}
                        {item.description && <span>{renderInlineCode(item.description)}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {article.sideEffects && (
                <p className="text-xs leading-5">
                  <strong className="font-semibold text-foreground">{gt`Side effects`}:</strong>{" "}
                  {renderInlineCode(article.sideEffects)}
                </p>
              )}
            </section>
          )}

          {article.exampleUsages && (
            <section className="space-y-2.5 border-t border-border/70 pt-4">
              <h3 className="text-base font-semibold text-foreground">{gt`Example Usages`}</h3>
              <p className="text-sm leading-6 text-foreground">
                {renderInlineCode(article.exampleUsages.description)}
              </p>
              {article.exampleUsages.code && (
                <div className="overflow-hidden rounded-lg border border-border bg-muted/35">
                  <div className="flex items-center justify-between gap-2 border-b border-border/80 bg-muted/50 px-3 py-1 text-xs">
                    <span className="font-mono text-muted-foreground">
                      {article.exampleUsages.language ?? article.language}
                    </span>
                    <CopyCodeButton text={article.exampleUsages.code} />
                  </div>
                  <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
                    <code>{article.exampleUsages.code}</code>
                  </pre>
                </div>
              )}
            </section>
          )}

          {article.notes.length > 0 && (
            <section className="space-y-2 border-t border-border/70 pt-4">
              <h3 className="text-base font-semibold text-foreground">{gt`Notes`}</h3>
              <ul className="list-disc space-y-1.5 ps-5 text-sm leading-6 text-foreground">
                {article.notes.map((note) => (
                  <li key={note}>{renderInlineCode(note)}</li>
                ))}
              </ul>
            </section>
          )}

          {article.seeAlso.length > 0 && (
            <section className="space-y-2 border-t border-border/70 pt-4">
              <h3 className="text-base font-semibold text-foreground">{gt`See Also`}</h3>
              <ul className="list-disc space-y-1.5 ps-5 text-sm leading-6">
                {article.seeAlso.map((item) => (
                  <li key={`${item.name}-${item.path ?? ""}-${item.line ?? ""}`}>
                    <button
                      type="button"
                      className="font-mono font-medium text-primary hover:underline"
                      onClick={() => openSeeAlso(item)}
                    >
                      {item.name}
                    </button>
                    {item.description && (
                      <span className="text-foreground">
                        : {renderInlineCode(item.description)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {evidencePending && (
        <p role="status" className="text-xs text-muted-foreground">
          {gt`Checking references…`}
        </p>
      )}

      {!evidencePending &&
        Object.entries(groups).map(([key, title]) => {
          const rows = indexResult?.evidence.filter((item) => item.relation === key);
          if (!rows?.length) return null;
          return (
            <section key={key} className="space-y-2 border-t border-border/70 pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {title}
              </h3>
              <div className="space-y-2">
                {rows.map((item) => (
                  <button
                    key={JSON.stringify([item.path, item.startLine, item.column, item.callSite])}
                    type="button"
                    className="block w-full rounded-md border border-border/70 bg-muted/20 px-2.5 py-2 text-start text-xs hover:border-primary/60 hover:text-primary"
                    onClick={() => jumpToEvidence(item)}
                  >
                    <span className="block font-mono font-medium">
                      {(key === "incomingCalls" || key === "outgoingCalls") && item.name && (
                        <strong>{item.name} · </strong>
                      )}
                      {item.path}:{item.startLine}:{item.column}
                    </span>
                    <span className="mt-0.5 block font-mono leading-relaxed whitespace-pre-wrap text-muted-foreground">
                      {item.preview}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          );
        })}

      {live?.state === "paused" && (
        <div className="border-t border-border/70 pt-3">
          <CodeIndex workspace={workspace} search={false} />
        </div>
      )}

      {service && (
        <div className="border-t border-border/70 pt-3">
          <LanguageHint service={service} />
          {indexResult?.semanticScope && <SemanticScope scope={indexResult.semanticScope} />}
        </div>
      )}
    </section>
  );
}
