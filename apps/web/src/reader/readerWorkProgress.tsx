import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/shell";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronUpIcon, MapIcon, MessageSquareTextIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import type { MessageResolver } from "~/i18n/messages";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import type { ChatMessage } from "~/types";
import { READER_CODEMAP_KIND } from "./readerDraftRecords";

export interface ReaderWorkProgress {
  readonly working: boolean;
  readonly startedAt: string | null;
  readonly isCodemap: boolean;
  readonly question: string | null;
  readonly stepLabel: string | null;
}

function formatElapsed(totalSeconds: number, resolve: MessageResolver): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) {
    return resolve(msg({ context: "elapsed time, seconds" })`${{ seconds }}s`);
  }
  const hours = Math.floor(minutes / 60);
  if (hours === 0) {
    return resolve(
      msg({
        context: "elapsed time, minutes and seconds",
      })`${{ minutes }}m ${{ seconds: String(seconds % 60).padStart(2, "0") }}s`,
    );
  }
  return resolve(
    msg({
      context: "elapsed time, hours and minutes",
    })`${{ hours }}h ${{ minutes: String(minutes % 60).padStart(2, "0") }}m`,
  );
}

function isCodemapTextOrRecords(
  text: string,
  records?: readonly { readonly kind: string }[],
): boolean {
  if (records?.some((record) => record.kind === READER_CODEMAP_KIND)) return true;
  return text.includes(`t3-context://v1/${READER_CODEMAP_KIND}/`);
}

