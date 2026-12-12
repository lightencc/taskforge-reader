import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  MessageId,
  type ReaderCodeRef,
  type ReaderModel,
  type ReaderModelEvidence,
  type ReaderModelNode,
  type ReaderModelReviewInput,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { readComposerDraftPrompt, useComposerDraftStore } from "../../composerDraftStore";
import ChatMarkdown from "../../components/ChatMarkdown";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Textarea } from "../../components/ui/textarea";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { CodeRefChip, openCodeRefInRightPanel } from "../CodeRefChip";
import { attachReaderCodeRefToComposer } from "../readerCodeRefContext";
import { Architecture, Hotspots, isObject, Sequence } from "./Diagrams";
import {
  findNode,
  type ModelProps,
  type ModelRef,
  nodeQuery,
  nodeRef,
  reviewCommand,
  statusStyle,
  statusText,
  target,
  useModel,
  reviewQueue,
  keyedRows,
  type Workspace,
} from "./model";

function codeRef(
  workspace: Workspace,
  node: ReaderModelNode,
  evidence: ReaderModelEvidence,
): ReaderCodeRef | null {
  const { anchor } = evidence;
  if (anchor.type !== "code") return null;
  return {
    threadId: workspace.threadRef.threadId,
    messageId: MessageId.make("reader:" + node.id),
    linkIndex: node.evidence.indexOf(evidence),
    nodeId: node.id,
    updatedAt: node.confirmedAt ?? "",
    path: anchor.path,
    startLine: anchor.range[0],
    endLine: anchor.range[1],
    rev: anchor.rev,
    status: evidence.status,
    snippet: anchor.snippet,
    snippetHash: anchor.snippetHash,
    ...(anchor.sym ? { sym: anchor.sym } : {}),
    ...(evidence.resolvedPath ? { resolvedPath: evidence.resolvedPath } : {}),
    ...(evidence.resolvedRange ? { resolvedRange: evidence.resolvedRange } : {}),
    ...(evidence.unreachable ? { commitUnreachable: true } : {}),
  };
}

