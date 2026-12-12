import { useModel } from "../model/model";
import { useAtomValue } from "@effect/atom-react";
import type { ReaderJobSnapshot, ReaderRetryJobInput } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, useGT, useMessages } from "gt-react";
import { BookOpenIcon, CheckIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";
import { useNowSecond } from "~/hooks/useNowSecond";
import { cn } from "~/lib/utils";
import { useAtomCommand } from "~/state/use-atom-command";
import { cancelJob, retryJob, startJob, useJob, type JobProps } from "./jobState";

type CardProps = JobProps & { jobId: string };
type Stage = ReaderJobSnapshot["stages"][number];

const stageLabels: Record<string, string> = {
  scan: msg("Scan repository"),
  changes: msg("Detect changes"),
  dependencies: msg("Analyze dependencies"),
  hotspots: msg("Find hotspots"),
  intent: msg("Import intent and constraints"),
  structure: msg("Draft module pages"),
  behavior: msg("Draft behavior flows"),
  anchors: msg("Verify references"),
  "pending-confirm": msg("Prepare drafts for review"),
  redraft: msg("Update affected drafts"),
  review: msg("Prepare review queue"),
};
const statuses = {
  pending: msg("Waiting"),
  running: msg("Running"),
  warning: msg("Warning"),
  skipped: msg("Skipped"),
  done: msg("Done"),
  failed: msg("Failed"),
  cancelled: msg("Cancelled"),
  interrupted: msg("Interrupted"),
  queued: msg("Queued"),
};
const failures: Record<string, string> = {
  repository: msg("Open a Git repository with at least one commit."),
  changed: msg("The checkout changed. Restart the analysis."),
  baseline: msg("Generate the Wiki before updating it."),
  analysis: msg("Analysis failed. Check repository access and Reader files."),
};

function active(job: ReaderJobSnapshot) {
  return job.phase === "queued" || job.phase === "running";
}

function Step({ stage }: { stage: Stage }) {
  const gt = useGT();
  const m = useMessages();
  if (stage.error) return m(failures[stage.error] ?? failures.analysis!);
  if (stage.status === "skipped" && stage.detail === "model")
    return gt`Requires a model. This run uses static analysis only.`;
  if (stage.status === "skipped" && stage.id === "hotspots" && stage.detail)
    return gt`Not enough Git history`;
  const count = stage.detail;
  if (!count || stage.status === "skipped") return null;
  if (stage.status === "running") return count;
  switch (stage.id) {
    case "changes":
      return gt`Changed files · ${{ count }}`;
    case "scan":
      return gt`Files · ${{ count }}`;
    case "dependencies": {
      const [parsed, edges] = count.split("/");
      return gt`Files parsed · ${{ parsed }} · Dependencies · ${{ edges }}`;
    }
    case "hotspots":
      return gt`Hotspots · ${{ count }}`;
    case "anchors":
      return gt`References checked · ${{ count }}`;
    case "review":
    case "pending-confirm":
      return gt`For review · ${{ count }}`;
    default:
      return gt`Drafts · ${{ count }}`;
  }
}

function Summary({ job, compact = false }: { job: ReaderJobSnapshot; compact?: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const current = job.stages.find((s) => s.id === job.currentStage);
  const complete = job.phase === "done";
  const title = complete
    ? job.scope?.changedFiles === 0
      ? gt`Wiki is up to date`
      : gt`Review Wiki drafts`
    : job.phase === "running"
      ? m(stageLabels[job.currentStage] ?? statuses.running)
      : m(statuses[job.phase]);
  return (
    <span className="block min-w-0 flex-1 space-y-1.5">
      <span className="flex items-center justify-between gap-3 text-xs font-medium">
        <span className={cn("truncate", job.phase === "failed" && "text-destructive-foreground")}>
          {title}
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">{job.percent}%</span>
      </span>
      <span
        role="progressbar"
        aria-label={gt`Wiki generation`}
        aria-valuenow={job.percent}
        className={cn("block overflow-hidden rounded-full bg-muted", compact ? "h-1" : "h-1.5")}
      >
        <span
          className={cn(
            "block h-full rounded-full",
            job.phase === "failed" ? "bg-destructive" : complete ? "bg-success" : "bg-primary",
          )}
          style={{ width: job.percent + "%" }}
        />
      </span>
      {!compact && current && (
        <span className="block text-xs text-muted-foreground empty:hidden">
          {active(job) && !current.detail ? (
            job.kind === "wiki-incremental" ? (
              gt`Incremental update`
            ) : (
              gt`Generating Wiki`
            )
          ) : (
            <Step stage={current} />
          )}
        </span>
      )}
    </span>
  );
}

function Unavailable({ error }: { error: string | null }) {
  const gt = useGT();
  return (
    <span className="text-xs text-muted-foreground" role="status">
      {error ? gt`Wiki progress unavailable` : gt`Loading progress…`}
    </span>
  );
}

export function JobProgressBadge({ workspace, open }: JobProps) {
  const gt = useGT();
  const { environmentId, input, job, error, ready } = useJob(workspace);
  const { refresh } = useModel(workspace);
  const doneId = job?.phase === "done" ? job.jobId : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Completed background jobs replace the server's cached Wiki drafts.
  useEffect(() => {
    if (doneId) refresh();
  }, [doneId, refresh]);
  const permitted = useAtomValue(startJob.permissionAtom(environmentId));
  const start = useAtomCommand(startJob);
  const [pending, setPending] = useState(false);
  if (!ready || error) return <Unavailable error={error} />;
  const generate = async (kind: "wiki-full" | "wiki-incremental") => {
    setPending(true);
    const result = await start({ environmentId, input: { ...input, kind } });
    setPending(false);
    if (result._tag === "Success") open({ kind: "job", jobId: result.value.jobId });
  };
  if (!job)
    return permitted ? (
      <Button
        size="compact"
        variant="outline"
        disabled={pending}
        onClick={() => void generate("wiki-full")}
      >
        <BookOpenIcon />
        {gt`Generate Wiki`}
      </Button>
    ) : null;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <button
        type="button"
        className="min-w-0 flex-1 rounded-md py-1.5 text-left hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() =>
          open(
            job.phase === "done" && job.scope?.changedFiles !== 0
              ? { kind: "review" }
              : { kind: "job", jobId: job.jobId },
          )
        }
      >
        <Summary job={job} compact />
      </button>
      {permitted && !active(job) && (
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={pending}
          title={gt`Update Wiki`}
          aria-label={gt`Update Wiki`}
          onClick={() => void generate("wiki-incremental")}
        >
          <RefreshCwIcon />
        </Button>
      )}
      {permitted && !active(job) && (
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={pending}
          title={gt`Regenerate Wiki`}
          aria-label={gt`Regenerate Wiki`}
          onClick={() => void generate("wiki-full")}
        >
          <BookOpenIcon />
        </Button>
      )}
    </div>
  );
}

