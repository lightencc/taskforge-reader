import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  READER_WS_METHODS,
  type ReaderCodeEvidence,
  type ReaderCodeIndexAction,
  type ReaderCodeQuery,
  type ReaderCodeSnapshot,
  type ReaderContentRef,
  type ReaderLanguageService,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, RouteIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentQuery } from "~/state/query";
import type { ReaderWorkspace } from "../readerContent";
import { atlasTarget } from "./atlasTypes";

export const statuses = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  tag: READER_WS_METHODS.codeIndexStatus,
  label: "reader:code-index",
  refreshIntervalMs: 5_000,
  idleTtlMs: 20_000,
  isFinal: (value) => value.state === "paused" || value.state === "error",
});
export const queries = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  tag: READER_WS_METHODS.queryWorkspaceCode,
  label: "reader:query-code",
  idleTtlMs: 10_000,
});
// An explicit reference lookup must recheck bindings, even on the same snapshot.
const references = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  tag: READER_WS_METHODS.queryWorkspaceCode,
  label: "reader:references",
  idleTtlMs: 0,
  staleTimeMs: 0,
});
const action = createEnvironmentRpcCommand(connectionAtomRuntime, {
  tag: READER_WS_METHODS.codeIndexAction,
  label: "reader:code-index-action",
});

export function SemanticScope({ scope }: { scope: string }) {
  const gt = useGT();
  return (
    <p className="text-xs text-muted-foreground wrap-anywhere">
      {gt`Scope`} · <code>{scope}</code> + {gt`Dependencies`}
    </p>
  );
}

export function LanguageHint({ service }: { service: ReaderLanguageService }) {
  const gt = useGT();
  const partial = service.state === "incomplete" && !service.project;
  const labels = {
    missing: gt`Language server not installed`,
    installed: gt`Installed but not configured`,
    incomplete: partial
      ? gt`Limited coverage. Check call sites and targets in source.`
      : gt`Project configuration incomplete`,
    configured: gt`Language server configured`,
    ready: gt`Language server ready`,
    isolated: gt`Process isolation unavailable`,
    failed: gt`Language server unavailable`,
  };
  return (
    <div className="space-y-1 break-words text-xs text-muted-foreground">
      <p>
        <code>{service.server}</code> · {labels[service.state]}
      </p>
      {service.project && (
        <p>
          {service.state !== "incomplete" && gt`Project configuration incomplete`}{" "}
          <code>{service.project}</code>
        </p>
      )}
      {(service.state === "missing" || service.state === "installed") && (
        <>
          <p className="break-all">
            {gt`Set the server path on the host`} · <code>{service.setting}</code>
          </p>
          {service.state === "missing" && service.installation.startsWith("https://") && (
            <a
              className="inline-flex items-center gap-1 text-primary hover:underline"
              href={service.installation}
              target="_blank"
              rel="noreferrer"
            >
              {gt`Installation guide`}
              <ArrowUpRightIcon className="size-3" />
            </a>
          )}
        </>
      )}
    </div>
  );
}

