import { CodemapGuide } from "./CodemapGuide";
import { useAtomValue } from "@effect/atom-react";
import type { ReaderContentRef, ReaderPathAnchor, ReaderPathEntry } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon, DownloadIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { findNode, nodeRef, useModel } from "../model/model";
import { displayName } from "../cards/readerText";
import ChatMarkdown from "../../components/ChatMarkdown";
import { ThreadContextChip } from "../../components/ThreadContextChip";
import { Button, InlineButton } from "../../components/ui/button";
import { downloadPlanAsTextFile } from "../../proposedPlan";
import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import type { ReaderWorkspace } from "../readerContent";
import { editPath, nodeThreads, readingPath, readingTour, saveTour } from "./commands";
import { locationLabel, pathMarkdown, pathTour } from "./pathExport";

interface Navigation {
  workspace: ReaderWorkspace;
  open: (content: ReaderContentRef) => void;
}

export function ReaderNodeActions({ workspace, nodeId, open }: Navigation & { nodeId: string }) {
  const gt = useGT();
  const { environmentId, threadId } = workspace.threadRef;
  const threads = useEnvironmentQuery(nodeThreads({ environmentId, input: { threadId, nodeId } }));
  const canEdit = useAtomValue(editPath.permissionAtom(environmentId));
  const edit = useAtomCommand(editPath);
  const linked = threads.data?.includes(threadId);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function act(kind: "add" | "link" | "unlink") {
    setPending(true);
    const result = await edit({ environmentId, input: { threadId, action: { kind, nodeId } } });
    setPending(false);
    setFailed(result._tag === "Failure");
    if (kind === "add" && result._tag === "Success") open({ kind: "path" });
  }
  return (
    <section className="flex flex-wrap items-center gap-2 border-t pt-3 text-sm">
      <Button
        variant="outline"
        size="sm"
        disabled={!canEdit || pending}
        onClick={() => void act("add")}
      >{gt`Add to reading path`}</Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!canEdit || pending || !threads.data}
        onClick={() => void act(linked ? "unlink" : "link")}
      >
        {linked ? gt`Unlink this thread` : gt`Link this thread`}
      </Button>
      {threads.data?.length ? (
        <div className="flex w-full flex-wrap items-center gap-2">
          <span className="text-muted-foreground">{gt`Related threads`}</span>
          {threads.data.map((id) => (
            <ThreadContextChip
              key={id}
              projectId={workspace.projectId}
              record={{
                environmentId,
                threadId: id,
                title: id === threadId ? gt`Current thread` : gt`Related thread`,
              }}
            />
          ))}
        </div>
      ) : null}
      {threads.error || failed ? (
        <p role="alert">{threads.error ?? gt`Could not update the reading path.`}</p>
      ) : null}
    </section>
  );
}

function Locations({
  workspace,
  anchors,
  nodeId,
}: {
  workspace: ReaderWorkspace;
  anchors: readonly ReaderPathAnchor[];
  nodeId: string | undefined;
}) {
  return Array.from(
    new Map(anchors.map((anchor) => [locationLabel(anchor), anchor])).values(),
    (anchor) => (
      <InlineButton
        key={locationLabel(anchor)}
        tone="picker"
        onClick={() =>
          useRightPanelStore.getState().openReaderCodeRef(workspace.threadRef, {
            ...anchor,
            endLine: anchor.endLine ?? anchor.startLine,
            ...(nodeId ? { nodeId } : {}),
          })
        }
      >
        <span className="font-mono text-xs whitespace-normal wrap-anywhere">
          {locationLabel(anchor)}
        </span>
      </InlineButton>
    ),
  );
}

