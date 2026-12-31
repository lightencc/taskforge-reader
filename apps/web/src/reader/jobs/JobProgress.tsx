import * as Cause from "effect/Cause";
import { useModel } from "../model/model";
import { useAtomValue } from "@effect/atom-react";
import type { ReaderJobSnapshot, ReaderRetryJobInput } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveWikiModels, wikiJobModelFields } from "@t3tools/shared/serverSettings";
import { msg, useGT, useMessages } from "gt-react";
import { ArrowRightIcon, BookOpenIcon, CheckIcon, RefreshCwIcon, BotIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "~/components/ui/dialog";
import { Button } from "~/components/ui/button";
import { useNowSecond } from "~/hooks/useNowSecond";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useEnvironmentProviders } from "~/state/environments";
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
  partial: msg("Manual review needed"),
  cancelled: msg("Cancelled"),
  interrupted: msg("Interrupted"),
  queued: msg("Queued"),
};
const failures: Record<string, string> = {
  model: msg(
    "No eligible Wiki model. Check the project provider, login and text generation models, or build a local outline.",
  ),
  login: msg("Sign in to the selected provider before retrying."),
  quota: msg(
    "The selected provider reached its usage limit or quota. Switch Wiki models in Settings or retry later.",
  ),
  safety: msg("The selected model refused this request due to safety or policy restrictions."),
  transient: msg("Temporary provider or network error. Try retrying this stage."),
  repository: msg("Open a Git repository with at least one commit."),
  changed: msg("The checkout changed. Restart the analysis."),
  baseline: msg("Generate the Wiki before updating it."),
  analysis: msg("Analysis failed. Check repository access and Reader files."),
};

function active(job: ReaderJobSnapshot) {
  return job.phase === "queued" || job.phase === "running";
}

const renderIssues: Record<string, string> = {
  table: msg("Table columns do not match."),
  source: msg("A source number is invalid or missing."),
  diagram: msg("Check diagram nodes and edges."),
  text: msg("A text field contains invalid formatting."),
  code: msg("The code block failed validation."),
  related: msg("A related page is missing."),
  body: msg("The article lacks usable prose."),
};
function Step({ stage, ai }: { stage: Stage; ai?: boolean | undefined }) {
  const gt = useGT();
  const m = useMessages();
  const progress = /^(writing|book-audit|group-audit|revising|anchors):(?:(\d+):)?(\d+\/\d+)$/.exec(
    stage.detail ?? "",
  );
  const [, phase, round, ratio] = progress ?? [];
  const label =
    phase === "writing"
      ? gt`Writing pages · ${{ ratio }}`
      : phase === "book-audit"
        ? gt`Book review · Round ${{ ratio }}`
        : phase === "group-audit"
          ? gt`Group review, round ${{ round }} · ${{ ratio }}`
          : phase === "revising"
            ? gt`Revision round ${{ round }} · ${{ ratio }}`
            : phase === "anchors"
              ? gt`References checked · ${{ count: ratio }}`
              : null;
  const error = stage.error;
  if (error) {
    const match = /^validation:([a-z][a-z0-9._-]{0,79})(?::([\w-]+)(?::([\w-]+))?)?$/.exec(error);
    if (match) {
      const [, page, reason, issue] = match;
      const message =
        reason === "render"
          ? gt`Page ${{ page }} could not render.`
          : page === "audit" && !reason
            ? gt`The review result failed validation.`
            : page === "plan" && !reason
              ? gt`The Wiki outline failed validation.`
              : gt`Page ${{ page }} failed content validation.`;
      return (
        <>
          {label} {message} {issue && Object.hasOwn(renderIssues, issue) && m(renderIssues[issue]!)}{" "}
          {gt`Review existing drafts. Retrying with Codex uses quota.`}
        </>
      );
    }
    if (/^(checkpoint|checkpoint-input|checkpoint-content|review-budget)(:|$)/.test(error))
      return gt`Saved work is incomplete, incompatible or over budget. Review existing drafts before starting a new Wiki.`;
    return m(Object.hasOwn(failures, error) ? failures[error]! : failures.analysis!);
  }
  if (label) return label;
  if (stage.status === "skipped" && stage.detail === "model")
    return gt`Requires a model. This run uses static analysis only.`;
  if (stage.status === "skipped" && stage.id === "hotspots" && stage.detail)
    return gt`Not enough Git history`;
  const count = stage.detail;
  if (!count || stage.status === "skipped") return null;
  if (!/^\d+(\/\d+)?$/.test(count)) return null;
  if (stage.status === "running") return gt`Files · ${{ count }}`;
  switch (stage.id) {
    case "changes":
      return gt`Changed files · ${{ count }}`;
    case "intent":
      return ai ? gt`Files · ${{ count }}` : gt`Drafts · ${{ count }}`;
    case "structure":
      return gt`Pages · ${{ count }}`;
    case "scan":
      return gt`Files · ${{ count }}`;
    case "dependencies": {
      const [parsed, edges] = count.split("/");
      return gt`Files parsed · ${{ parsed }} · Dependencies · ${{ edges }}`;
    }
    case "hotspots":
      return gt`Hotspots · ${{ count }}`;
    case "behavior":
    case "redraft": {
      if (!count.includes("/")) return gt`Pages · ${{ count }}`;
      const [ai, total] = count.split("/");
      return total ? gt`Drafts · ${{ total }} · AI-assisted · ${{ ai }}` : null;
    }
    case "anchors":
      return gt`References checked · ${{ count }}`;
    case "review":
    case "pending-confirm":
      return gt`For review · ${{ count }}`;
    default:
      return gt`Drafts · ${{ count }}`;
  }
}