export function CodeIndex({
  workspace,
  search,
  open,
  defaultOperation = "text",
}: {
  workspace: ReaderWorkspace;
  search: boolean;
  open?: (content: ReaderContentRef) => void;
  defaultOperation?: "text" | "definition";
}) {
  const gt = useGT();
  const messages = useMessages();
  const request = atlasTarget(workspace);
  const statusQuery = useEnvironmentQuery(statuses(request), messages);
  const status = statusQuery.data;
  const permitted = useAtomValue(action.permissionAtom(request.environmentId));
  const [value, setValue] = useState("");
  const [submitted, setSubmitted] = useState<ReaderCodeQuery | null>(null);
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState(false);
  const searchQuery = submitted?.operation === "references" ? references : queries;
  const lookup = useEnvironmentQuery(
    submitted
      ? searchQuery({
          ...request,
          input: { ...request.input, query: { ...submitted, includeRevision: true } },
        })
      : null,
    messages,
  );
  const result = submitted?.operation === "references" && lookup.isPending ? null : lookup.data;
  const expired =
    result?.semantic === "used" && (status?.lspRevision ?? 0) > (result.status.lspRevision ?? 0);
  const refreshing = status?.state === "indexing";
  const changed =
    submitted &&
    (result?.status.state === "stale" ||
      (result?.status.snapshot && submitted.snapshot !== result.status.snapshot.id) ||
      (status?.state === "ready" && submitted.snapshot !== status.snapshot?.id));
  const stateLabels = {
    queued: gt`Queued`,
    indexing: gt`Indexing`,
    ready: gt`Ready`,
    paused: gt`Paused`,
    error: gt`Index unavailable`,
    stale: gt`Source changed`,
  };
  const phases = {
    storage: gt`Opening index`,
    inventory: gt`Checking tracked files`,
    sources: gt`Inspecting files`,
    graph: gt`Building graph`,
    publish: gt`Checking snapshot`,
  };
  const issues = {
    storage: gt`Check local storage and rebuild.`,
    inventory: gt`Check the Git workspace and rebuild.`,
    capacity: gt`Too many workspaces. Retry later.`,
    changed: gt`Source changed. Check again before citing.`,
    lsp: gt`Semantic lookup failed. Verify candidates in source.`,
  };
  const lspLabels = {
    available: gt`Language server ready`,
    configured: gt`Language server configured`,
    unavailable: gt`Language server unavailable`,
    unsupported: gt`Language server unsupported`,
  };
  const evidenceLabels = {
    lsp: gt`Language server`,
    "typescript-ast": gt`Syntax`,
    "tree-sitter": "Tree-sitter",
    graphify: "Graphify",
    "full-text": gt`Text match`,
  };
  const graphProviders = {
    "graphify+typescript-ast": "Graphify + TypeScript AST",
    "typescript-ast": "TypeScript AST",
    "graphify-unavailable": "TypeScript AST",
  };
  async function manage(next: ReaderCodeIndexAction["action"]) {
    setWorking(true);
    setActionError(false);
    const result = await runAtomCommand(
      appAtomRegistry,
      action,
      { ...request, input: { ...request.input, action: next } },
      { reportFailure: false },
    );
    setActionError(result._tag === "Failure");
    setWorking(false);
    setSubmitted(null);
    statusQuery.refresh();
  }
  function submit(operation: ReaderCodeQuery["operation"]) {
    const query = value.trim();
    if (
      !query ||
      (operation === "text" && Array.from(query).length < 3) ||
      status?.state !== "ready" ||
      !status.snapshot
    )
      return;
    setSubmitted({ operation, query, snapshot: status.snapshot.id });
  }
  function show(evidence: ReaderCodeEvidence, snapshot: ReaderCodeSnapshot) {
    useRightPanelStore.getState().openReaderCodeRef(workspace.threadRef, {
      path: evidence.path,
      startLine: evidence.startLine,
      endLine: evidence.endLine,
      ...(evidence.dirtyHash !== undefined
        ? { rev: { commit: snapshot.commit, dirtyHash: evidence.dirtyHash } }
        : {}),
      snippetHash: evidence.snippetHash,
      ...(evidence.snippet !== undefined ? { snippet: evidence.snippet } : {}),
      fileHash: evidence.fileHash,
      ...(evidence.provenance === "typescript-ast" ||
      evidence.provenance === "lsp" ||
      (evidence.provenance === "full-text" && evidence.column > 0)
        ? {
            focus: {
              line: evidence.startLine,
              column: evidence.column,
              ...(evidence.provenance === "full-text" ? { provenance: evidence.provenance } : {}),
            },
          }
        : {}),
    });
  }
  return (
    <section
      className="space-y-2 rounded-lg border border-border/70 px-3 py-2"
      aria-label={gt`Code index`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-sm font-medium">{gt`Code index`}</h2>
        <span className="text-xs text-muted-foreground" role="status">
          {statusQuery.error
            ? gt`Index unavailable`
            : status
              ? stateLabels[status.state]
              : gt`Checking index…`}
          {!statusQuery.error && status?.state === "ready" && status.snapshot && (
            <>
              {" "}
              · <code>{status.snapshot.commit.slice(0, 8)}</code>
            </>
          )}
        </span>
        {status && permitted && (
          <div className="ml-auto flex gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={working}
              onClick={() => void manage(status.state === "paused" ? "resume" : "pause")}
            >
              {status.state === "paused" ? gt`Resume` : gt`Pause`}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={working || status.state === "paused"}
              onClick={() => void manage("rebuild")}
            >
              {gt`Rebuild index`}
            </Button>
          </div>
        )}
      </div>
      {statusQuery.error && (
        <Button
          size="xs"
          variant="outline"
          onClick={() => statusQuery.refresh()}
        >{gt`Retry`}</Button>
      )}
      {!statusQuery.error && status && (
        <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
          {status.state === "indexing" && status.phase && (
            <p>
              {phases[status.phase]}{" "}
              {status.phase === "sources" && status.candidates !== undefined && (
                <span>
                  {status.inspected ?? 0} / {status.candidates}
                </span>
              )}
            </p>
          )}
          {status.state === "error" && status.timedOut ? (
            <p>{gt`Indexing timed out. Retry with Rebuild index.`}</p>
          ) : (
            status.issue && status.state !== "indexing" && <p>{issues[status.issue]}</p>
          )}
          {status.state === "paused" && <p>{gt`Resume indexing to search the workspace.`}</p>}
          {status.state === "ready" && status.partial && (
            <p>{gt`Partial coverage. Missing results do not rule out other implementations.`}</p>
          )}
          {status.state === "ready" && status.graph === "graphify-unavailable" && (
            <p>
              {gt`Graphify unavailable`} · {gt`Verify candidates in source.`}
            </p>
          )}
          {status.state === "ready" && status.checkedAt !== null && (
            <p>
              {gt`Last checked`}{" "}
              {new Date(status.checkedAt).toLocaleTimeString(undefined, { hour12: false })} ·{" "}
              {gt`Files indexed`} {status.files} / {status.candidates ?? "…"}
            </p>
          )}
        </div>
      )}
      {!statusQuery.error && status?.state === "ready" && status.snapshot && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{gt`Index coverage`}</summary>
          <p>{graphProviders[status.graph]}</p>
          <p>
            {gt`File limit`} {status.overFileLimit ?? "…"} · {gt`Byte limit`}{" "}
            {status.overByteLimit ?? "…"} · {gt`Skipped`} {status.skipped}
          </p>
          {status.partial && <p>{gt`Some files were skipped or exceeded the index budget.`}</p>}
          {status.languages.map((language) => (
            <div key={language.id} className="mt-2">
              {language.id} · {language.files} / {language.candidates ?? "…"} ·{" "}
              {gt`Files with symbols`} {language.markedFiles ?? "…"}
              {language.service ? (
                <LanguageHint service={language.service} />
              ) : (
                <> · {lspLabels[language.lsp]}</>
              )}
            </div>
          ))}
        </details>
      )}
      {actionError && <p role="alert" className="text-xs">{gt`Could not change the index.`}</p>}
      {search && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit(defaultOperation);
          }}
        >
          <Input
            className="min-w-36 flex-1"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setSubmitted(null);
            }}
            maxLength={256}
            aria-label={gt`Code query`}
            placeholder={
              defaultOperation === "definition"
                ? gt`Search symbol name (e.g. leadBashGate, HerdrSleep, parseArgs)…`
                : gt`Search tracked source`
            }
          />
          {defaultOperation === "definition" ? (
            <>
              <Button type="submit" size="sm" disabled={status?.state !== "ready" || !value.trim()}>
                {gt`Find symbol`}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={status?.state !== "ready" || Array.from(value.trim()).length < 3}
                onClick={() => submit("text")}
              >
                {gt`Search code`}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="submit"
                size="sm"
                disabled={status?.state !== "ready" || Array.from(value.trim()).length < 3}
              >
                {gt`Search code`}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={status?.state !== "ready" || !value.trim()}
                onClick={() => submit("definition")}
              >
                {gt`Find symbol`}
              </Button>
            </>
          )}
        </form>
      )}
      {search && lookup.error && (
        <p role="alert" className="text-xs">
          {gt`Search failed. Check the index and retry.`}
        </p>
      )}
      {search && submitted && lookup.isPending && (
        <p role="status" className="text-xs">{gt`Searching index…`}</p>
      )}
      {search && changed && <p role="status" className="text-xs">{gt`Source changed`}</p>}
      {search && submitted && !changed && expired && (
        <Button size="xs" variant="outline" onClick={lookup.refresh}>{gt`Retry`}</Button>
      )}
      {search &&
        submitted &&
        !expired &&
        !changed &&
        result &&
        result.status.snapshot &&
        (status?.state === "ready" || refreshing) &&
        status.snapshot?.id === result.status.snapshot.id &&
        result.status.state === "ready" && (
          <ul aria-busy={refreshing} className="divide-y divide-border/60">
            {result.service?.state === "incomplete" && (
              <li className="py-2">
                <LanguageHint service={result.service} />
              </li>
            )}
            {result.semanticScope && (
              <li className="py-2">
                <SemanticScope scope={result.semanticScope} />
              </li>
            )}
            {submitted?.operation === "references" &&
              result.evidence.length > 0 &&
              result.semantic !== "used" && (
                <li className="py-2 text-xs text-muted-foreground">{gt`Possible matches · unverified`}</li>
              )}
            {result.evidence.length === 0 && (
              <li className="py-2 text-xs text-muted-foreground">
                {result.coverage === "unavailable" || result.reason === "unavailable"
                  ? gt`Not available`
                  : gt`No evidence in this index. Coverage can be incomplete.`}
              </li>
            )}
            {result.evidence.map((evidence) => (
              <li
                key={JSON.stringify([
                  evidence.path,
                  evidence.startLine,
                  evidence.column,
                  evidence.callSite,
                  evidence.name,
                ])}
                className="flex flex-wrap items-center gap-2 py-1.5"
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left leading-snug hover:text-primary"
                  disabled={refreshing}
                  onClick={() => show(evidence, result.status.snapshot!)}
                >
                  <span className="block break-all font-mono text-xs">
                    {evidence.path}:{evidence.startLine}
                    {evidence.provenance !== "graphify" && ":" + evidence.column}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {evidence.preview}
                  </span>
                </button>
                <span className="text-xs text-muted-foreground">
                  {evidence.relation === "candidate"
                    ? gt`Possible matches · unverified`
                    : evidenceLabels[evidence.provenance]}
                </span>
                {submitted?.operation === "definition" &&
                  (evidence.provenance === "typescript-ast" ||
                    evidence.provenance === "tree-sitter" ||
                    evidence.provenance === "lsp") && (
                    <div className="flex items-center gap-1">
                      {open && evidence.name && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={refreshing}
                          onClick={() => {
                            const location = `${evidence.path}:${evidence.startLine}:${evidence.column}`;
                            open({
                              kind: "codemaps",
                              target: {
                                path: evidence.path,
                                line: evidence.startLine,
                                column: evidence.column,
                                name: evidence.name,
                                workspaceRoot: workspace.workspaceRoot,
                                fileHash: evidence.fileHash.replace(/^sha256:/, ""),
                              },
                              location,
                            });
                          }}
                        >
                          <RouteIcon />
                          {gt`Code map`}
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={refreshing}
                        onClick={() =>
                          setSubmitted({
                            operation: "references",
                            query: evidence.name,
                            snapshot: submitted.snapshot!,
                            at: {
                              path: evidence.path,
                              line: evidence.startLine,
                              column: evidence.column,
                            },
                          })
                        }
                      >
                        {gt`Find references`}
                      </Button>
                    </div>
                  )}
              </li>
            ))}
            {result.nextOffset !== null && submitted && (
              <li className="pt-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={refreshing}
                  onClick={() =>
                    setSubmitted({
                      ...submitted,
                      offset: result.nextOffset!,
                      ...(result.nextCursor ? { cursor: result.nextCursor } : {}),
                    })
                  }
                >{gt`Next results`}</Button>
              </li>
            )}
          </ul>
        )}
    </section>
  );
}
