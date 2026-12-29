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
import { msg, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { readComposerDraftPrompt, useComposerDraftStore } from "../../composerDraftStore";
import ChatMarkdown from "../../components/ChatMarkdown";
import { Badge } from "../../components/ui/badge";
import { Button, InlineButton } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { toastManager } from "../../components/ui/toast";
import { Textarea } from "../../components/ui/textarea";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { CodeRefChip, openCodeRefInRightPanel } from "../CodeRefChip";
import { attachReaderCodeRefToComposer } from "../readerCodeRefContext";
import { displayName, evidenceKey, pageText } from "../cards/readerText";
import { Architecture, Hotspots, isObject, Sequence } from "./Diagrams";
import { formatWikiMarkdown } from "./wikiMarkdown";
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

const pageKinds = {
  overview: msg("Overview"),
  intent: msg("Intent"),
  invariant: msg("Invariant"),
  decision: msg("Design decision"),
  module: msg("Module"),
  architecture: msg("Architecture"),
  flow: msg("Flow"),
  entity: msg("Data entity"),
  "state-machine": msg("State machine"),
  tour: msg("Guided tour"),
};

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
  preview,
}: {
  workspace: Workspace;
  node: ReaderModelNode;
  item: ReaderModelEvidence;
  compare: boolean;
  preview: boolean;
}) {
  const gt = useGT();
  const { anchor } = item;
  if (anchor.type === "external")
    return /^https?:\/\//i.test(anchor.url) ? (
      <a className="underline" target="_blank" rel="noreferrer" href={anchor.url}>
        {anchor.url}
      </a>
    ) : (
      <Badge variant="error">{gt`Missing`}</Badge>
    );
  if (anchor.type === "doc")
    return (
      <div>
        <InlineButton
          onClick={() => useRightPanelStore.getState().openFile(workspace.threadRef, anchor.path)}
        >
          <span className="text-start whitespace-normal wrap-anywhere">
            {[anchor.path, anchor.section].filter(Boolean).join(" · ")}
          </span>
        </InlineButton>
        {item.status === "lost" ? <Badge variant="error">{gt`Missing`}</Badge> : null}
      </div>
    );
  const ref = codeRef(workspace, node, item)!;
  const label = anchor.path + ":" + anchor.range.join("-");
  return (
    <div className={compare ? "@container/evidence min-w-0 space-y-2" : "min-w-0 space-y-2"}>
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
        <div className="grid gap-2 text-xs @lg/evidence:grid-cols-2">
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
              {item.current || gt`Location unavailable`}
            </pre>
          </div>
        </div>
      ) : preview && (item.current || anchor.snippet) ? (
        <pre className="max-h-32 overflow-auto rounded-md bg-muted/60 p-2 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {item.current || anchor.snippet}
        </pre>
      ) : null}
    </div>
  );
}

const fieldLabels = new Map([
  ["statement", msg("Claim")],
  ["scope", msg("Scope")],
  ["why", msg("Why it matters")],
  ["guard", msg("Safeguard")],
  ["automatic", msg("Automatic checks")],
  ["trigger", msg("Trigger")],
  ["fields", msg("Fields")],
  ["states", msg("States")],
  ["transitions", msg("Transitions")],
  ["description", msg("Description")],
  ["name", msg("Name")],
  ["type", msg("Type")],
  ["from", msg("From")],
  ["to", msg("To")],
  ["action", msg("Action")],
  ["dependencies", msg("Dependencies")],
  ["responsibilities", msg("Responsibilities")],
]);