function modelLabel(model: NonNullable<ReaderJobSnapshot["wikiModel"]>) {
  return [model.instanceId, model.model, model.options?.[0]?.value].filter(Boolean).join(" · ");
}

function WikiModelLabels({
  models,
}: {
  models: Pick<ReaderJobSnapshot, "wikiModel" | "wikiSimpleModel" | "wikiComplexModel">;
}) {
  const gt = useGT();
  const { wikiModel, wikiSimpleModel, wikiComplexModel } = models;
  if (!wikiModel) return null;
  if (!wikiSimpleModel && !wikiComplexModel) return modelLabel(wikiModel);
  return (
    <span className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1 [overflow-wrap:anywhere]">
      <span className="text-muted-foreground">{gt`Simple Wiki tasks`}</span>
      <span>{modelLabel(wikiSimpleModel ?? wikiModel)}</span>
      <span className="text-muted-foreground">{gt`Standard Wiki tasks`}</span>
      <span>{modelLabel(wikiModel)}</span>
      <span className="text-muted-foreground">{gt`Complex Wiki tasks`}</span>
      <span>{modelLabel(wikiComplexModel ?? wikiModel)}</span>
    </span>
  );
}

function GenerateWiki({
  workspace,
  pending,
  generate,
  incremental,
  existing,
}: {
  workspace: JobProps["workspace"];
  pending: boolean;
  generate: (selection: ReturnType<typeof wikiJobModelFields>) => void;
  incremental: boolean;
  existing: boolean;
}) {
  const gt = useGT();
  const id = workspace.threadRef.environmentId;
  const settings = useEnvironmentSettings(id);
  const providers = useEnvironmentProviders().get(id) ?? [];
  const selected = resolveWikiModels(
    resolveProjectSettings(settings, workspace.projectId).settings,
    providers,
    workspace.projectId,
  );
  const models = selected && wikiJobModelFields(selected);
  return models ? (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm font-medium">
        {!models.wikiSimpleModel && !models.wikiComplexModel && (
          <BotIcon className="size-4 shrink-0" />
        )}
        <WikiModelLabels models={models} />
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">
        {models.wikiSimpleModel || models.wikiComplexModel
          ? gt`Reader sends code and documentation excerpts to the models shown above to plan, write and review the Wiki. This uses your provider quota. Drafts stay in Reader.`
          : gt`Reader sends selected code and documentation excerpts to this model to plan, write and review the Wiki. This uses your provider quota. Drafts stay in Reader.`}
      </p>
      <Button variant="outline" disabled={pending} onClick={() => generate(models)}>
        <BotIcon />
        {incremental ? gt`Incremental update` : existing ? gt`Regenerate Wiki` : gt`Generate Wiki`}
      </Button>
    </div>
  ) : (
    <p
      role="alert"
      className="text-sm text-muted-foreground"
    >{gt`Check the model and reasoning effort for each Wiki task in Settings → General → Repository reading.`}</p>
  );
}

