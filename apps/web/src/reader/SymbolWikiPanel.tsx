import type {
  ReaderCodeEvidence,
  ReaderCodeIndexStatus,
  ReaderCodeResult,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon, BookOpenIcon, MessageSquarePlusIcon, RouteIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { hasUnsavedFiles, subscribeUnsavedFiles } from "~/components/files/projectFilesQueryState";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRightPanelStore } from "~/rightPanelStore";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { atlasTarget } from "./atlas/atlasTypes";
import { CodeIndex, LanguageHint, SemanticScope, statuses } from "./atlas/CodeIndex";
import { invokeCodeRefAsk } from "./codeRefAskHandler";
import { buildReaderCodeRefContextRecord } from "./readerCodeRefContext";
import type { ReaderWorkspace } from "./readerContent";
import type { SymbolTarget } from "./readerSurface";
import { openSymbolMap, querySymbol } from "./SymbolSelection";

type Props = { workspace: ReaderWorkspace; target: SymbolTarget; map?: boolean };
export function SymbolWikiPanel({ workspace, target, map = false }: Props) {
  const gt = useGT();
  const messages = useMessages();
  const access = useFilesystemReadAccess(workspace.threadRef.environmentId, messages);
  const valid = workspace.workspaceRoot === target.workspaceRoot && access.canReadFiles;
  const status = useEnvironmentQuery(valid ? statuses(atlasTarget(workspace)) : null, messages);
  const snapshot = status.data?.snapshot;
  const dirty = useSyncExternalStore(subscribeUnsavedFiles, () =>
    hasUnsavedFiles(workspace.threadRef.environmentId, workspace.workspaceRoot),
  );
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    status.refresh();
    setAttempt(attempt + 1);
  };
  if (valid && dirty)
    return (
      <p role="alert" className="p-4 text-sm">{gt`Save your changes to inspect this symbol.`}</p>
    );
  if (valid && !status.error && status.data?.state === "paused")
    return (
      <div className="overflow-auto p-4">
        <CodeIndex workspace={workspace} search={false} />
      </div>
    );
  if (
    valid &&
    snapshot &&
    (status.data?.state === "ready" || status.data?.state === "indexing") &&
    !status.error
  ) {
    return (
      <SymbolPage
        key={JSON.stringify([snapshot.id, workspace, target, attempt])}
        workspace={workspace}
        target={target}
        map={map}
        snapshot={snapshot.id}
        live={status.data}
        retry={retry}
      />
    );
  }
  return (
    <div className="space-y-2 p-4 text-sm">
      <p role="status">
        {workspace.workspaceRoot !== target.workspaceRoot
          ? gt`Source changed`
          : (access.error ??
            status.error ??
            (status.data?.state === "error" ? gt`Index unavailable` : gt`Checking index…`))}
      </p>
      <Button size="xs" variant="outline" onClick={retry}>{gt`Retry`}</Button>
    </div>
  );
}