function Tour({ workspace, open, tourId }: Navigation & { tourId: string }) {
  const gt = useGT();
  const { environmentId, threadId } = workspace.threadRef;
  const { data, error } = useEnvironmentQuery(
    readingTour({ environmentId, input: { threadId, projectId: workspace.projectId, tourId } }),
  );
  const [index, setIndex] = useState(0);
  const { data: model } = useModel(workspace);
  if (!data && error)
    return (
      <div className="space-y-3 p-5 text-sm">
        <p role="alert">{error}</p>
        <p>{gt`Temporary maps expire when the server restarts. You can generate a new map from the original message.`}</p>
        <Button size="sm" variant="outline" onClick={() => open({ kind: "codemaps" })}>
          {gt`Code maps`}
        </Button>
      </div>
    );
  if (!data) return <p role="status">{gt`Loading…`}</p>;
  if (data.codemap)
    return <CodemapGuide tour={data} map={data.codemap} workspace={workspace} open={open} />;
  const step = data.steps[Math.min(index, data.steps.length - 1)]!;
  const page = model && findNode(model, step.nodeId);
  const stepTitle = displayName(step.title, page?.title ?? gt`Reading step`);
  const goal = displayName(data.goal, "");
  const last = index >= data.steps.length - 1;
  return (
    <section className="mx-auto w-full max-w-4xl space-y-4 px-5 py-6 text-sm wrap-anywhere select-text">
      <header className="space-y-2">
        <h2 className="text-xl font-semibold">{displayName(data.title, gt`Guided tour`)}</h2>
        {goal ? <p className="leading-relaxed text-muted-foreground">{goal}</p> : null}
      </header>
      <div className="flex flex-wrap items-center gap-3 border-y py-2">
        <Button
          size="sm"
          variant="outline"
          disabled={index === 0}
          onClick={() => setIndex(index - 1)}
        >
          <ArrowLeftIcon />
          {gt`Previous`}
        </Button>
        <span className="flex-1 text-center text-xs font-medium tabular-nums">
          {gt`Step ${{ current: index + 1 }} of ${{ count: data.steps.length }}`}
        </span>
        <Button
          size="sm"
          variant={last ? "outline" : "default"}
          onClick={() => setIndex(last ? 0 : index + 1)}
        >
          {last ? gt`Start over` : gt`Next`}
          {!last ? <ArrowRightIcon /> : null}
        </Button>
      </div>
      <article data-reader-step={step.summary} aria-live="polite" className="space-y-3">
        <h3 className="text-lg font-semibold">{stepTitle}</h3>
        {step.summary && step.summary !== stepTitle ? (
          <ChatMarkdown
            text={step.summary}
            cwd={workspace.workspaceRoot}
            threadRef={workspace.threadRef}
            parseRawHtml={false}
          />
        ) : null}
        <div className="flex flex-wrap items-center gap-3 empty:hidden">
          {page ? (
            <Button size="sm" variant="outline" onClick={() => open(nodeRef(page))}>
              {gt`Open page`} <ArrowRightIcon />
            </Button>
          ) : step.nodeId && model ? (
            <span className="text-xs text-muted-foreground">{gt`Page unavailable.`}</span>
          ) : null}
          <Locations workspace={workspace} anchors={step.anchors} nodeId={step.nodeId} />
        </div>
        {step.questions?.length ? (
          <div className="space-y-2 rounded-lg bg-muted/50 p-4">
            <h4 className="font-medium">{gt`Questions to consider`}</h4>
            <ul className="list-disc space-y-2 ps-5">
              {step.questions.map((question) => (
                <li key={question}>{question}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {last ? (
          <p className="text-xs text-muted-foreground">{gt`End of tour. You can revisit earlier steps or ask about this one.`}</p>
        ) : null}
      </article>
    </section>
  );
}

function Path({ workspace, open }: Navigation) {
  const gt = useGT();
  const { environmentId, threadId } = workspace.threadRef;
  const { data, error } = useEnvironmentQuery(readingPath({ environmentId, input: { threadId } }));
  const edit = useAtomCommand(editPath);
  const save = useAtomCommand(saveTour);
  const canSave = useAtomValue(saveTour.permissionAtom(environmentId));
  const canEdit = useAtomValue(editPath.permissionAtom(environmentId));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const labels = { add: gt`Added to path`, ask: gt`Follow-up question`, note: gt`Notes` };
  const title = gt`Reading path`;
  const { data: model } = useModel(workspace);
  if (!data) return <p role={error ? "alert" : "status"}>{error ?? gt`Loading…`}</p>;
  const titles = new Map<string, string>();
  const fallback = gt`Wiki page`;
  for (const page of model?.nodes ?? []) {
    for (const id of [page.id, ...page.aliases]) titles.set(id, displayName(page.title, fallback));
  }
  const groups = new Map<string | undefined, ReaderPathEntry[]>();
  for (const entry of data) {
    const items = groups.get(entry.nodeId);
    if (items) items.push(entry);
    else groups.set(entry.nodeId, [entry]);
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="me-auto text-lg font-semibold">{title}</h2>
        {data.length ? (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                downloadPlanAsTextFile("reading-path.md", pathMarkdown(data, title, labels, titles))
              }
            >
              <DownloadIcon />
              {gt`Export Markdown`}
            </Button>
            <Button
              size="sm"
              disabled={!data.length || !canSave || saving}
              onClick={async () => {
                setSaving(true);
                const result = await save({
                  environmentId,
                  input: { threadId, tour: pathTour(data, title, labels, titles) },
                });
                setSaving(false);
                setFailed(result._tag === "Failure");
                if (result._tag === "Success") open({ kind: "tour", tourId: result.value.tourId });
              }}
            >{gt`Save as tour`}</Button>
          </>
        ) : null}
      </div>
      {failed || error ? (
        <p role="alert">{error ?? gt`Could not update the reading path.`}</p>
      ) : null}
      {!data.length ? (
        <div className="space-y-3">
          <p className="text-muted-foreground">{gt`Add a page, ask a follow-up question or write a note to start your path.`}</p>
          {model?.nodes[0] ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                open(nodeRef(model.nodes.find((n) => n.kind === "overview") ?? model.nodes[0]!))
              }
            >
              {gt`Start reading`} <ArrowRightIcon />
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="text-xs leading-relaxed text-muted-foreground">{gt`Open a page to continue reading. Saving a tour writes its steps to .reader/tours/.`}</p>
      )}
      {Array.from(groups, ([nodeId, items]) => (
        <details key={nodeId ?? ""} open className="border-t border-border pt-3">
          <summary className="cursor-pointer font-semibold">
            {(nodeId && titles.get(nodeId)) || items[0]?.anchors?.[0]?.path || gt`Other activity`}{" "}
            <span className="text-muted-foreground">({items.length})</span>
          </summary>
          <ol className="ms-1.5 space-y-4 border-s ps-4 pt-3">
            {nodeId && titles.has(nodeId) ? (
              <li>
                <InlineButton
                  tone="picker"
                  onClick={() => open({ kind: "wiki-page", nodeId })}
                >{gt`Open page`}</InlineButton>
              </li>
            ) : null}
            {items.map((entry) => (
              <li key={entry.id} className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  {entry.kind === "note" ? (
                    <InlineButton
                      onClick={() =>
                        open(
                          entry.noteId
                            ? { kind: "notes", noteId: entry.noteId }
                            : { kind: "notes" },
                        )
                      }
                    >
                      {labels.note}
                    </InlineButton>
                  ) : (
                    <span>{labels[entry.kind]}</span>
                  )}
                  <time
                    className="text-xs text-muted-foreground"
                    dateTime={entry.at}
                    aria-description={new Date(entry.at).toLocaleString()}
                  >
                    {new Date(entry.at).toLocaleString(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </time>
                  {entry.threadId && entry.threadId !== threadId ? (
                    <ThreadContextChip
                      projectId={workspace.projectId}
                      record={{
                        environmentId,
                        threadId: entry.threadId,
                        title: gt`Related thread`,
                      }}
                    />
                  ) : null}
                  {canEdit ? (
                    <Button
                      variant="ghost-muted"
                      size="icon-xs"
                      aria-label={gt`Remove from path`}
                      onClick={async () => {
                        const result = await edit({
                          environmentId,
                          input: { threadId, action: { kind: "remove", id: entry.id } },
                        });
                        setFailed(result._tag === "Failure");
                      }}
                    >
                      <XIcon />
                    </Button>
                  ) : null}
                </div>
                {entry.note ? <p className="whitespace-pre-wrap">{entry.note}</p> : null}
                <div className="flex flex-wrap gap-3 empty:hidden">
                  <Locations workspace={workspace} anchors={entry.anchors ?? []} nodeId={nodeId} />
                </div>
              </li>
            ))}
          </ol>
        </details>
      ))}
    </>
  );
}

export function ReaderPathView({
  workspace,
  content,
  open,
}: Navigation & { content: Extract<ReaderContentRef, { kind: "path" | "tour" }> }) {
  if (content.kind === "tour")
    return <Tour key={content.tourId} workspace={workspace} open={open} tourId={content.tourId} />;
  return (
    <section className="mx-auto w-full max-w-4xl space-y-4 px-5 py-6 text-sm wrap-anywhere select-text">
      <Path workspace={workspace} open={open} />
    </section>
  );
}
