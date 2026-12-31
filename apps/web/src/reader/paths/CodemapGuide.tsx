import { useAtomValue } from "@effect/atom-react";
import { ComposerContextId, type ReaderTour } from "@t3tools/contracts";
import { sanitizeComposerContextLabel } from "@t3tools/shared/composerContextReferences";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  MapIcon,
  MessageSquarePlusIcon,
} from "lucide-react";
import { Fragment, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { cn, randomUUID } from "~/lib/utils";
import { useAtomCommand } from "~/state/use-atom-command";
import { CodeRefPanel, resolveReaderCodeRef } from "../CodeRefPanel";
import type { ReaderContentProps } from "../cards/ReaderContentView";
import { readerCodeRefSurface } from "../readerSurface";
import { buildReaderCodeRefContextRecord, mergeReaderRecords } from "../readerCodeRefContext";
import { READER_NOTE_KIND } from "../readerDraftRecords";
import {
  buildCodemapBranchTree,
  collectCodemapFileTabs,
  parseAnswerSegments,
  splitPathBreadcrumb,
  subtreeContainsStep,
  type CodemapBranchTreeNode,
} from "./codemapTree";
import { saveCodemap } from "./commands";

const chapterIndices = Schema.Array(Schema.Int);

type MapData = NonNullable<ReaderTour["codemap"]>;
type Props = Pick<ReaderContentProps, "workspace" | "open"> & {
  tour: ReaderTour;
  map: MapData;
  load?: typeof resolveReaderCodeRef;
};

function route(tour: ReaderTour, map: MapData) {
  const chapterById = new Map(
    map.chapters.flatMap((chapter, index) =>
      chapter.branches.flatMap((branch) => branch.refs.map((id) => [id, index] as const)),
    ),
  );
  const counts = map.chapters.map(() => 0);
  return tour.steps.map((step, index) => {
    const chapter = chapterById.get(step.id!) ?? 0;
    const ordinal = counts[chapter] ?? 0;
    counts[chapter] = ordinal + 1;
    return {
      ...step,
      id: step.id!,
      index,
      chapter,
      anchor: step.anchors[0]!,
      label:
        String(chapter + 1) +
        (ordinal < 26
          ? String.fromCharCode(97 + ordinal)
          : "a" + String.fromCharCode(97 + ordinal - 26)),
    };
  });
}

type RoutedStep = ReturnType<typeof route>[number];

function shortLocation(anchor: RoutedStep["anchor"]) {
  const base = splitPathBreadcrumb(anchor.path).at(-1) ?? anchor.path;
  return `${base}:${anchor.startLine}`;
}

function cleanChapterTitle(title: string) {
  return title.replace(/^\s*\d+(?:\.\d+)*\s*[.:、)\]-]\s*/, "").trim() || title;
}