// ContentCard owns the button and keyboard activation around this preview.
export function JobProgressPreview({ workspace, jobId }: CardProps) {
  const { job, error } = useJob(workspace, jobId);
  return job ? <Summary job={job} /> : <Unavailable error={error} />;
}

function LiveDuration({ startedAt }: { startedAt: string }) {
  const m = useMessages();
  return formatDuration(useNowSecond() - Date.parse(startedAt), m);
}

export function JobProgressView({
  workspace,
  jobId,
  open,
  onBackground,
}: CardProps & { onBackground?: (() => void) | undefined }) {
  const m = useMessages();
  const gt = useGT();
  const { job, historical, environmentId, input, error } = useJob(workspace, jobId);
  const cancel = useAtomCommand(cancelJob);
  const retry = useAtomCommand(retryJob);
  const permitted = useAtomValue(retryJob.permissionAtom(environmentId));
  const [background, setBackground] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  if (!job) return <Unavailable error={error} />;
  const control = async (mode: ReaderRetryJobInput["mode"] | "cancel") => {
    setPending(true);
    const target = { ...input, jobId };
    if (mode === "cancel") await cancel({ environmentId, input: target });
    else await retry({ environmentId, input: { ...target, mode } });
    setPending(false);
  };
  const running = active(job);
  const collapsed = running && jobId === background;
  const recent = job.stages.filter((s) => s.detail || s.error).slice(-3);
  return (
    <section className="mx-auto w-full max-w-3xl space-y-5 p-4 text-sm">
      <header className="space-y-3">
        <h2 className="font-semibold">
          {job.kind === "wiki-full" ? gt`Wiki generation` : gt`Incremental update`}
        </h2>
        {job.scope && (
          <p className="text-xs text-muted-foreground">
            {gt`Files changed since ${{ commit: job.scope.sinceCommit.slice(0, 8) }} · ${{ count: job.scope.changedFiles }}`}
          </p>
        )}
        <Summary job={job} />
      </header>
      {!collapsed && (
        <>
          <ol className="divide-y divide-border/50">
            {job.stages.map((stage) => {
              const status = stage.status === "running" && !running ? job.phase : stage.status;
              return (
                <li
                  key={stage.id}
                  className={cn(
                    "flex items-center justify-between gap-3 py-2.5",
                    status === "failed" && "text-destructive-foreground",
                    status === "warning" && "text-warning-foreground",
                    status === "pending" && "text-muted-foreground",
                  )}
                >
                  <span className="flex items-center gap-2">
                    {status === "done" ? (
                      <CheckIcon className="size-3.5" />
                    ) : (
                      <span
                        className={cn(
                          "mx-1 size-1.5 rounded-full",
                          status === "running" ? "bg-primary" : "bg-current opacity-40",
                        )}
                      />
                    )}
                    {m(stageLabels[stage.id] ?? statuses.pending)}
                  </span>
                  <span className="flex items-baseline gap-3 text-xs tabular-nums">
                    {stage.startedAt &&
                      (stage.endedAt ? (
                        formatDuration(Date.parse(stage.endedAt) - Date.parse(stage.startedAt), m)
                      ) : running ? (
                        <LiveDuration startedAt={stage.startedAt} />
                      ) : null)}
                    <span>{m(statuses[status])}</span>
                  </span>
                </li>
              );
            })}
          </ol>
          {recent.length > 0 && (
            <div className="space-y-1 rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
              <h3 className="mb-2 font-medium text-foreground">{gt`Recent activity`}</h3>
              {recent.map((s) => (
                <p key={s.id}>
                  <Step stage={s} />
                </p>
              ))}
            </div>
          )}
          {job.phase === "done" && job.stages.at(-1)?.status === "warning" && (
            <p className="text-xs text-warning-foreground">
              {gt`Static drafts need review. Some Wiki quality checks did not pass.`}
            </p>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {running && (
          <Button
            size="sm"
            variant="outline"
            onClick={onBackground ?? (() => setBackground(collapsed ? null : jobId))}
          >
            {collapsed ? gt`Show details` : gt`Run in background`}
          </Button>
        )}
        {permitted && !historical && running && !collapsed && (
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => void control("cancel")}
          >{gt`Cancel`}</Button>
        )}
        {permitted && !historical && !running && job.phase !== "done" && (
          <>
            <Button
              size="sm"
              disabled={pending}
              onClick={() => void control(job.phase === "interrupted" ? "resume" : "from-failed")}
            >
              {job.phase === "failed" ? gt`Retry this stage` : gt`Resume`}
            </Button>
            {job.phase !== "interrupted" && (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void control("from-start")}
              >{gt`Restart from beginning`}</Button>
            )}
          </>
        )}
        {job.phase === "done" && (
          <Button
            size="sm"
            onClick={() => open({ kind: "review" })}
          >{gt`Review Wiki drafts`}</Button>
        )}
      </div>
    </section>
  );
}