function cleanUserQuestion(text: string): string | null {
  const cleaned = replaceComposerContextReferences(text, (ref) =>
    ref.kind === READER_CODEMAP_KIND ? "" : ref.label,
  )
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function describeToolName(toolName: string, resolve: MessageResolver): string {
  const lower = toolName.toLowerCase();
  if (lower.includes("start_tour")) return resolve(msg("Building interactive code map…"));
  if (lower.includes("search") || lower.includes("grep") || lower.includes("find")) {
    return resolve(msg("Searching codebase…"));
  }
  if (lower.includes("read") || lower.includes("open") || lower.includes("check_anchors")) {
    return resolve(msg("Reading source files…"));
  }
  if (lower.includes("trace") || lower.includes("call_graph") || lower.includes("impact")) {
    return resolve(msg("Tracing call paths…"));
  }
  return resolve(msg("Analyzing code…"));
}

export function deriveReaderWorkProgress(input: {
  readonly isWorking: boolean;
  readonly startedAt: string | null;
  readonly activeRunId: string | null;
  readonly visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
  readonly optimisticMessages: ReadonlyArray<ChatMessage>;
  readonly resolve: MessageResolver;
}): ReaderWorkProgress {
  if (!input.isWorking) {
    return {
      working: false,
      startedAt: null,
      isCodemap: false,
      question: null,
      stepLabel: null,
    };
  }

  const latestOptimistic = input.optimisticMessages.at(-1);
  let latestServerUser: Extract<
    ThreadStructureVisibleTurnItem["item"],
    { type: "user_message" }
  > | null = null;
  for (let i = input.visibleTurnItems.length - 1; i >= 0; i -= 1) {
    const item = input.visibleTurnItems[i]!.item;
    if (item.type === "user_message") {
      latestServerUser = item;
      break;
    }
  }

  const useOptimistic =
    latestOptimistic !== undefined &&
    (latestServerUser === null ||
      (input.activeRunId !== null && latestServerUser.runId !== input.activeRunId));

  const isCodemap = useOptimistic
    ? isCodemapTextOrRecords(latestOptimistic.text, latestOptimistic.context?.records)
    : latestServerUser !== null
      ? isCodemapTextOrRecords(latestServerUser.text, latestServerUser.context?.records)
      : false;

  const question = useOptimistic
    ? cleanUserQuestion(latestOptimistic.text)
    : latestServerUser !== null
      ? cleanUserQuestion(latestServerUser.text)
      : null;

  let stepLabel: string | null = null;
  for (let i = input.visibleTurnItems.length - 1; i >= 0; i -= 1) {
    const item = input.visibleTurnItems[i]!.item;
    if (input.activeRunId && item.runId !== input.activeRunId) continue;
    if (item.type === "user_message") break;
    if (item.type === "dynamic_tool") {
      stepLabel = describeToolName(item.toolName ?? "", input.resolve);
      break;
    }
    if (item.type === "command_execution") {
      stepLabel = input.resolve(msg("Inspecting repository…"));
      break;
    }
    if (item.type === "reasoning") {
      stepLabel = input.resolve(msg("Thinking…"));
      break;
    }
    if (item.type === "assistant_message") {
      stepLabel = isCodemap
        ? input.resolve(msg("Finalizing code map…"))
        : input.resolve(msg("Writing response…"));
      break;
    }
  }

  if (stepLabel === null) {
    stepLabel = isCodemap ? input.resolve(msg("Tracing code…")) : input.resolve(msg("Thinking…"));
  }

  return {
    working: true,
    startedAt: input.startedAt,
    isCodemap,
    question,
    stepLabel,
  };
}

function ReaderElapsedTimer({ startedAt }: { startedAt: string | null }) {
  const m = useMessages();
  const startMs = startedAt ? Date.parse(startedAt) : Number.NaN;
  if (!Number.isFinite(startMs)) return null;
  return (
    <span
      ref={tickTextContent((nowMs) => formatElapsed((nowMs - startMs) / 1000, m), true)}
      className="font-mono text-2xs text-muted-foreground tabular-nums"
    />
  );
}

export function ReaderWorkProgressStrip({
  progress,
  onExpand,
  className,
}: {
  progress: ReaderWorkProgress;
  onExpand: () => void;
  className?: string;
}) {
  const gt = useGT();
  if (!progress.working) return null;
  return (
    <button
      type="button"
      data-reader-work-progress=""
      onClick={onExpand}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-start text-xs transition-colors",
        progress.isCodemap
          ? "border-codemap/30 bg-codemap-surface hover:bg-codemap/18"
          : "border-border/70 bg-muted/60 hover:bg-muted",
        className,
      )}
    >
      <span
        className={cn(
          "size-2 shrink-0 rounded-full",
          progress.isCodemap ? "bg-codemap" : "bg-info",
        )}
        aria-hidden="true"
      />
      {progress.isCodemap ? (
        <MapIcon className="size-3.5 shrink-0 text-codemap-foreground" />
      ) : (
        <MessageSquareTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0 flex-1 truncate">
        <strong className="font-medium text-foreground">
          {progress.isCodemap ? gt`Generating code map` : gt`Agent working`}
        </strong>
        {progress.stepLabel && (
          <span className="ms-1.5 text-muted-foreground">· {progress.stepLabel}</span>
        )}
      </span>
      <ReaderElapsedTimer startedAt={progress.startedAt} />
      <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground/80">
        {gt`View progress`}
        <ChevronUpIcon className="size-3.5" />
      </span>
    </button>
  );
}

export function ReaderWorkProgressCard({
  progress,
  onExpand,
}: {
  progress: ReaderWorkProgress;
  onExpand: () => void;
}) {
  const gt = useGT();
  if (!progress.working) return null;
  return (
    <div
      role="status"
      data-reader-work-progress-card=""
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-codemap/30 bg-codemap-surface px-4 py-3 text-xs"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="size-2 shrink-0 rounded-full bg-codemap" aria-hidden="true" />
          <strong className="text-sm font-semibold text-foreground">
            {progress.isCodemap ? gt`Generating code map` : gt`Agent working`}
          </strong>
          {progress.stepLabel && (
            <span className="text-muted-foreground">· {progress.stepLabel}</span>
          )}
          <ReaderElapsedTimer startedAt={progress.startedAt} />
        </div>
        {progress.question && (
          <p className="line-clamp-2 text-muted-foreground">{progress.question}</p>
        )}
      </div>
      <Button size="xs" variant="outline" onClick={onExpand}>
        {gt`View progress in chat`}
      </Button>
    </div>
  );
}
