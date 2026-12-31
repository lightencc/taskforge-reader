import type { ReaderJobSnapshot, ReaderJobKind, ReaderJobStage } from "./types.ts";

const weights = {
  "wiki-full": {
    scan: 5,
    dependencies: 10,
    hotspots: 10,
    intent: 15,
    structure: 15,
    behavior: 25,
    anchors: 5,
    "pending-confirm": 15,
  },
  "wiki-incremental": {
    changes: 1,
    dependencies: 1,
    hotspots: 1,
    anchors: 1,
    redraft: 1,
    review: 1,
  },
  projection: { projection: 1 },
} satisfies Record<ReaderJobKind, Record<string, number>>;
const pending = (id: string): ReaderJobStage => ({
  id,
  status: "pending",
  percent: null,
  detail: null,
  error: null,
});
export function wikiModelsForJob(
  job: Pick<ReaderJobSnapshot, "wikiModel" | "wikiSimpleModel" | "wikiComplexModel">,
) {
  if (!job.wikiModel) return undefined;
  return {
    simple: job.wikiSimpleModel ?? job.wikiModel,
    standard: job.wikiModel,
    complex: job.wikiComplexModel ?? job.wikiModel,
  };
}
export function createReaderJob(
  input: Pick<
    ReaderJobSnapshot,
    | "jobId"
    | "projectId"
    | "kind"
    | "startedAt"
    | "scope"
    | "ai"
    | "wikiModel"
    | "wikiSimpleModel"
    | "wikiComplexModel"
    | "recovery"
  >,
): ReaderJobSnapshot {
  const stages = Object.keys(weights[input.kind]).map(pending);
  return {
    ...input,
    phase: "queued",
    currentStage: stages[0]!.id,
    currentStep: "",
    stages,
    sequence: 0,
    percent: 0,
    endedAt: null,
    etaSeconds: null,
  };
}
export type ReaderJobEvent =
  | { type: "start"; stage: string }
  | { type: "progress"; stage: string; percent: number | null; detail: string }
  | {
      type: "finish";
      stage: string;
      review?: NonNullable<ReaderJobSnapshot["review"]>;
      scope?: NonNullable<ReaderJobSnapshot["scope"]>;
      status?: "done" | "warning" | "skipped";
      detail?: string;
    }
  | { type: "fail"; error: string }
  | { type: "cancel" | "interrupt" | "resume" }
  | { type: "retry"; mode: "from-failed" | "from-start" | "recover" | "recheck" };
export function advanceReaderJob(
  job: ReaderJobSnapshot,
  event: ReaderJobEvent,
  at: string,
  options: { elapsedSeconds?: number; stageWeights?: Readonly<Record<string, number>> } = {},
): ReaderJobSnapshot {
  const stages = [...job.stages];
  const i = stages.findIndex((s) => s.id === job.currentStage);
  const current = stages[i]!;
  let phase = job.phase,
    stageId = job.currentStage,
    detail = job.currentStep;
  const active = phase === "queued" || phase === "running";
  function requireState(ok: boolean) {
    if (!ok) throw new TypeError("Invalid job transition: " + event.type);
  }
  switch (event.type) {
    case "start":
      requireState(active && event.stage === current.id && current.status === "pending");
      stages[i] = { ...current, status: "running", startedAt: at };
      phase = "running";
      break;
    case "progress":
      requireState(
        phase === "running" &&
          current.status === "running" &&
          event.stage === current.id &&
          (event.percent === null ||
            (Number.isFinite(event.percent) && event.percent >= 0 && event.percent <= 100)),
      );
      stages[i] = { ...current, percent: event.percent, detail: event.detail };
      detail = event.detail;
      break;
    case "finish": {
      requireState(
        phase === "running" && current.status === "running" && event.stage === current.id,
      );
      stages[i] = {
        ...current,
        status: event.status ?? "done",
        endedAt: at,
        percent: 100,
        detail: event.detail ?? current.detail,
      };
      const next = stages[i + 1];
      detail = "";
      if (next) stageId = next.id;
      else phase = event.review?.blocked ? "partial" : "done";
      break;
    }
    case "cancel":
    case "interrupt":
      requireState(active);
      if (current.status === "running") stages[i] = { ...current, endedAt: at };
      phase = event.type === "cancel" ? "cancelled" : "interrupted";
      break;
    case "fail":
      requireState(phase === "running" && current.status === "running");
      stages[i] = { ...current, status: "failed", endedAt: at, error: event.error };
      phase = "failed";
      detail = event.error;
      break;
    case "resume":
    case "retry":
      requireState(
        event.type === "resume"
          ? phase === "interrupted"
          : event.type === "retry" && event.mode === "recheck"
            ? phase === "partial" && !job.recheck && !!job.review?.keys.length
            : phase === "failed" || phase === "cancelled",
      );
      if (event.type === "retry" && event.mode === "recheck") {
        const start = stages.findIndex((s) => s.id === "behavior" || s.id === "redraft");
        requireState(start >= 0);
        stageId = stages[start]!.id;
        for (let j = start; j < stages.length; j++) stages[j] = pending(stages[j]!.id);
      } else if (event.type === "retry" && event.mode === "from-start") {
        stages.splice(0, stages.length, ...stages.map((s) => pending(s.id)));
        stageId = stages[0]!.id;
      } else stages[i] = pending(current.id);
      phase = "queued";
      detail = "";
      break;
  }
  let weighted = 0,
    total = 0;
  const defaults: Readonly<Record<string, number>> = weights[job.kind];
  for (const s of stages) {
    if (s.id === "pending-confirm") continue;
    const weight = options.stageWeights?.[s.id] ?? defaults[s.id]!;
    requireState(Number.isFinite(weight) && weight > 0);
    weighted += weight * (s.percent ?? 0);
    total += weight;
  }
  const progress = weighted / total;
  const elapsed = options.elapsedSeconds;
  const etaSeconds =
    phase === "running" &&
    progress > 0 &&
    progress < 100 &&
    elapsed !== undefined &&
    Number.isFinite(elapsed) &&
    elapsed > 0
      ? Math.ceil((elapsed * (100 - progress)) / progress)
      : null;
  const { review, cacheOnly, recheck, ...base } = job;
  const restart = event.type === "retry" && event.mode === "from-start";
  return {
    ...base,
    ...(!restart &&
      (cacheOnly || (event.type === "retry" && event.mode === "recover")) && { cacheOnly: true }),
    ...(!restart &&
      (recheck || (event.type === "retry" && event.mode === "recheck")) && { recheck: true }),
    ...(!restart && review && { review }),
    ...(event.type === "finish" && event.review && { review: event.review }),
    ...(event.type === "finish" && event.scope && { scope: event.scope }),
    sequence: job.sequence + 1,
    phase,
    currentStage: stageId,
    currentStep: detail,
    stages,
    percent:
      phase === "done"
        ? 100
        : phase === "partial" && event.type === "finish" && event.review
          ? Math.floor((100 * event.review.ready) / (event.review.ready + event.review.blocked))
          : Math.min(
              99,
              Math.max(restart || job.phase === "partial" ? 0 : job.percent, Math.floor(progress)),
            ),
    etaSeconds,
    endedAt: phase === "running" || phase === "queued" ? null : at,
  };
}