export function CodemapGuide({ workspace, tour, map, open, load = resolveReaderCodeRef }: Props) {
  const gt = useGT();
  const { threadRef, workspaceRoot, draftTarget } = workspace;
  const repoName = workspaceRoot.split(/[\\/]/).filter(Boolean).at(-1) || gt`Code maps`;
  const steps = route(tour, map);
  const stepById = new Map(steps.map((step) => [step.id, step]));
  const knownStepIds = new Set(stepById.keys());
  const stepLabelById = new Map(steps.map((step) => [step.id, step.label]));
  const fileTabs = collectCodemapFileTabs(steps);

  const first = map.answer[0]?.refs[0] ?? steps[0]!.id;
  const key = JSON.stringify([scopedThreadKey(threadRef), workspaceRoot, tour.id]);
  const [selected, select] = useLocalStorage("reader.codemap:" + key, first, Schema.String);
  const current = stepById.get(selected) ?? steps[0]!;
  const [openChapters, rememberChapters] = useLocalStorage(
    "reader.codemap.chapters:" + key,
    [],
    chapterIndices,
  );
  const expanded = new Set(openChapters);
  const setExpanded = (chapters: Set<number>) => rememberChapters([...chapters]);
  const [openGuides, setOpenGuides] = useState(() => new Set<number>());
  const [history, setHistory] = useState<string[]>([]);
  const [request, reveal] = useState(0);
  const [source, setSource] = useState(false);
  const [warning, setWarning] = useState("");
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(() => new Set<string>());
  const lastStepByFile = useRef(new Map<string, string>());
  const canSave = useAtomValue(saveCodemap.permissionAtom(threadRef.environmentId));
  const save = useAtomCommand(saveCodemap);
  const asideRef = useRef<HTMLDivElement>(null);
  const focusGuide = useRef(false);

  const previous = steps[current.index - 1];
  const next = steps[current.index + 1];
  const anchor = current.anchor;
  const breadcrumbParts = splitPathBreadcrumb(anchor.path);
  const surface = readerCodeRefSurface({
    ...anchor,
    endLine: anchor.endLine ?? anchor.startLine,
    revealRequestId: request,
  });

  function go(id: string, back = false) {
    const target = stepById.get(id);
    if (!target) return;
    if (back) setHistory(history.slice(0, -1));
    else if (current.id !== id) setHistory([...history, current.id]);
    lastStepByFile.current.set(target.anchor.path, target.id);
    setExpanded(new Set(expanded).add(target.chapter));
    select(id);
    reveal(request + 1);
    setSource(true);
    focusGuide.current = true;
  }

  function askAboutCurrentStep() {
    mergeReaderRecords(
      draftTarget,
      [
        {
          version: 1,
          kind: READER_NOTE_KIND,
          contextId: ComposerContextId.make(randomUUID()),
          label: sanitizeComposerContextLabel(current.title, READER_NOTE_KIND),
          payload: {
            source: map.question,
            content: { kind: "tour", tourId: tour.id },
            nodeId: null,
            quote: current.summary,
            body: "",
          },
        },
        buildReaderCodeRefContextRecord({
          path: anchor.path,
          startLine: anchor.startLine,
          endLine: anchor.endLine ?? anchor.startLine,
          rev: anchor.rev ?? { commit: null, dirtyHash: null },
          symbol: anchor.sym ?? null,
          code: anchor.snippet ?? "",
        }),
      ],
      true,
    );
  }

  const renderRefBadge = (id: string, keyPrefix: string) => {
    const step = stepById.get(id);
    if (!step) return null;
    const isActive = step.id === current.id;
    return (
      <button
        type="button"
        key={`${keyPrefix}:${id}`}
        aria-description={step.title}
        onClick={() => go(id)}
        className={cn(
          "mx-0.5 inline-flex cursor-pointer items-center rounded px-1 py-0.25 font-mono text-2xs font-semibold transition-colors",
          isActive
            ? "bg-codemap text-primary-foreground"
            : "bg-codemap-surface text-codemap-foreground hover:bg-codemap/20",
        )}
      >
        [{step.label}]{stale.has(id) ? ` · ${gt`Needs review`}` : ""}
      </button>
    );
  };

  const renderStepCard = (id: string) => {
    const step = stepById.get(id);
    if (!step) return null;
    const selectedStep = id === current.id;
    const snippetLine = step.anchor.snippet?.trim().split(/\r?\n/)[0] ?? "";
    return (
      <button
        key={id}
        type="button"
        aria-current={selectedStep ? "step" : undefined}
        ref={
          selectedStep
            ? (node) => {
                if (node && focusGuide.current) node.scrollIntoView({ block: "nearest" });
              }
            : undefined
        }
        onClick={() => go(id)}
        className={cn(
          "group my-1 block w-full cursor-pointer rounded-lg border px-2.5 py-2 text-start text-xs transition-colors",
          selectedStep
            ? "border-codemap/45 bg-codemap-surface shadow-2xs"
            : "border-border/60 bg-muted/35 hover:border-codemap/25 hover:bg-muted/70",
        )}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <span className="min-w-40 flex-1 break-words leading-snug font-medium text-foreground">
            <span
              className={cn(
                "me-1.5 inline-block font-mono text-2xs font-semibold",
                selectedStep
                  ? "text-codemap-foreground"
                  : "text-muted-foreground group-hover:text-codemap-foreground",
              )}
            >
              {step.label}
            </span>
            {step.title}
          </span>
          <code className="max-w-full truncate font-mono text-2xs text-codemap-foreground">
            {shortLocation(step.anchor)}
          </code>
        </div>
        {snippetLine && (
          <code className="mt-1 block truncate font-mono text-2xs text-muted-foreground">
            {snippetLine}
          </code>
        )}
        {selectedStep && step.summary.trim() && (
          <p className="mt-1.5 break-words border-t border-codemap/15 pt-1.5 text-2xs leading-relaxed text-foreground/85">
            {step.summary}
          </p>
        )}
      </button>
    );
  };

  const renderTreeNode = (node: CodemapBranchTreeNode, depth: number) => {
    const containsActive = subtreeContainsStep(node, current.id);
    const indentTree = depth > 0 && depth <= 4;
    const isStepNode = node.stepId !== null && stepById.has(node.stepId);
    const isOutcomeLeaf = !isStepNode && node.stepIds.length === 0 && node.children.length === 0;
    return (
      <div
        key={node.key}
        className={cn(
          "relative min-w-0",
          indentTree &&
            "ms-3 border-s border-border/75 ps-3 before:absolute before:top-3 before:left-0 before:h-px before:w-2.5 before:bg-border/75",
        )}
      >
        {isStepNode ? (
          renderStepCard(node.stepId!)
        ) : isOutcomeLeaf ? (
          <div className="my-0.5 flex items-start gap-1.5 rounded px-1.5 py-1 font-mono text-2xs leading-snug text-muted-foreground">
            <span className="mt-0.5 shrink-0 text-border" aria-hidden="true">
              ↳
            </span>
            <span className="min-w-0 flex-1 break-words">{node.label}</span>
          </div>
        ) : (
          <button
            type="button"
            disabled={!node.firstStepId}
            onClick={() => node.firstStepId && go(node.firstStepId)}
            className={cn(
              "my-0.5 block w-full cursor-pointer rounded px-1.5 py-0.5 text-start font-mono text-2xs leading-snug break-words transition-colors hover:bg-muted/70 disabled:cursor-default disabled:hover:bg-transparent",
              depth === 0 ? "font-medium text-foreground/85" : "text-muted-foreground",
              containsActive && "text-foreground",
            )}
          >
            {node.label}
          </button>
        )}
        {node.stepIds.length > 0 && (
          <div className={cn(depth < 4 ? "ms-3 border-s border-border/75 ps-3" : "ps-1")}>
            {node.stepIds.map((id) => renderStepCard(id))}
          </div>
        )}
        {node.children.length > 0 && (
          <div className="mt-0.5 space-y-0.5">
            {node.children.map((child) => renderTreeNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const guide = (
    <button
      type="button"
      data-codemap-guide=""
      ref={(node) => {
        if (node && focusGuide.current) {
          // The virtualizer mounts the slot before making the target line visible.
          const observer = new IntersectionObserver(([entry]) => {
            if (!entry?.isIntersecting || !focusGuide.current || !node.isConnected) return;
            node.focus({ preventScroll: true });
            focusGuide.current = false;
            observer.disconnect();
          });
          observer.observe(node);
          return () => observer.disconnect();
        }
      }}
      onClick={() => next && go(next.id)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          event.currentTarget.blur();
          return;
        }
        if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
        const target = event.shiftKey ? previous : next;
        if (target) {
          event.preventDefault();
          go(target.id);
        }
      }}
      className="flex w-full cursor-pointer items-start gap-2 border-s-2 border-codemap bg-codemap-surface px-3 py-2 text-start font-sans text-xs leading-relaxed whitespace-normal text-foreground focus-visible:outline-2 focus-visible:outline-codemap"
    >
      <strong className="shrink-0 font-mono text-codemap-foreground">{current.label}</strong>
      <span className="flex-1">
        {current.summary}
        {current.transition ? (
          <span className="ms-1.5 text-muted-foreground">· {current.transition}</span>
        ) : null}
      </span>
      {next && <span className="shrink-0 text-muted-foreground">{gt`Tab · Next`}</span>}
    </button>
  );

  return (
    <section
      data-codemap=""
      className="@container/map flex h-full min-h-0 flex-col text-sm select-text"
    >
      {warning && (
        <p role="alert" className="border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          {warning}
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <aside
          ref={asideRef}
          className={cn(
            "w-full overflow-auto overscroll-contain border-e border-border/70 pb-28 break-words @3xl/map:block @3xl/map:w-[42%] @3xl/map:min-w-80 @3xl/map:max-w-[34rem]",
            source && "hidden",
          )}
        >
          <div className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => open({ kind: "codemaps" })}
                className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <ArrowLeftIcon className="size-3.5" />
                <span>{repoName}</span>
              </button>
              <div className="flex flex-wrap items-center gap-1">
                {tour.temporary && (
                  <span className="rounded bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                    {gt`Temporary`}
                  </span>
                )}
                {tour.temporary && canSave && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={saving}
                    onClick={async () => {
                      setSaving(true);
                      const result = await save({
                        environmentId: threadRef.environmentId,
                        input: {
                          threadId: threadRef.threadId,
                          projectId: workspace.projectId,
                          title: tour.title,
                          tourId: tour.id,
                        },
                      });
                      setSaving(false);
                      if (result._tag === "Failure")
                        setWarning(gt`Cannot save this map. Check its references and permissions.`);
                    }}
                  >{gt`Save to .reader/tours/`}</Button>
                )}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Copy original question`}
                  onClick={() =>
                    void writeTextToClipboard(map.question).catch(() =>
                      setWarning(gt`Could not copy question.`),
                    )
                  }
                >
                  <CopyIcon />
                </Button>
                <div className="@3xl/map:hidden">
                  <Button size="xs" variant="outline" onClick={() => setSource(true)}>
                    {gt`Source code`}
                  </Button>
                </div>
              </div>
            </div>

            <h2 className="text-lg leading-snug font-semibold tracking-tight text-foreground">
              {map.question}
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-codemap/25 bg-codemap-surface px-2.5 py-0.5 text-xs font-medium text-codemap-foreground">
                <MapIcon className="size-3.5" />
                {gt`Codemap`}
              </span>
              {map.scope && <span className="text-xs text-muted-foreground">{map.scope}</span>}
              <div className="ms-auto flex items-center gap-1">
                <Button size="xs" variant="ghost" onClick={() => go(first)}>
                  {gt`Key evidence`}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => go(steps[0]!.id)}>
                  {gt`Start over`}
                </Button>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-2xs">
              <div className="border-b border-border/60 bg-muted/55 px-3.5 py-2.5">
                <strong className="block text-sm leading-snug font-semibold text-foreground">
                  {tour.title}
                </strong>
              </div>
              <div className="space-y-2 px-3.5 py-3 text-xs leading-relaxed text-foreground/90">
                {map.answer.map((answer) => {
                  const segments = parseAnswerSegments(answer.text, answer.refs, stepLabelById);
                  let offset = 0;
                  return (
                    <p key={`${answer.text}:${answer.refs.join(",")}`}>
                      {segments.map((segment) => {
                        const segKey = `${offset}:${segment.kind}:${segment.kind === "ref" ? segment.stepId : segment.value.length}`;
                        offset +=
                          segment.kind === "ref" ? segment.stepId.length : segment.value.length;
                        return segment.kind === "text" ? (
                          <Fragment key={segKey}>{segment.value}</Fragment>
                        ) : (
                          renderRefBadge(segment.stepId, `ans-${answer.text}-${segKey}`)
                        );
                      })}
                    </p>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="space-y-3 px-4 pb-4">
            {map.chapters.map((chapter, index) => {
              const opened = expanded.has(index);
              const guideOpened = openGuides.has(index);
              const tree = buildCodemapBranchTree(chapter.branches, knownStepIds);
              const chapterStepIds = chapter.branches.flatMap((branch) => branch.refs);
              const chapterKey = chapterStepIds[0] ?? `${index}:${chapter.title}`;
              return (
                <section
                  key={chapterKey}
                  className="overflow-hidden rounded-xl border border-border/70 bg-card"
                >
                  <div className="bg-muted/50 px-3.5 py-2.5">
                    <button
                      type="button"
                      className="flex w-full cursor-pointer items-center gap-2 text-start text-sm font-semibold text-foreground"
                      aria-expanded={opened}
                      onClick={() => {
                        const updated = new Set(expanded);
                        if (opened) updated.delete(index);
                        else updated.add(index);
                        setExpanded(updated);
                      }}
                    >
                      <span className="font-mono text-xs text-muted-foreground">{index + 1}</span>
                      <span className="min-w-0 flex-1">{cleanChapterTitle(chapter.title)}</span>
                      {!opened && current.chapter === index && (
                        <span className="rounded bg-codemap-surface px-1.5 py-0.5 font-mono text-2xs font-semibold text-codemap-foreground">
                          {current.label}
                        </span>
                      )}
                      {opened ? (
                        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                      )}
                    </button>
                    <p className="mt-1 ps-5 text-xs leading-relaxed text-muted-foreground">
                      {chapter.summary}{" "}
                      {chapter.details.trim() && (
                        <button
                          type="button"
                          aria-expanded={guideOpened}
                          onClick={() => {
                            const updated = new Set(openGuides);
                            if (guideOpened) updated.delete(index);
                            else updated.add(index);
                            setOpenGuides(updated);
                          }}
                          className="cursor-pointer font-medium text-foreground/80 underline underline-offset-2 hover:text-codemap-foreground"
                        >
                          {guideOpened ? gt`Hide guide` : gt`See guide`}
                        </button>
                      )}
                    </p>
                    {guideOpened && chapter.details.trim() && (
                      <div className="mt-2 ms-5 rounded-lg border border-border/60 bg-background/80 p-2.5 text-xs leading-relaxed text-foreground/90">
                        {chapter.details}{" "}
                        {chapterStepIds.map((id) => renderRefBadge(id, `guide-${index}`))}
                      </div>
                    )}
                  </div>

                  {opened && (
                    <div className="space-y-1 px-3 py-2.5">
                      {tree.rootStepIds.map((id) => renderStepCard(id))}
                      {tree.nodes.map((node) => renderTreeNode(node, 0))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </aside>

        <div className={cn("min-w-0 flex-1 flex-col @3xl/map:flex", source ? "flex" : "hidden")}>
          <div
            role="tablist"
            aria-label={gt`Files in this code map`}
            className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/70 bg-muted/20 px-2 pt-1 [scrollbar-width:none]"
          >
            <div className="me-1 @3xl/map:hidden">
              <Button size="xs" variant="ghost" onClick={() => setSource(false)}>
                <ArrowLeftIcon />
                {gt`Reading route`}
              </Button>
            </div>
            {fileTabs.map((tab) => {
              const activeTab = tab.path === anchor.path;
              return (
                <button
                  key={tab.path}
                  type="button"
                  role="tab"
                  aria-selected={activeTab}
                  aria-description={tab.path}
                  onClick={() => {
                    const preferred = lastStepByFile.current.get(tab.path);
                    const targetId =
                      preferred && tab.stepIds.includes(preferred) ? preferred : tab.stepIds[0]!;
                    go(targetId);
                  }}
                  className={cn(
                    "shrink-0 cursor-pointer border-b-2 px-3 py-2 font-mono text-xs transition-colors",
                    activeTab
                      ? "border-codemap font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div
            aria-live="polite"
            data-reader-step={current.summary}
            className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background px-3.5 py-2 text-xs"
          >
            <nav
              aria-label={gt`File path`}
              className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden"
            >
              <div className="flex min-w-0 items-center gap-1 truncate font-mono text-muted-foreground">
                {breadcrumbParts.map((part, partIndex) => (
                  <Fragment key={breadcrumbParts.slice(0, partIndex + 1).join("/")}>
                    {partIndex > 0 && (
                      <ChevronRightIcon className="size-3 shrink-0 opacity-60" aria-hidden="true" />
                    )}
                    <span
                      className={cn(
                        "truncate",
                        partIndex === breadcrumbParts.length - 1 && "font-medium text-foreground",
                      )}
                    >
                      {part}
                    </span>
                  </Fragment>
                ))}
              </div>
              <h3 className="sr-only">
                {current.label} · {current.title}
              </h3>
            </nav>

            <div className="flex shrink-0 items-center gap-1">
              {history.length > 0 && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => go(history.at(-1)!, true)}
                >{gt`Back`}</Button>
              )}
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Previous step`}
                disabled={!previous}
                onClick={() => previous && go(previous.id)}
              >
                <ArrowLeftIcon />
              </Button>
              <span className="px-1 font-mono text-2xs text-muted-foreground tabular-nums">
                {current.label} · {current.index + 1}/{steps.length}
              </span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Next step`}
                disabled={!next}
                onClick={() => next && go(next.id)}
              >
                <ArrowRightIcon />
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={stale.has(current.id)}
                onClick={askAboutCurrentStep}
              >
                <MessageSquarePlusIcon />
                {gt`Ask about this step`}
              </Button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
            <CodeRefPanel
              key={request}
              hideHeader
              accent="codemap"
              surface={surface}
              threadRef={threadRef}
              workspaceRoot={workspaceRoot}
              draftTarget={draftTarget}
              draftProjectId={typeof draftTarget === "string" ? workspace.projectId : undefined}
              guide={guide}
              loadCodeRef={load}
              onGuideStale={(isStale) =>
                setStale((old) => {
                  if (isStale === old.has(current.id)) return old;
                  const updated = new Set(old);
                  if (isStale) updated.add(current.id);
                  else updated.delete(current.id);
                  return updated;
                })
              }
            />
          </div>
        </div>
      </div>
    </section>
  );
}