function Summary({ job, compact = false }: { job: ReaderJobSnapshot; compact?: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const current = job.stages.find((s) => s.id === job.currentStage);
  const complete = job.phase === "done";
  const title = complete
    ? job.scope?.changedFiles === 0
      ? gt`No source changes`
      : gt`View generation results`
    : job.phase === "running"
      ? job.currentStage === "behavior" && job.ai
        ? gt`Explain key pages with Codex`
        : m(stageLabels[job.currentStage] ?? statuses.running)
      : m(statuses[job.phase]);
  return (
    <span className="block min-w-0 flex-1 space-y-1.5">
      <span className="flex items-center justify-between gap-3 text-xs font-medium">
        <span className={cn("truncate", job.phase === "failed" && "text-destructive-foreground")}>
          {title}
        </span>
        {complete ? (
          <ArrowRightIcon className="size-3.5" />
        ) : (
          <span className="shrink-0 tabular-nums text-muted-foreground">{job.percent}%</span>
        )}
      </span>
      <span
        role="progressbar"
        aria-label={gt`Wiki generation`}
        aria-valuenow={job.percent}
        className={cn(
          "block overflow-hidden rounded-full bg-muted",
          complete ? "sr-only" : compact ? "h-1" : "h-1.5",
        )}
      >
        <span
          className={cn(
            "block h-full rounded-full",
            job.phase === "failed" ? "bg-destructive" : complete ? "bg-success" : "bg-primary",
          )}
          style={{ width: job.percent + "%" }}
        />
      </span>
      {!compact && job.wikiModel && (
        <span className="block text-xs text-muted-foreground">
          <WikiModelLabels models={job} />
        </span>
      )}
      {!compact && current && !complete && (
        <span className="block text-xs text-muted-foreground empty:hidden">
          {active(job) && !current.detail ? (
            job.kind === "wiki-incremental" ? (
              gt`Incremental update`
            ) : (
              gt`Generating Wiki`
            )
          ) : (
            <Step ai={job.ai} stage={current} />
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
  const doneId = job?.phase === "done" || job?.phase === "partial" ? job.jobId : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Completed background jobs replace the server's cached Wiki drafts.
  useEffect(() => {
    if (doneId) refresh();
  }, [doneId, refresh]);
  const permitted = useAtomValue(startJob.permissionAtom(environmentId));
  const start = useAtomCommand(startJob);
  const [pending, setPending] = useState(false);
  const [selection, select] = useState<{
    kind: "wiki-full" | "wiki-incremental";
    jobId: string | undefined;
    phase: ReaderJobSnapshot["phase"] | undefined;
  } | null>(null);
  const choice =
    selection && selection.jobId === job?.jobId && selection.phase === job?.phase
      ? selection.kind
      : null;
  const starting = useRef(false);
  const setChoice = (kind: "wiki-full" | "wiki-incremental" | null) => {
    setFailed(undefined);
    select(kind ? { kind, jobId: job?.jobId, phase: job?.phase } : null);
  };
  const [failed, setFailed] = useState<string>();
  if (!ready || error) return <Unavailable error={error} />;
  const generate = async (ai: boolean, models?: ReturnType<typeof wikiJobModelFields>) => {
    if (!choice || starting.current || !permitted || (job && active(job))) return;
    starting.current = true;
    setPending(true);
    setFailed(undefined);
    const result = await start({
      environmentId,
      input: { ...input, kind: choice, ai, ...(ai ? models : undefined) },
    });
    starting.current = false;
    setPending(false);
    if (result._tag === "Success") {
      setChoice(null);
      open({ kind: "job", jobId: result.value.jobId });
    } else {
      const error = Cause.squash(result.cause);
      setFailed(
        typeof error === "object" &&
          error !== null &&
          "_tag" in error &&
          error._tag === "ReaderJobError" &&
          "code" in error
          ? String(error.code)
          : "unknown",
      );
    }
  };
  if (job && active(job))
    return (
      <button
        type="button"
        className="w-full basis-full rounded-md border border-border/60 bg-muted/30 px-2 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => open({ kind: "job", jobId: job.jobId })}
      >
        <Summary job={job} compact />
      </button>
    );
  return (
    <>
      {job ? (
        <div className="flex w-full basis-full items-center gap-1">
          <button
            type="button"
            className="min-w-0 flex-1 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => open({ kind: "job", jobId: job.jobId })}
          >
            <Summary job={job} compact />
          </button>
          {permitted && (
            <Button
              size="compact"
              variant="outline"
              aria-label={job.phase === "done" ? gt`Update Wiki` : gt`Wiki options`}
              title={job.phase === "done" ? gt`Update Wiki` : gt`Wiki options`}
              onClick={() => setChoice(job.phase === "done" ? "wiki-incremental" : "wiki-full")}
            >
              <RefreshCwIcon />
              {job.phase === "done" ? gt`Update` : gt`Wiki options`}
            </Button>
          )}
        </div>
      ) : permitted ? (
        <Button size="compact" variant="outline" onClick={() => setChoice("wiki-full")}>
          <BookOpenIcon />
          {gt`Generate Wiki`}
        </Button>
      ) : null}
      <Dialog
        open={choice !== null && permitted}
        onOpenChange={(next) => {
          if (!next && !pending) {
            setChoice(null);
            setFailed(undefined);
          }
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {job && job.phase !== "done"
                ? gt`Wiki options`
                : choice === "wiki-incremental"
                  ? gt`Update Wiki`
                  : gt`Generate Wiki`}
            </DialogTitle>
            <DialogDescription>{gt`Start with the overview and follow its references. Generating drafts does not write to your repository. Saving edits or reviewing pages does.`}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-4">
              {job && job.phase !== "done" && (
                <div className="space-y-2 border-b pb-4">
                  <p className="text-sm">
                    {job.phase === "partial"
                      ? gt`Open the review queue without using a model. A Codex recheck is separate and uses quota.`
                      : job.phase === "interrupted"
                        ? gt`The last job was interrupted. Open it to resume from compatible saved work.`
                        : job.phase === "cancelled"
                          ? gt`The last job was cancelled. Open it to continue from compatible saved work.`
                          : gt`The last job failed. Open it to check the error and retry the failed stage with compatible saved work.`}
                  </p>
                  {job.ai && job.phase !== "partial" && (
                    <p className="text-sm text-muted-foreground">{gt`Continuing with Codex may use quota. Viewing the job is free.`}</p>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => {
                      setChoice(null);
                      open(
                        job.phase === "partial"
                          ? { kind: "review" }
                          : { kind: "job", jobId: job.jobId },
                      );
                    }}
                  >
                    {job.phase === "partial" ? gt`Review Wiki drafts` : gt`View previous job`}
                  </Button>
                </div>
              )}
              {job?.phase === "done" && (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={pending}
                    variant={choice === "wiki-incremental" ? "default" : "outline"}
                    aria-pressed={choice === "wiki-incremental"}
                    onClick={() => setChoice("wiki-incremental")}
                  >{gt`Incremental update`}</Button>
                  <Button
                    size="sm"
                    disabled={pending}
                    variant={choice === "wiki-full" ? "default" : "outline"}
                    aria-pressed={choice === "wiki-full"}
                    onClick={() => setChoice("wiki-full")}
                  >{gt`Regenerate Wiki`}</Button>
                </div>
              )}
              {job && (
                <div className="space-y-1">
                  {job.phase !== "done" && (
                    <h3 className="font-medium">{gt`Start a new full Wiki`}</h3>
                  )}
                  <p className="text-sm text-muted-foreground">
                    {choice === "wiki-incremental"
                      ? gt`Choose a method below to update affected drafts. Selecting a mode does not start a job.`
                      : gt`Choose a method below to start a separate full run. Previous progress will not resume. Published results may replace generated drafts. Confirmed pages and manual edits are protected.`}
                  </p>
                </div>
              )}
              <div className="space-y-1.5">
                <Button disabled={pending} onClick={() => void generate(false)}>
                  <BookOpenIcon />
                  {gt`Build a local outline`}
                </Button>
                <p className="text-sm text-muted-foreground">{gt`Scan files and dependencies on this machine. No model calls.`}</p>
              </div>
              <div className="space-y-1.5 border-t pt-4">
                {choice && (
                  <GenerateWiki
                    workspace={workspace}
                    pending={pending}
                    generate={(models) => void generate(true, models)}
                    incremental={choice === "wiki-incremental"}
                    existing={!!job}
                  />
                )}
              </div>
              {failed && (
                <p role="alert" className="text-sm text-destructive-foreground">
                  {failed === "model"
                    ? gt`No eligible Codex model. Check the project provider, CLI login and text generation models, or build a local outline.`
                    : failed === "storage"
                      ? gt`Check that Reader can write to its data folder.`
                      : gt`Could not start generation. Check project access and whether a job is already running.`}
                </p>
              )}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function Results({ workspace, job, open }: JobProps & { job: ReaderJobSnapshot }) {
  const gt = useGT();
  const { data, error, isPending } = useModel(workspace);
  const nodes = data?.nodes.filter((n) => n.status !== "source") ?? [];
  const drafts = nodes.filter((n) => n.status === "draft").length;
  const changed = nodes.filter((n) => n.status === "needs-review" || n.status === "stale").length;
  const review = changed > 0 || drafts > 0;
  const overview = nodes.find((n) => n.kind === "overview");
  const first = overview ?? nodes[0];
  const stage = job.stages.find((s) => s.id === "behavior" || s.id === "redraft");
  const assisted = Number(stage?.detail?.split("/")[0]) || 0;
  const warnings = job.stages.filter((s) => s.status === "warning");
  const incomplete = warnings.length > 0;
  const modules = nodes.filter((n) => n.kind === "module").length;
  const flows = nodes.filter((n) => n.kind === "flow").length;
  const tour = nodes.find((n) => n.kind === "tour");
  const unchanged = job.scope?.changedFiles === 0;
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <h3 className="text-base font-semibold">{gt`Current Wiki`}</h3>
      {isPending && !data ? (
        <p>{gt`Loading…`}</p>
      ) : error ? (
        <p role="alert">{gt`Could not load pages. Reopen the repository to retry.`}</p>
      ) : first ? (
        <>
          <p className="text-muted-foreground">{gt`Pages · ${{ count: nodes.length }} · Drafts · ${{ drafts }}`}</p>
          {changed > 0 && (
            <p className="text-warning-foreground">{gt`Source evidence changed on ${{ count: changed }} pages. Review those first.`}</p>
          )}
          {(modules > 0 || flows > 0) && (
            <p className="text-sm">{gt`Modules · ${{ modules }} · Call flows · ${{ flows }}`}</p>
          )}
          {unchanged ? (
            <p>{gt`No files changed. Previous drafts and their review status were kept.`}</p>
          ) : job.ai && assisted ? (
            <p>
              {job.wikiModel ? (
                <>
                  <WikiModelLabels models={job} />
                  <span className="block text-muted-foreground">{gt`Check the citations before confirming.`}</span>
                </>
              ) : (
                gt`Codex expanded ${{ count: assisted }} pages. Check the citations before confirming.`
              )}
            </p>
          ) : job.ai ? (
            <p className="text-warning-foreground">{gt`No AI text was accepted. The local outline is available. Check the Codex login and source evidence before retrying.`}</p>
          ) : (
            <p>{gt`Local outline based on source files. No AI was used.`}</p>
          )}
          {(!overview || (incomplete && !changed)) && (
            <p className="text-warning-foreground">
              {!overview
                ? gt`No overview yet. Regenerate the full Wiki to rebuild the reading guide.`
                : warnings.some((s) => s.id === "pending-confirm" || s.id === "review")
                  ? gt`Some drafts need manual checks. Open the review queue to see the issues and their sources.`
                  : gt`Some checks need attention. Review the steps and page evidence below.`}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => open({ kind: "wiki-page", nodeId: first.id })}>
              {overview ? gt`Read overview` : gt`Open first page`}
              <ArrowRightIcon />
            </Button>
            {tour && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => open({ kind: "wiki-page", nodeId: tour.id })}
              >
                {gt`Find the code entry points`}
              </Button>
            )}
            {review && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => open({ kind: "review" })}
              >{gt`Review Wiki drafts`}</Button>
            )}
          </div>
        </>
      ) : (
        <p>{gt`No readable pages were found. Check the selected folder and ignored files before regenerating.`}</p>
      )}
    </div>
  );
}

// ContentCard owns the button and keyboard activation around this preview.
export function JobProgressPreview({ workspace, jobId }: CardProps) {
  const { job, error } = useJob(workspace, jobId);
  if (!job) return <Unavailable error={error} />;
  const stage = job.stages.find((s) => s.id === "behavior" || s.id === "redraft");
  if (job.phase !== "done" || !stage?.detail?.includes("/")) return <Summary job={job} />;
  return (
    <>
      <span className="sr-only">
        <Summary job={job} />
      </span>
      <Step ai={job.ai} stage={stage} />
    </>
  );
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
  const inFlight = useRef(false);
  const [rejected, setRejected] = useState(false);
  if (!job) return <Unavailable error={error} />;
  const control = async (mode: ReaderRetryJobInput["mode"] | "cancel") => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setRejected(false);
    try {
      const target = { ...input, jobId };
      const result =
        mode === "cancel"
          ? await cancel({ environmentId, input: target })
          : await retry({ environmentId, input: { ...target, mode } });
      setRejected(result._tag !== "Success");
    } catch (caught) {
      inFlight.current = false;
      setPending(false);
      throw caught;
    }
    inFlight.current = false;
    setPending(false);
  };
  const running = active(job);
  const collapsed = running && jobId === background;
  const canRestart =
    !job.cacheOnly &&
    !job.recheck &&
    !job.recovery &&
    !job.stages.some(
      (s) =>
        s.detail?.startsWith("revising:") ||
        (s.detail?.startsWith("group-audit:3:") && s.error?.startsWith("validation:")) ||
        s.error?.startsWith("checkpoint"),
    );
  const recent = job.stages.filter((s) => s.detail || s.error).slice(-3);
  return (
    <section className="mx-auto w-full max-w-3xl space-y-5 p-4 text-sm">
      <header className="space-y-3">
        <h2 className={job.phase === "done" && !historical ? "sr-only" : "font-semibold"}>
          {job.kind === "wiki-full" ? gt`Wiki generation` : gt`Incremental update`}
        </h2>
        {job.scope && (
          <p className="text-xs text-muted-foreground">
            {gt`Files changed since ${{ commit: job.scope.sinceCommit.slice(0, 8) }} · ${{ count: job.scope.changedFiles }}`}
          </p>
        )}
        <div className={job.phase === "done" && !historical ? "sr-only" : undefined}>
          <Summary job={job} />
        </div>
      </header>
      {job.phase === "done" && !historical && (
        <Results job={job} workspace={workspace} open={open} />
      )}
      {!collapsed && (
        <>
          <details open={job.phase !== "done"}>
            <summary className="cursor-pointer text-sm font-medium">{gt`Analysis details`}</summary>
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
                      <span>
                        {stage.id === "behavior" && job.ai
                          ? gt`Explain key pages with Codex`
                          : m(stageLabels[stage.id] ?? statuses.pending)}
                        {stage.status !== "running" && (
                          <span className="block text-xs font-normal text-muted-foreground empty:hidden">
                            <Step ai={job.ai} stage={stage} />
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-baseline gap-3 text-xs tabular-nums">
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
          </details>
          {running && recent.length > 0 && (
            <div className="space-y-1 rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
              <h3 className="mb-2 font-medium text-foreground">{gt`Recent activity`}</h3>
              {recent.map((s) => (
                <p key={s.id}>
                  <Step ai={job.ai} stage={s} />
                </p>
              ))}
            </div>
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
        {rejected && (
          <span role="alert">{gt`Action declined. Check job status and model availability.`}</span>
        )}
        {job.phase === "partial" && (
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => open({ kind: "review" })}
            >{gt`Review Wiki drafts`}</Button>
            {permitted && !historical && job.ai && !job.recheck && !!job.review?.keys.length && (
              <Button
                size="sm"
                disabled={pending}
                onClick={() => void control("recheck")}
              >{gt`Recheck with Codex (uses quota)`}</Button>
            )}
          </>
        )}
        {permitted &&
          !historical &&
          !running &&
          job.phase !== "done" &&
          job.phase !== "partial" && (
            <>
              <Button
                size="sm"
                disabled={pending}
                onClick={() => void control(job.phase === "interrupted" ? "resume" : "from-failed")}
              >
                {job.phase === "failed" ? gt`Retry this stage` : gt`Resume`}
              </Button>
              {job.phase !== "interrupted" && canRestart && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void control("from-start")}
                >{gt`Restart from beginning`}</Button>
              )}
            </>
          )}
        {job.phase === "done" && historical && (
          <Button
            size="sm"
            onClick={() => open({ kind: "review" })}
          >{gt`Review Wiki drafts`}</Button>
        )}
      </div>
    </section>
  );
}