function StructuredBody({ value, node }: { value: unknown; node: ReaderModelNode }) {
  const m = useMessages();
  if (Array.isArray(value))
    return (
      <ul className="space-y-2">
        {keyedRows(value).map(({ value: v, key }) => (
          <li className="border-l-2 border-border pl-3" key={key}>
            <StructuredBody value={v} node={node} />
          </li>
        ))}
      </ul>
    );
  if (!isObject(value)) return <span className="whitespace-pre-wrap">{String(value ?? "")}</span>;
  return (
    <dl className="grid gap-2">
      {Object.entries(value)
        .filter(
          ([key, v]) =>
            key !== "anchors" &&
            !(key === "id" && typeof v === "string" && !displayName(v, "")) &&
            !(key === "steps" && node.kind === "flow") &&
            v !== "" &&
            v !== null &&
            !(Array.isArray(v) && !v.length) &&
            !(value === node.body && (v === node.title || v === node.summary)),
        )
        .map(([key, v]) => (
          <div className="space-y-1" key={key}>
            <dt className="text-xs font-medium text-muted-foreground">
              {m(fieldLabels.get(key) ?? key)}
            </dt>
            <dd className="leading-relaxed">
              <StructuredBody value={v} node={node} />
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
    node.title,
    summary,
    evidence?.anchor.type === "code" && evidence.status === "changed"
      ? evidence.anchor.snippet
      : "",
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
  const issues = [...new Set(node.qualityIssues ?? [])];
  const [verified, setVerified] = useState(false);
  const needsCheck = draft && issues.length > 0;
  const title = displayName(node.title, m(pageKinds[node.kind]));
  const canConfirm =
    node.evidence.length > 0 &&
    !node.evidence.some((e) => e.status === "lost" || (draft && e.status === "changed"));
  async function decide(action: ReaderModelReviewInput["action"]) {
    if (pending || (action === "confirm" && needsCheck && !verified)) return;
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
    } else if (action === "confirm") {
      toastManager.add({
        type: "success",
        title: gt`Page confirmed and saved to .reader/.`,
        description: title,
      });
    }
  }
  function openEvidence(item: ReaderModelEvidence, keepTab = false) {
    const { anchor } = item;
    if (anchor.type === "doc") {
      useRightPanelStore.getState().openFile(workspace.threadRef, anchor.path);
    } else if (anchor.type === "code") {
      const ref = codeRef(workspace, node, item)!;
      openCodeRefInRightPanel(workspace.threadRef, {
        codeRef: ref,
        path: ref.path,
        startLine: ref.startLine,
        endLine: ref.endLine,
        keepTab,
      });
    }
  }
  function select(step: number) {
    const item =
      (node.call && step === 0 ? node.evidence[node.call.site] : undefined) ??
      node.evidence.find((e) => e.step === step && e.anchor.type === "code") ??
      node.evidence.find((e) => e.step === step && e.anchor.type === "doc");
    if (item) openEvidence(item);
    else {
      const target = findNode(model, node.refs[step]);
      if (target) open(nodeRef(target));
    }
  }
  const evidence = new Map<string, ReaderModelEvidence>();
  const files = new Set(node.relevantFiles);
  const sourceFiles = new Set<string>(node.relevantFiles);
  for (const item of node.evidence) {
    evidence.set(evidenceKey(item), item);
    if (item.anchor.type !== "external") {
      files.delete(item.anchor.path);
      if (item.resolvedPath && item.resolvedPath !== item.anchor.path) {
        sourceFiles.delete(item.anchor.path);
      }
      sourceFiles.add(item.resolvedPath ?? item.anchor.path);
    }
    if (item.resolvedPath) {
      files.delete(item.resolvedPath);
    }
  }
  const allSourceFiles = Array.from(sourceFiles).toSorted();
  const links = new Set<string>();
  const markdown =
    typeof node.body === "string"
      ? formatWikiMarkdown(pageText(node.body, node.title, node.summary), {
          resolvePageLink: (id) => {
            links.add(id);
            const linked = findNode(model, id);
            if (!linked) return gt`Missing page`;
            const label = displayName(linked.title, m(pageKinds[linked.kind])).replace(
              /[\\[\]]/g,
              "\\$&",
            );
            return "[" + label + "](#reader-page-" + encodeURIComponent(id) + ")";
          },
          resolveCitation: (citation, compact) => {
            const item = node.evidence[Number(citation) - 1];
            if (!item) return null;
            const { anchor } = item;
            if (anchor.type === "external")
              return /^https?:\/\//i.test(anchor.url)
                ? "[" + citation + "](<" + encodeURI(anchor.url) + ">)"
                : null;
            const label = compact
              ? "[" + citation + "]"
              : anchor.path.split("/").at(-1) +
                (anchor.type === "code"
                  ? ":" +
                    (anchor.range[0] === anchor.range[1] ? anchor.range[0] : anchor.range.join("–"))
                  : "");
            return "[" + label.replace(/[\\[\]]/g, "\\$&") + "](#reader-evidence-" + citation + ")";
          },
        })
      : "";
  const related = new Set([
    ...(node.parentId ? [node.parentId] : []),
    ...node.refs,
    ...links,
    ...model.nodes.filter((n) => n.parentId === node.id).map((n) => n.id),
  ]);
  related.delete(node.id);
  const sideBySide = (changed || review) && evidence.size > 0;
  return (
    <article
      className="@container space-y-5 text-sm wrap-anywhere select-text"
      data-reader-node-id={node.id}
      data-reader-summary={node.summary}
    >
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {m(pageKinds[node.kind])}
          <Badge variant={statusStyle[node.status]}>{m(statusText[node.status])}</Badge>
          {draft && node.generator === "ai" ? <span>{gt`AI-assisted draft`}</span> : null}
          {draft && node.generator === "analyzer" ? <span>{gt`Local outline`}</span> : null}
          {node.confirmedBy ? (
            <span>
              {[node.confirmedBy, node.confirmedAt?.slice(0, 10), node.revision?.commit.slice(0, 8)]
                .filter(Boolean)
                .join(" · ")}
            </span>
          ) : null}
        </div>
        <h2 className="text-2xl leading-snug font-semibold tracking-tight">{title}</h2>
        {!editing && node.summary.trim() && node.summary.trim() !== title.trim() ? (
          <div className="max-w-prose text-base leading-relaxed text-foreground/80">
            <ChatMarkdown
              text={node.summary}
              cwd={workspace.workspaceRoot}
              threadRef={workspace.threadRef}
              parseRawHtml={false}
            />
          </div>
        ) : null}
        {!editing && allSourceFiles.length > 0 ? (
          <details className="rounded-md border border-border/60 bg-muted/20 px-3 py-1.5 text-xs">
            <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
              {gt`Related files`} ({allSourceFiles.length})
            </summary>
            <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
              {allSourceFiles.map((file) => (
                <li key={file}>
                  <InlineButton
                    onClick={() =>
                      useRightPanelStore.getState().openFile(workspace.threadRef, file)
                    }
                  >
                    <span className="font-mono text-2xs whitespace-normal wrap-anywhere">
                      {file}
                    </span>
                  </InlineButton>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </header>
      {!review && !editing && !draft && !changed ? (
        <p className="text-xs text-muted-foreground select-none">{gt`Select text to ask AI or add a note.`}</p>
      ) : null}
      {issues.length ? (
        <aside className="space-y-1 rounded-md border-s-2 border-warning bg-warning/10 px-3 py-2 text-xs leading-relaxed">
          <h3 className="font-semibold">{gt`Needs manual review`}</h3>
          <ul className="list-disc ps-4">
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </aside>
      ) : null}
      <div
        className={
          sideBySide && (editing || markdown || typeof node.body !== "string")
            ? "grid gap-5 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
            : "space-y-4"
        }
      >
        <div className="min-w-0 space-y-4 leading-7 empty:hidden">
          {editing ? (
            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">{gt`Claim`}</p>
              <Textarea
                rows={3}
                aria-label={gt`Claim`}
                value={summary}
                maxLength={8192}
                onChange={(e) => setSummary(e.target.value)}
              />
              {typeof node.body === "string" ? (
                <>
                  <p className="text-xs font-medium text-muted-foreground">{gt`Page text`}</p>
                  <Textarea
                    rows={8}
                    aria-label={gt`Page text`}
                    value={body}
                    maxLength={256000}
                    onChange={(e) => setBody(e.target.value)}
                  />
                </>
              ) : null}
            </div>
          ) : (
            <>
              {markdown ? (
                <div
                  onClickCapture={(event) => {
                    const href =
                      event.target instanceof Element
                        ? event.target.closest("a")?.getAttribute("href")
                        : null;
                    if (href?.startsWith("#reader-evidence-")) {
                      event.preventDefault();
                      event.stopPropagation();
                      const item =
                        node.evidence[Number(href.slice("#reader-evidence-".length)) - 1];
                      if (item) openEvidence(item, event.metaKey || event.ctrlKey);
                      return;
                    }
                    if (!href?.startsWith("#reader-page-")) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const id = Array.from(links).find(
                      (v) => "#reader-page-" + encodeURIComponent(v) === href,
                    );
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
              ) : typeof node.body !== "string" ? (
                <StructuredBody value={node.body} node={node} />
              ) : null}
              {node.kind === "flow" ? (
                <Sequence node={node} model={model} open={open} select={select} />
              ) : null}
            </>
          )}
        </div>
        <section className="min-w-0 space-y-2">
          <h3 className="text-xs font-semibold text-muted-foreground">{gt`Evidence`}</h3>
          {!evidence.size ? (
            <p className="text-xs text-muted-foreground">
              {writable && (draft || changed || node.status === "confirmed")
                ? gt`No evidence yet. Select code in the right panel to add a reference.`
                : gt`No evidence attached.`}
            </p>
          ) : null}
          <div
            className={
              sideBySide || node.evidence.some((e) => e.status === "changed" || e.status === "lost")
                ? "space-y-3"
                : "flex flex-wrap items-start gap-x-4 gap-y-2"
            }
          >
            {Array.from(evidence, ([key, item]) => (
              <div key={key} className="min-w-0 max-w-full">
                <Evidence
                  workspace={workspace}
                  node={node}
                  item={item}
                  compare={item.status === "changed" || item.status === "lost"}
                  preview={review}
                />
              </div>
            ))}
          </div>
          {files.size ? (
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
              <span className="text-muted-foreground">{gt`Related files`}</span>
              {Array.from(files, (file) => (
                <InlineButton
                  key={file}
                  onClick={() => useRightPanelStore.getState().openFile(workspace.threadRef, file)}
                >
                  <span className="whitespace-normal wrap-anywhere">{file}</span>
                </InlineButton>
              ))}
            </div>
          ) : null}
        </section>
      </div>
      {draft || changed || node.status === "confirmed" ? (
        <footer
          className={
            review
              ? "sticky bottom-0 z-10 space-y-2 border-t border-border bg-background py-3"
              : "space-y-2 border-t border-border pt-3"
          }
        >
          {!writable ? (
            <p className="text-xs text-muted-foreground">{gt`Write access is required to review this page.`}</p>
          ) : (
            <>
              {draft ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {editing
                    ? gt`Saving writes the draft to .reader/ and logs the edit without confirming it.`
                    : gt`Check the text against its sources. Confirming writes this page and its review record to .reader/.`}
                </p>
              ) : null}
              {needsCheck && !editing && canConfirm ? (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={verified} disabled={pending} onCheckedChange={setVerified} />
                  {gt`I checked the flagged issues against the sources.`}
                </label>
              ) : null}
              {!canConfirm && evidence.size > 0 && (draft || changed) ? (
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
                      onClick={() => {
                        setEditing(false);
                        setSummary(node.summary);
                        setBody(typeof node.body === "string" ? node.body : "");
                      }}
                    >{gt`Cancel`}</Button>
                  </>
                ) : (
                  <>
                    {draft || changed ? (
                      <>
                        <Button
                          size="sm"
                          variant={needsCheck ? "outline" : "default"}
                          disabled={pending || !canConfirm || (needsCheck && !verified)}
                          onClick={() => void decide(draft ? "confirm" : "refresh")}
                        >
                          {draft ? gt`Confirm draft` : gt`Still true · refresh evidence`}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => {
                            setEditing(true);
                            setVerified(false);
                          }}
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
      {!review && related.size ? (
        <section className="space-y-2 border-t border-border pt-3">
          <h3 className="font-medium">{gt`Related pages`}</h3>
          {Array.from(related, (id) => {
            const linked = findNode(model, id);
            return linked ? (
              <button
                type="button"
                key={id}
                className="block w-full rounded-md p-1.5 text-left hover:bg-accent"
                onClick={() => open(nodeRef(linked))}
              >
                <span className="font-medium">
                  {displayName(linked.title, m(pageKinds[linked.kind]))}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {linked.summary}
                </span>
              </button>
            ) : (
              <p key={id} className="text-xs text-warning-foreground">
                {displayName(id, "") ? gt`Missing page · ${{ id }}` : gt`Missing page`}
              </p>
            );
          })}
        </section>
      ) : null}
    </article>
  );
}

function showReviewStart(element: HTMLDivElement | null) {
  const scroll = element?.closest("[data-reader-scroll]");
  if (scroll) scroll.scrollTop = 0;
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
    return (
      <div className="space-y-2 py-4">
        <h2 className="text-lg font-semibold">
          {content.kind === "review" ? gt`No pages need review.` : gt`Page unavailable.`}
        </h2>
        <p className="text-sm text-muted-foreground">{gt`Choose another page in the sidebar or refresh the Wiki.`}</p>
        <Button size="sm" variant="outline" onClick={refresh}>{gt`Reload model`}</Button>
      </div>
    );
  return (
    <div className="space-y-3">
      {content.kind === "review" && queue ? (
        <div
          key={selected.id}
          ref={showReviewStart}
          className="flex items-center justify-between border-b border-border pb-2 text-xs text-muted-foreground"
        >
          <div className="flex flex-wrap gap-x-2">
            <span>{gt`Review queue · ${{ current: index + 1 }} of ${{ count: queue.length }}`}</span>
            {queue.some((n) => n.status !== "draft") && (
              <span className="text-warning-foreground">{gt`Needs review · ${{ count: queue.filter((n) => n.status !== "draft").length }}`}</span>
            )}
          </div>
          {queue.length > 1 ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setCursor(index + 1)}
            >{gt`Skip for now`}</Button>
          ) : null}
        </div>
      ) : null}
      {content.kind === "review" && selected.status === "draft" && model.reviewStats && (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>{gt`Edited before confirmation · ${{ edited: model.reviewStats.edited }} of ${{ total: model.reviewStats.confirmed }}`}</p>
          {model.reviewStats.consecutive >= 3 && detail.data?.evidence.length ? (
            <p className="text-warning-foreground">{gt`Several pages were confirmed without changes. Check this page’s first citation against the source before continuing.`}</p>
          ) : null}
        </div>
      )}
      {detail.data?.id === selected.id ? (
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
          <h2 className="text-2xl font-semibold">{displayName(selected.title, gt`Wiki page`)}</h2>
          <p>{selected.summary}</p>
          <p
            role="status"
            className="mt-3 text-xs text-muted-foreground"
          >{gt`Loading page and evidence…`}</p>
        </div>
      )}
    </div>
  );
}
