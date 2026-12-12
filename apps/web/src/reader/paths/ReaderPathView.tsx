import { useAtomValue } from "@effect/atom-react";
import type { ReaderContentRef, ReaderPathAnchor, ReaderPathEntry } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon, DownloadIcon, XIcon } from "lucide-react";
import { useState } from "react";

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
              record={{ environmentId, threadId: id, title: id }}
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
  return anchors.map((anchor) => (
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
  ));
}

function Tour({ workspace, open, tourId }: Navigation & { tourId: string }) {
  const gt = useGT();
  const { environmentId, threadId } = workspace.threadRef;
  const { data, error } = useEnvironmentQuery(
    readingTour({ environmentId, input: { threadId, tourId } }),
  );
  const [index, setIndex] = useState(0);
  if (!data) return <p>{error ?? gt`Loading…`}</p>;
  const step = data.steps[Math.min(index, data.steps.length - 1)]!;
  return (
    <>
      <h2 className="text-lg font-semibold">{data.title}</h2>
      <p className="text-muted-foreground">{data.goal}</p>
      <div className="flex items-center gap-3 border-y py-2">
        <Button
          size="sm"
          variant="outline"
          disabled={index === 0}
          onClick={() => setIndex(index - 1)}
        >
          <ArrowLeftIcon />
          {gt`Previous`}
        </Button>
        <span className="tabular-nums">
          {Math.min(index + 1, data.steps.length)} / {data.steps.length}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={index >= data.steps.length - 1}
          onClick={() => setIndex(index + 1)}
        >
          {gt`Next`}
          <ArrowRightIcon />
        </Button>
      </div>
      <article aria-live="polite" className="space-y-3">
        <h3 className="font-semibold">{step.title}</h3>
        <p className="whitespace-pre-wrap">{step.summary}</p>
        <div className="flex flex-wrap items-center gap-3">
          {step.nodeId ? (
            <InlineButton onClick={() => open({ kind: "wiki-page", nodeId: step.nodeId! })}>
              {step.nodeId}
            </InlineButton>
          ) : null}
          <Locations workspace={workspace} anchors={step.anchors} nodeId={step.nodeId} />
        </div>
        <ul className="list-disc space-y-2 ps-5">
          {step.questions?.map((question) => (
            <li key={question}>{question}</li>
          ))}
        </ul>
      </article>
    </>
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
  if (!data) return <p>{error ?? gt`Loading…`}</p>;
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
        <Button
          variant="outline"
          size="sm"
          disabled={!data.length}
          onClick={() =>
            downloadPlanAsTextFile("reading-path.md", pathMarkdown(data, title, labels))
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
              input: { threadId, tour: pathTour(data, title, labels) },
            });
            setSaving(false);
            setFailed(result._tag === "Failure");
            if (result._tag === "Success") open({ kind: "tour", tourId: result.value.tourId });
          }}
        >{gt`Save as tour`}</Button>
      </div>
      {failed || error ? (
        <p role="alert">{error ?? gt`Could not update the reading path.`}</p>
      ) : null}
      {!data.length ? (
        <p className="text-muted-foreground">{gt`Add a page, ask a follow-up question or write a note to start your path.`}</p>
      ) : null}
      {Array.from(groups, ([nodeId, items]) => (
        <details key={nodeId ?? ""} open>
          <summary className="cursor-pointer font-medium">
            {nodeId ?? gt`Other activity`}{" "}
            <span className="text-muted-foreground">({items.length})</span>
          </summary>
          <ol className="ms-1.5 space-y-4 border-s ps-4 pt-3">
            {nodeId ? (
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
                  <time className="text-xs text-muted-foreground" dateTime={entry.at}>
                    {new Date(entry.at).toLocaleString()}
                  </time>
                  {entry.threadId ? (
                    <ThreadContextChip
                      projectId={workspace.projectId}
                      record={{ environmentId, threadId: entry.threadId, title: entry.threadId }}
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
                <div className="flex flex-wrap gap-3">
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
  return (
    <section className="mx-auto w-full max-w-3xl space-y-4 p-4 text-sm wrap-anywhere">
      {content.kind === "tour" ? (
        <Tour key={content.tourId} workspace={workspace} open={open} tourId={content.tourId} />
      ) : (
        <Path workspace={workspace} open={open} />
      )}
    </section>
  );
}