function Evidence({
  workspace,
  node,
  item,
  compare,
}: {
  workspace: Workspace;
  node: ReaderModelNode;
  item: ReaderModelEvidence;
  compare: boolean;
}) {
  const gt = useGT();
  const { anchor } = item;
  if (anchor.type === "external")
    return /^https?:\/\//i.test(anchor.url) ? (
      <a className="underline" target="_blank" rel="noreferrer" href={anchor.url}>
        {anchor.url}
      </a>
    ) : null;
  if (anchor.type === "doc")
    return (
      <div>
        <Button
          variant="link"
          size="sm"
          onClick={() => useRightPanelStore.getState().openFile(workspace.threadRef, anchor.path)}
        >
          {anchor.path} · {anchor.section}
        </Button>
        {item.status === "lost" ? <Badge variant="error">{gt`Missing`}</Badge> : null}
      </div>
    );
  const ref = codeRef(workspace, node, item)!;
  const label = anchor.path + ":" + anchor.range.join("-");
  return (
    <div className="min-w-0 space-y-2">
      <CodeRefChip
        threadRef={workspace.threadRef}
        codeRef={ref}
        path={ref.path}
        panelPath={ref.path}
        href={"#" + encodeURIComponent(label)}
        startLine={ref.startLine}
        endLine={ref.endLine}
        copyMarkdown={label}
        spoken={false}
      />
      {item.unreachable ? (
        <p className="text-xs text-warning-foreground">{gt`Original revision unavailable. Showing the saved snippet.`}</p>
      ) : null}
      {compare ? (
        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="min-w-0 space-y-1">
            <span className="text-muted-foreground">
              {gt`Previous`} · {anchor.rev.commit.slice(0, 8)}
            </span>
            <pre className="max-h-64 overflow-auto rounded-md bg-destructive/5 p-2 whitespace-pre-wrap wrap-anywhere">
              {anchor.snippet}
            </pre>
          </div>
          <div className="min-w-0 space-y-1">
            <span className="text-muted-foreground">{gt`Current workspace`}</span>
            <pre className="max-h-64 overflow-auto rounded-md bg-success/5 p-2 whitespace-pre-wrap wrap-anywhere">
              {item.current ?? gt`Location unavailable`}
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function StructuredBody({ value }: { value: unknown }) {
  if (Array.isArray(value))
    return (
      <ul className="space-y-2">
        {keyedRows(value).map(({ value: v, key }) => (
          <li className="border-l-2 border-border pl-3" key={key}>
            <StructuredBody value={v} />
          </li>
        ))}
      </ul>
    );
  if (!isObject(value)) return <span className="whitespace-pre-wrap">{String(value ?? "")}</span>;
  return (
    <dl className="grid gap-2">
      {Object.entries(value)
        .filter(([key, v]) => key !== "anchors" && key !== "steps" && v !== "" && v !== null)
        .map(([key, v]) => (
          <div className="grid grid-cols-[minmax(5rem,1fr)_3fr] gap-3" key={key}>
            <dt className="font-mono text-xs text-muted-foreground">{key}</dt>
            <dd>
              <StructuredBody value={v} />
            </dd>
          </div>
        ))}
    </dl>
  );
}

function ask(workspace: Workspace, node: ReaderModelNode, summary: string, question: string) {
  const { draftTarget } = workspace;
  const existing = readComposerDraftPrompt(draftTarget);
  const evidence =
    node.evidence.find((e) => e.status === "changed") ??
    node.evidence.find((e) => e.anchor.type === "code");
  const prompt = [
    existing,
    question,
    JSON.stringify({
      nodeId: node.id,
      title: node.title,
      summary,
      previous: evidence?.anchor.type === "code" ? evidence.anchor.snippet : undefined,
    }),
  ]
    .filter(Boolean)
    .join("\n");
  useComposerDraftStore.getState().setPrompt(draftTarget, prompt);
  if (evidence?.anchor.type === "code") {
    const { anchor } = evidence;
    const [startLine, endLine] = evidence.resolvedRange ?? anchor.range;
    attachReaderCodeRefToComposer(draftTarget, {
      path: evidence.resolvedPath ?? anchor.path,
      startLine,
      endLine,
      rev: anchor.rev,
      nodeId: node.id,
      code: evidence.current ?? anchor.snippet,
    });
  }
  requestWorkspaceFocus({ area: "composer", selector: '[contenteditable="true"]' });
}

function Page({
  workspace,
  open,
  model,
  node,
  review,
  reload,
}: ModelProps & {
  model: ReaderModel;
  node: ReaderModelNode;
  review: boolean;
  reload: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, input } = target(workspace);
  const writable = useAtomValue(reviewCommand.permissionAtom(environmentId));
  const submit = useAtomCommand(reviewCommand, { reportFailure: false });
  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState(node.summary);
  const [body, setBody] = useState(typeof node.body === "string" ? node.body : "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draft = node.status === "draft";
  const changed = node.status === "needs-review" || node.status === "stale";
  const compare = changed;
  const canConfirm =
    node.evidence.length > 0 &&
    !node.evidence.some((e) => e.status === "lost" || (draft && e.status === "changed"));
  async function decide(action: ReaderModelReviewInput["action"]) {
    if (pending) return;
    setPending(true);
    setError(null);
    const result = await submit({
      environmentId,
      input: {
        ...input,
        nodeId: node.id,
        version: node.version,
        action,
        ...(action === "edit"
          ? { summary, ...(typeof node.body === "string" ? { body } : {}) }
          : {}),
      },
    });
    if (result._tag === "Failure") {
      const cause = squashAtomCommandFailure(result);
      setError(cause instanceof Error ? cause.message : gt`Could not save this decision.`);
      setPending(false);
    }
  }
  function select(step: number) {
    const item = node.evidence.find((e) => e.step === step && e.anchor.type === "code");
    if (item) {
      const ref = codeRef(workspace, node, item)!;
      openCodeRefInRightPanel(workspace.threadRef, {
        codeRef: ref,
        path: ref.path,
        startLine: ref.startLine,
        endLine: ref.endLine,
      });
    } else {
      const target = findNode(model, node.refs[step]);
      if (target) open(nodeRef(target));
    }
  }
  const changedEvidence = node.evidence.filter((item) => item.status === "changed");
  const evidence = review && changedEvidence.length ? changedEvidence : node.evidence;
  const links =
    typeof node.body === "string"
      ? Array.from(node.body.matchAll(/\[\[([^\]\n]+)\]\]/g), (match) => match[1]!)
      : [];
  const related = [
    ...new Set([
      ...(node.parentId ? [node.parentId] : []),
      ...node.refs,
      ...links,
      ...model.nodes.filter((n) => n.parentId === node.id).map((n) => n.id),
    ]),
  ];
  const markdown =
    typeof node.body === "string"
      ? node.body.replace(/\[\[([^\]\n]+)\]\]/g, (_, id: string) =>
          findNode(model, id)
            ? "[" + id + "](#reader-page-" + encodeURIComponent(id) + ")"
            : "[[" + id + "]]",
        )
      : "";
  return (
    <article
      className="@container space-y-4 text-sm wrap-anywhere select-text"
      data-reader-node-id={node.id}
    >
      <header className="space-y-1">
        <div className="flex items-center gap-2">
          <Badge variant={statusStyle[node.status]}>{m(statusText[node.status])}</Badge>
          <code className="text-xs text-muted-foreground">{node.id}</code>
        </div>
        <h2 className="text-xl font-semibold">{node.title}</h2>
        {node.confirmedBy ? (
          <p className="text-xs text-muted-foreground">
            {node.confirmedBy} · {node.confirmedAt?.slice(0, 10)} ·{" "}
            {node.revision?.commit.slice(0, 8)}
          </p>
        ) : null}
      </header>
      <div className={compare ? "grid gap-4 @2xl:grid-cols-[1fr_2fr]" : "space-y-4"}>
        <div className="min-w-0 space-y-3">
          {editing ? (
            <div className="space-y-2">
              <Textarea
                rows={3}
                aria-label={gt`Claim`}
                value={summary}
                maxLength={8192}
                onChange={(e) => setSummary(e.target.value)}
              />
              {typeof node.body === "string" ? (
                <Textarea
                  rows={8}
                  aria-label={gt`Page text`}
                  value={body}
                  maxLength={256000}
                  onChange={(e) => setBody(e.target.value)}
                />
              ) : null}
            </div>
          ) : (
            <>
              {node.summary ? <p className="leading-relaxed">{node.summary}</p> : null}
              {markdown && !review ? (
                <div
                  onClickCapture={(event) => {
                    const href =
                      event.target instanceof Element
                        ? event.target.closest("a")?.getAttribute("href")
                        : null;
                    if (!href?.startsWith("#reader-page-")) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const id = links.find((v) => "#reader-page-" + encodeURIComponent(v) === href);
                    const linked = findNode(model, id);
                    if (linked) open(nodeRef(linked));
                  }}
                >
                  <ChatMarkdown
                    text={markdown}
                    cwd={workspace.workspaceRoot}
                    threadRef={workspace.threadRef}
                    parseRawHtml={false}
                  />
                </div>
              ) : !review ? (
                <StructuredBody value={node.body} />
              ) : null}
              {node.kind === "flow" && !review ? (
                <Sequence node={node} model={model} open={open} select={select} />
              ) : null}
            </>
          )}
        </div>
        {node.evidence.length ? (
          <section className="min-w-0 space-y-3">
            <h3 className="font-medium">{gt`Evidence`}</h3>
            {keyedRows(evidence).map(({ value: item, key }) => (
              <Evidence key={key} workspace={workspace} node={node} item={item} compare={compare} />
            ))}
          </section>
        ) : null}
      </div>
      {draft || changed || node.status === "confirmed" ? (
        <footer className="space-y-2 border-t border-border pt-3">
          {!writable ? (
            <p className="text-xs text-muted-foreground">{gt`Write access is required to review this page.`}</p>
          ) : (
            <>
              {!canConfirm && (draft || changed) ? (
                <p className="text-xs text-warning-foreground">{gt`Resolve missing or outdated evidence before confirming.`}</p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                {editing ? (
                  <>
                    <Button
                      size="sm"
                      disabled={pending || !summary.trim() || (!draft && !canConfirm)}
                      onClick={() => void decide("edit")}
                    >
                      {draft ? gt`Save draft` : gt`Save and confirm`}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        ask(
                          workspace,
                          node,
                          summary,
                          gt`How should I revise this claim based on the current evidence?`,
                        )
                      }
                    >{gt`Ask about this change`}</Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => setEditing(false)}
                    >{gt`Cancel`}</Button>
                  </>
                ) : (
                  <>
                    {draft || changed ? (
                      <>
                        <Button
                          size="sm"
                          disabled={pending || !canConfirm}
                          onClick={() => void decide(draft ? "confirm" : "refresh")}
                        >
                          {draft ? gt`Confirm draft` : gt`Still true · refresh evidence`}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => setEditing(true)}
                        >{gt`Edit claim`}</Button>
                      </>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost-destructive"
                      disabled={pending}
                      onClick={() => void decide(draft ? "reject" : "dispute")}
                    >
                      {draft ? gt`Reject draft` : gt`Mark as disputed`}
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
          {error ? (
            <div role="alert" className="text-xs text-destructive-foreground">
              {error} <Button variant="link" size="sm" onClick={reload}>{gt`Reload model`}</Button>
            </div>
          ) : null}
        </footer>
      ) : null}
      {!review && node.relevantFiles.length ? (
        <div className="flex flex-wrap gap-2">
          {node.relevantFiles.map((file) => (
            <Button
              key={file}
              variant="link"
              size="micro"
              onClick={() => useRightPanelStore.getState().openFile(workspace.threadRef, file)}
            >
              {file}
            </Button>
          ))}
        </div>
      ) : null}
      {!review && related.length ? (
        <section className="space-y-2 border-t border-border pt-3">
          <h3 className="font-medium">{gt`Related pages`}</h3>
          {related.map((id) => {
            const linked = findNode(model, id);
            return linked ? (
              <button
                type="button"
                key={id}
                className="block w-full rounded-md p-1.5 text-left hover:bg-accent"
                onClick={() => open(nodeRef(linked))}
              >
                <span className="font-medium">{linked.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {linked.summary}
                </span>
              </button>
            ) : (
              <p
                key={id}
                className="text-xs text-warning-foreground"
              >{gt`Missing page · ${{ id }}`}</p>
            );
          })}
        </section>
      ) : null}
    </article>
  );
}

export function ReaderModelView({ workspace, open, content }: ModelProps & { content: ModelRef }) {
  const gt = useGT();
  const { data: model, refresh, error } = useModel(workspace);
  const queue = content.kind === "review" ? model && reviewQueue(model) : [];
  const [cursor, setCursor] = useState(0);
  const index = queue?.length ? cursor % queue.length : 0;
  const selected = model
    ? content.kind === "review"
      ? queue?.[index]
      : findNode(model, content.nodeId)
    : undefined;
  const { environmentId, input } = target(workspace);
  const detail = useEnvironmentQuery(
    selected && model
      ? nodeQuery({
          environmentId,
          input: { ...input, nodeId: selected.id, snapshot: model.snapshot },
        })
      : null,
    useMessages(),
  );
  const failure = error ?? detail.error;
  if (failure)
    return (
      <div role="alert">
        {failure} <Button variant="link" onClick={refresh}>{gt`Reload model`}</Button>
      </div>
    );
  if (!model) return <p>{gt`Loading model…`}</p>;
  if (content.kind === "diagram" && content.diagram === "architecture")
    return <Architecture model={model} open={open} />;
  if (content.kind === "diagram" && content.diagram === "hotspots")
    return <Hotspots model={model} workspace={workspace} />;
  if (!selected)
    return <p>{content.kind === "review" ? gt`No pages need review.` : gt`Page unavailable.`}</p>;
  return (
    <div className="space-y-3">
      {content.kind === "review" && queue ? (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          {gt`Needs review · ${{ count: queue.length }}`}
          {queue.length > 1 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCursor(index + 1)}
            >{gt`Skip for now`}</Button>
          ) : null}
        </div>
      ) : null}
      {detail.data ? (
        <Page
          key={model.snapshot + detail.data.version}
          workspace={workspace}
          open={open}
          model={model}
          node={detail.data}
          review={content.kind === "review"}
          reload={refresh}
        />
      ) : (
        <div>
          <strong>{selected.title}</strong>
          <p>{selected.summary}</p>
        </div>
      )}
    </div>
  );
}