function SymbolPage({
  map,
  workspace,
  target,
  snapshot,
  live,
  retry,
}: Props & { snapshot: string; live: ReaderCodeIndexStatus; retry: () => void }) {
  const gt = useGT();
  const [answer, setResult] = useState<ReaderCodeResult | null>();
  const [declaration, setDeclaration] = useState<ReaderCodeResult | null>();
  const [pending, setPending] = useState(true);
  const [checking, setChecking] = useState(false);
  const [definitionUnverified, setDefinitionUnverified] = useState(false);
  const request = useRef<AbortController | null>(null);
  const { threadRef, workspaceRoot, draftTarget } = workspace;
  const setting = declaration?.service?.setting ?? answer?.service?.setting;
  const current = live.languages.find((language) => language.service?.setting === setting)?.service;
  const revision = answer?.status.lspRevision ?? 0;
  const newer = (live.lspRevision ?? 0) > revision;
  const getLiveRevision = useStableCallback(() => live.lspRevision ?? 0);
  const offline = current?.state === "failed" && (live.lspRevision ?? 0) >= revision;
  const expired =
    (answer?.semantic === "used" || answer?.service?.state === "ready") && (newer || offline);
  const recovered =
    newer && current?.state === "ready" && (expired || answer?.service?.state === "failed");
  const phase = pending ? "declaration" : (expired && offline) || recovered ? "details" : null;
  const read = useEffectEvent((phase: "declaration" | "details", signal: AbortSignal) =>
    querySymbol(workspace, target, phase, { snapshot, signal }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The keyed page owns its lookup. On service loss or recovery cancel any pending checks and reload against the live service state.
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    async function load(start: "details" | "declaration") {
      const first = await read(start, signal);
      if (signal.aborted) return;
      if (start === "declaration") setDeclaration(first);
      setChecking(false);
      setResult(first);
      if (
        start === "declaration" &&
        first?.status.state === "ready" &&
        (first.wiki || first.symbolIssue === "unresolved")
      ) {
        const details = await read("details", signal);
        if (signal.aborted) return;
        setResult(details);
      }
      setPending(false);
    }
    if (phase) void load(phase);
    return () => controller.abort();
  }, [phase]);

  const result = expired && answer && answer.symbolIssue !== "changed" ? declaration : answer;
  const service = expired || recovered ? current : result?.service;
  const wiki = result?.wiki;
  const definition = wiki?.definition;
  function jump(item: ReaderCodeEvidence, position?: { line: number; column: number }) {
    useRightPanelStore.getState().openReaderCodeRef(threadRef, {
      path: item.path,
      startLine: item.startLine,
      endLine: item.endLine,
      snippetHash: item.snippetHash,
      fileHash: item.fileHash,
      ...(item.provenance === "graphify"
        ? {}
        : { focus: position ?? { line: item.startLine, column: item.column } }),
      ...(position ? { sym: target.name } : {}),
    });
  }
  async function follow(action: "definition" | "chat" | "map") {
    const signal = request.current?.signal;
    if (!wiki || !definition || !signal || signal.aborted) return;
    setChecking(true);
    const fresh = await querySymbol(workspace, target, "details", {
      snapshot,
      signal,
      includeRevision: action === "chat",
      recheck: action === "definition",
    });
    if (signal.aborted) return;
    setChecking(false);
    if (
      !fresh?.wiki ||
      fresh.wiki.identity !== wiki.identity ||
      fresh.status.state !== "ready" ||
      fresh.status.snapshot?.id !== snapshot ||
      hasUnsavedFiles(threadRef.environmentId, workspaceRoot)
    ) {
      setResult(fresh && { ...fresh, symbolIssue: "changed" });
      return;
    }
    if (action === "definition") {
      const freshRevision = fresh.status.lspRevision ?? 0;
      const { position } = fresh.wiki;
      const direct =
        position.path === target.path &&
        position.line === target.line &&
        position.column === target.column;
      if (
        fresh.symbolIssue ||
        freshRevision !== revision ||
        freshRevision < getLiveRevision() ||
        fresh.service?.state === "failed" ||
        (!direct && (fresh.semantic !== "used" || fresh.service?.state !== "ready"))
      ) {
        setDefinitionUnverified(true);
        return;
      }
      jump(fresh.wiki.definition, { line: position.line, column: position.column });
      return;
    }
    if (action === "map") {
      openSymbolMap(workspace, target, gt);
      return;
    }
    if (fresh.wiki.definition.dirtyHash === undefined) {
      setResult(null);
      return;
    }
    invokeCodeRefAsk(
      buildReaderCodeRefContextRecord({
        path: definition.path,
        startLine: definition.startLine,
        endLine: definition.endLine,
        rev: { commit: fresh.status.snapshot.commit, dirtyHash: fresh.wiki.definition.dirtyHash },
        symbol: target.name,
        code: fresh.wiki.code,
      }),
      draftTarget,
    );
    useRightPanelStore.getState().setMaximized(threadRef, false);
  }

  const sources = {
    "tree-sitter": "Tree-sitter",
    "typescript-ast": "TypeScript AST",
    lsp: "LSP",
    "full-text": gt`Text match`,
    graphify: "Graphify",
  };
  const groups = {
    references: gt`References`,
    incomingCalls: gt`Callers`,
    outgoingCalls: gt`Callees`,
    candidate: gt`Possible matches · unverified`,
  };
  const labels = {
    returns: gt`May return`,
    calls: gt`May call`,
    caller: gt`Called by`,
    documentation: gt`Documentation`,
    member: gt`Member`,
  };
  const isTestPath = (path: string) =>
    /(?:^|\/)(?:__tests__|__fixtures__|__mocks__|__snapshots__|tests?|specs?|fixtures?|testdata|e2e|androidTest|iosTest|[A-Za-z0-9_-]*(?:UITests|Tests))(?:\/|$)|(?:^|\/)test_|[._-](?:test|tests|spec|specs|etest|golden|mock|fixture)\.|(?:Test|Tests|Spec|Specs)\.(?:kt|java|swift|cs|rb|py)$/i.test(
      path,
    );
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  const verifiedIncoming =
    result?.evidence.filter(
      (item) => item.relation === "incomingCalls" || item.relation === "references",
    ) ?? [];
  const verifiedOutgoing =
    result?.evidence.filter((item) => item.relation === "outgoingCalls") ?? [];
  const candidateRows = result?.evidence.filter((item) => item.relation === "candidate") ?? [];
  const productionCandidates = candidateRows.filter((item) => !isTestPath(item.path));
  const testCandidates = candidateRows.filter((item) => isTestPath(item.path));
  const staticCalls =
    wiki?.explanation?.facts.filter((fact) => fact.kind === "calls").map((fact) => fact.evidence) ??
    [];
  const staticMembers =
    wiki?.explanation?.facts
      .filter((fact) => fact.kind === "member")
      .map((fact) => fact.evidence) ?? [];
  const mapLeftItems = (
    verifiedIncoming.length > 0 ? verifiedIncoming : productionCandidates
  ).slice(0, 6);
  const mapRightItems = (
    verifiedOutgoing.length > 0
      ? verifiedOutgoing
      : staticCalls.length > 0
        ? staticCalls
        : staticMembers
  ).slice(0, 6);
  const hasAnyMapEdges = mapLeftItems.length > 0 || mapRightItems.length > 0;
  const stale =
    definitionUnverified ||
    result === null ||
    result?.symbolIssue === "changed" ||
    (result && result.status.snapshot?.id !== snapshot) ||
    (result && result.status.state !== "ready");
  return (
    <section
      aria-label={map ? gt`Code map` : gt`Symbol Wiki`}
      className="h-full min-w-0 space-y-4 overflow-auto p-4 text-sm wrap-anywhere"
    >
      <header className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <BookOpenIcon className="size-3.5" />
          {map ? gt`Code map` : gt`Symbol Wiki`}
        </div>
        <h2 className="font-mono text-lg font-semibold">{target.name}</h2>
        {(!definition ||
          definition.path !== target.path ||
          definition.startLine !== target.line ||
          definition.endLine !== target.line ||
          definition.column !== target.column) && (
          <p className="font-mono text-xs text-muted-foreground">
            {target.path}:{target.line}:{target.column}
          </p>
        )}
      </header>
      {stale ? (
        <div className="space-y-2">
          <p role="alert">
            {definitionUnverified
              ? gt`No verified definition in this index.`
              : result === null
                ? gt`Index unavailable`
                : gt`Source changed. Reopen the symbol from the current file.`}
          </p>
          <Button size="xs" variant="outline" onClick={retry}>{gt`Retry`}</Button>
        </div>
      ) : (
        <>
          {wiki && definition && (
            <>
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <Badge variant="outline">{sources[definition.provenance]}</Badge>
                  <button
                    type="button"
                    className="min-w-0 text-start font-mono text-xs text-primary hover:underline"
                    disabled={checking || phase !== null}
                    onClick={() => void follow("definition")}
                  >
                    {definition.path}:{definition.startLine}
                    {definition.startLine === definition.endLine
                      ? ":" + wiki.position.column
                      : "–" + definition.endLine}
                  </button>
                </div>
                <pre className="rounded-md border bg-muted/60 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
                  {wiki.signature || definition.preview}
                </pre>
                {wiki.parameters !== null && (
                  <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">{gt`Parameters`}</dt>
                    <dd className="font-mono">{wiki.parameters || "()"}</dd>
                    <dt className="text-muted-foreground">{gt`Returns`}</dt>
                    <dd className="font-mono">{wiki.returns ?? gt`Unknown`}</dd>
                  </dl>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={checking || phase !== null}
                  onClick={() => void follow("definition")}
                >{gt`Go to definition`}</Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={checking || pending}
                  onClick={() => void follow("chat")}
                >
                  <MessageSquarePlusIcon />
                  {gt`Add to chat`}
                </Button>
                {!map && (
                  <Button
                    size="xs"
                    disabled={checking || pending}
                    onClick={() => void follow("map")}
                  >
                    <RouteIcon />
                    {gt`Generate code map`}
                  </Button>
                )}
              </div>
              {map && wiki && definition && (
                <section
                  aria-label={gt`Call flow map`}
                  className="space-y-3 rounded-lg border border-border/70 bg-muted/20 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground">{gt`Call flow map`}</span>
                    <Badge variant="outline">
                      {verifiedIncoming.length > 0 || verifiedOutgoing.length > 0
                        ? gt`Verified via LSP`
                        : gt`Static syntax graph`}
                    </Badge>
                  </div>
                  <div className="grid grid-cols-1 gap-3 @2xl/reading:grid-cols-[minmax(0,1fr)_auto_minmax(10rem,0.85fr)_auto_minmax(0,1fr)] @2xl/reading:items-center">
                    <div className="min-w-0 space-y-1.5">
                      <div className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                        {verifiedIncoming.length > 0
                          ? gt`Callers`
                          : gt`Possible callers (production)`}
                      </div>
                      {mapLeftItems.length > 0 ? (
                        <ul className="space-y-1">
                          {mapLeftItems.map((item) => (
                            <li
                              key={JSON.stringify([item.path, item.startLine, item.column])}
                              className="min-w-0"
                            >
                              <button
                                type="button"
                                className="w-full min-w-0 rounded-md border border-border/70 bg-background px-2 py-1.5 text-left text-xs transition-colors hover:border-primary/60 hover:text-primary"
                                onClick={() => jump(item)}
                              >
                                <span className="block truncate font-mono font-medium">
                                  {item.path.split("/").at(-1)}:{item.startLine}
                                </span>
                                <span className="block truncate font-mono text-2xs text-muted-foreground">
                                  {item.preview}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="rounded-md border border-dashed border-border/70 px-2 py-2 text-xs text-muted-foreground">
                          {gt`No production callers found`}
                        </p>
                      )}
                    </div>
                    <div className="hidden justify-center text-muted-foreground @2xl/reading:flex">
                      <ArrowRightIcon className="size-4" />
                    </div>
                    <div className="min-w-0 space-y-1.5 rounded-lg border-2 border-primary/50 bg-background p-3 shadow-xs">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <Badge variant="outline">{sources[definition.provenance]}</Badge>
                        <span className="font-mono text-2xs text-muted-foreground">
                          L{definition.startLine}–{definition.endLine}
                        </span>
                      </div>
                      <div className="truncate font-mono text-sm font-semibold text-foreground">
                        {target.name}
                      </div>
                      <div className="truncate font-mono text-2xs text-muted-foreground">
                        {definition.path}
                      </div>
                    </div>
                    <div className="hidden justify-center text-muted-foreground @2xl/reading:flex">
                      <ArrowRightIcon className="size-4" />
                    </div>
                    <div className="min-w-0 space-y-1.5">
                      <div className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                        {verifiedOutgoing.length > 0
                          ? gt`Callees`
                          : staticCalls.length > 0
                            ? gt`Direct calls (AST)`
                            : gt`Members (AST)`}
                      </div>
                      {mapRightItems.length > 0 ? (
                        <ul className="space-y-1">
                          {mapRightItems.map((item) => (
                            <li
                              key={JSON.stringify([
                                item.path,
                                item.startLine,
                                item.column,
                                item.name,
                              ])}
                              className="min-w-0"
                            >
                              <button
                                type="button"
                                className="w-full min-w-0 rounded-md border border-border/70 bg-background px-2 py-1.5 text-left text-xs transition-colors hover:border-primary/60 hover:text-primary"
                                onClick={() => jump(item)}
                              >
                                <span className="block truncate font-mono font-medium">
                                  {item.name || item.preview}
                                </span>
                                <span className="block truncate font-mono text-2xs text-muted-foreground">
                                  {item.path.split("/").at(-1)}:L{item.startLine}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="rounded-md border border-dashed border-border/70 px-2 py-2 text-xs text-muted-foreground">
                          {gt`No direct calls found`}
                        </p>
                      )}
                    </div>
                  </div>
                </section>
              )}
              {!!wiki.explanation?.facts.length && (
                <section className="space-y-2 border-t pt-3">
                  <h3 className="text-xs font-medium">{gt`Inferred from source`}</h3>
                  {wiki.explanation.facts.map(({ kind, evidence }) => (
                    <button
                      type="button"
                      key={JSON.stringify([
                        kind,
                        evidence.path,
                        evidence.startLine,
                        evidence.column,
                      ])}
                      className="flex w-full items-baseline gap-2 text-start text-xs hover:text-primary"
                      onClick={() => jump(evidence)}
                    >
                      <span className="shrink-0 text-muted-foreground">{labels[kind]}</span>
                      <span
                        className={
                          kind === "documentation"
                            ? "min-w-0 flex-1 leading-relaxed"
                            : "min-w-0 flex-1 font-mono"
                        }
                      >
                        {evidence.name || evidence.preview}
                      </span>
                      <span className="shrink-0 font-mono text-primary">L{evidence.startLine}</span>
                    </button>
                  ))}
                </section>
              )}
            </>
          )}
          {checking && (
            <p role="status" className="text-xs text-muted-foreground">{gt`Checking…`}</p>
          )}
          {pending ? (
            <p
              role="status"
              className="text-xs text-muted-foreground"
            >{gt`Checking references…`}</p>
          ) : (
            <>
              {wiki && result?.symbolIssue === "ambiguous" && (
                <p className="text-xs text-muted-foreground">{gt`References cannot be separated by overload.`}</p>
              )}
              {!wiki && (
                <p role="status">
                  {result?.symbolIssue === "ambiguous"
                    ? gt`Multiple definitions. Select a declaration.`
                    : result?.symbolIssue === "unindexed"
                      ? gt`This file is outside the current sample or has moved.`
                      : gt`No verified definition in this index.`}
                </p>
              )}
              {service ? (
                <div className="border-t pt-3">
                  <LanguageHint service={service} />
                  {(expired || service.state === "failed") && (
                    <Button size="xs" variant="outline" onClick={retry}>{gt`Retry`}</Button>
                  )}
                  {result?.semanticScope && <SemanticScope scope={result.semanticScope} />}
                  {service.state === "ready" && (
                    <p className="mt-1 text-xs text-muted-foreground">{gt`Isolated snapshot · results may be incomplete`}</p>
                  )}
                </div>
              ) : (
                result?.symbolIssue !== "unindexed" && (
                  <p className="text-xs text-muted-foreground">{gt`Language server unsupported`}</p>
                )
              )}
              {result?.status.partial && (
                <p className="text-xs text-muted-foreground">{gt`Some files were skipped or exceeded the index budget.`}</p>
              )}
              {map &&
                wiki &&
                !hasAnyMapEdges &&
                !result?.evidence.some(
                  (item) => item.relation === "incomingCalls" || item.relation === "outgoingCalls",
                ) && (
                  <p role="status">{gt`No verified calls in this index. Check the language server and index coverage.`}</p>
                )}
              {Object.entries(groups).map(([key, title]) => {
                const rows = result?.evidence.filter((item) => item.relation === key);
                if (!rows?.length) return null;
                if (key === "candidate") {
                  const visibleProduction = showAllCandidates
                    ? productionCandidates
                    : productionCandidates.slice(0, 6);
                  const visibleTests = showAllCandidates
                    ? testCandidates
                    : testCandidates.slice(0, productionCandidates.length > 0 ? 4 : 6);
                  return (
                    <section key={key} className="space-y-3 border-t pt-3">
                      {productionCandidates.length > 0 && (
                        <div className="space-y-2">
                          <h3 className="text-xs font-medium">
                            {gt`Production matches · unverified`} ({productionCandidates.length})
                          </h3>
                          {visibleProduction.map((item) => (
                            <button
                              key={JSON.stringify([item.path, item.startLine, item.column])}
                              type="button"
                              className="block w-full text-start text-xs hover:text-primary"
                              onClick={() => jump(item)}
                            >
                              <span className="block font-mono">
                                {item.path}:{item.startLine}:{item.column}
                              </span>
                              <span className="mt-0.5 block font-mono leading-relaxed whitespace-pre-wrap text-muted-foreground">
                                {item.preview}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {testCandidates.length > 0 && (
                        <div className="space-y-2">
                          <h3 className="text-xs font-medium text-muted-foreground">
                            {gt`Test matches · unverified`} ({testCandidates.length})
                          </h3>
                          {visibleTests.map((item) => (
                            <button
                              key={JSON.stringify([item.path, item.startLine, item.column])}
                              type="button"
                              className="block w-full text-start text-xs hover:text-primary"
                              onClick={() => jump(item)}
                            >
                              <span className="block font-mono">
                                {item.path}:{item.startLine}:{item.column}
                              </span>
                              <span className="mt-0.5 block font-mono leading-relaxed whitespace-pre-wrap text-muted-foreground">
                                {item.preview}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {!showAllCandidates &&
                        (productionCandidates.length > visibleProduction.length ||
                          testCandidates.length > visibleTests.length) && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setShowAllCandidates(true)}
                          >
                            {gt`Show more`} (
                            {productionCandidates.length -
                              visibleProduction.length +
                              (testCandidates.length - visibleTests.length)}
                            )
                          </Button>
                        )}
                    </section>
                  );
                }
                return (
                  <section key={key} className="space-y-2 border-t pt-3">
                    <h3 className="text-xs font-medium">
                      {map && key === "incomingCalls"
                        ? title + " → " + target.name
                        : map && key === "outgoingCalls"
                          ? target.name + " → " + title
                          : title}
                    </h3>
                    {rows.map((item) => {
                      const site =
                        item.relation === "outgoingCalls" &&
                        definition &&
                        item.callSite?.path === definition.path
                          ? item.callSite
                          : undefined;
                      return (
                        <div
                          key={JSON.stringify([
                            item.path,
                            item.startLine,
                            item.column,
                            item.callSite,
                          ])}
                          className="space-y-1 text-xs"
                        >
                          {site && definition && (
                            <button
                              type="button"
                              className="block w-full text-start hover:text-primary"
                              onClick={() =>
                                useRightPanelStore.getState().openReaderCodeRef(threadRef, {
                                  path: site.path,
                                  startLine: site.line,
                                  endLine: site.line,
                                  fileHash: definition.fileHash,
                                  focus: { line: site.line, column: site.column },
                                })
                              }
                            >
                              <strong>{item.name}</strong> · {gt`Called by`} {definition.name}
                              <span className="block font-mono">
                                {site.path}:{site.line}:{site.column}
                              </span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="block w-full text-start hover:text-primary"
                            onClick={() => jump(item)}
                          >
                            <span className="block font-mono">
                              {site && (
                                <span className="text-primary">{gt`Go to definition`} · </span>
                              )}
                              {!site &&
                                (key === "incomingCalls" || key === "outgoingCalls") &&
                                item.name && <strong>{item.name} · </strong>}
                              {item.path}:{item.startLine}:{item.column}
                            </span>
                            <span className="mt-0.5 block font-mono leading-relaxed whitespace-pre-wrap text-muted-foreground">
                              {item.preview}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                  </section>
                );
              })}
            </>
          )}
        </>
      )}
    </section>
  );
}
