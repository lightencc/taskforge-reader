import { useAtomValue } from "@effect/atom-react";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type {
  EnvironmentId,
  PullRequestDetail,
  PullRequestRef,
  ReaderNarrativeInput,
  ReaderProjectionReport,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { changeRequestTermKind } from "~/components/pullRequest/changeRequestTerm";
import { pullRequestCompletionScope } from "~/components/pullRequest/PullRequestMarkdownTextarea";
import { PullRequestReviewForm } from "~/components/pullRequest/PullRequestReviewForm";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRightPanelStore } from "~/rightPanelStore";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import type { ReaderReportProps } from "./readerContent";
import { ProjectionReportView } from "./projection/ProjectionReport";
import { askAboutProjection } from "./projection/projectionContext";
import {
  narrateProjection,
  projectionReport,
  projectionRisk,
  useProjectionOptions,
} from "./projection/projectionState";

function useDetail(environmentId: EnvironmentId, reference: PullRequestRef | null) {
  return useEnvironmentQuery(
    reference &&
      pullRequestEnvironment.detail({
        environmentId,
        input: { ...reference, allowStale: false },
      }),
    useMessages(),
  );
}

export function ProjectionRiskBadge({
  environmentId,
  reference,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
}) {
  const gt = useGT();
  const [options] = useProjectionOptions(environmentId, reference.projectId);
  const { data: detail, error } = useDetail(environmentId, options.ranking ? reference : null);
  const risk = useEnvironmentQuery(
    detail?.headSha && options.ranking
      ? projectionRisk({
          environmentId,
          input: {
            projectId: reference.projectId,
            base: detail.baseBranch,
            head: detail.headSha,
            mergeBase: true,
            ...options,
          },
        })
      : null,
    useMessages(),
  );
  if (!options.ranking) return null;
  const level = risk.data;
  if (error || risk.error || (detail && !detail.headSha))
    return <span className="text-muted-foreground">{gt`Risk unavailable`}</span>;
  if (!level) return <span className="text-muted-foreground">{gt`Risk pending`}</span>;
  return (
    <Badge variant={level === "high" ? "error" : level === "medium" ? "warning" : "success"}>
      {level === "high" ? gt`High risk` : level === "medium" ? gt`Medium risk` : gt`Low risk`}
    </Badge>
  );
}

function Narrative({
  environmentId,
  input,
}: {
  environmentId: EnvironmentId;
  input: ReaderNarrativeInput;
}) {
  const gt = useGT();
  const allowed = useAtomValue(narrateProjection.permissionAtom(environmentId));
  const run = useAtomCommand(narrateProjection, { reportFailure: false });
  const [body, setBody] = useState<string | null>(null);

  const controllerRef = useRef<AbortController | null>(null);
  const start = useStableCallback(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    void run({ environmentId, input }, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setBody(result._tag === "Success" ? result.value : "");
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel the model request when its pinned report closes
  useEffect(() => {
    if (!allowed) return;
    start();
    return () => controllerRef.current?.abort();
  }, [allowed, start]);
  if (!allowed) return null;
  return (
    <aside className="space-y-1 border-l-2 border-border pl-3 text-sm wrap-anywhere">
      <h3 className="text-xs font-medium text-muted-foreground">{gt`AI summary`}</h3>
      {body === null
        ? gt`Preparing the architecture summary…`
        : body || (
            <div>
              {gt`The architecture summary is unavailable.`}{" "}
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setBody(null);
                  start();
                }}
              >{gt`Retry`}</Button>
            </div>
          )}
    </aside>
  );
}

function Review({
  environmentId,
  reference,
  detail,
  report,
  refresh,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetail;
  report: ReaderProjectionReport;
  refresh: () => void;
}) {
  const gt = useGT();
  const enabled = useAtomValue(pullRequestEnvironment.submitReview.permissionAtom(environmentId));
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [pending, setPending] = useState(false);
  const verdicts = detail.capabilities.review.verdicts.filter((v) =>
    detail.viewerPermissions.verdicts.includes(v),
  );
  if (!enabled || detail.state !== "open" || detail.headSha !== report.head || !verdicts.length)
    return null;
  const provider = sourceControlClients.get(detail.provider);
  return (
    <section className="space-y-2 border-t pt-3">
      <h3 className="text-sm font-medium">{gt`Submit review`}</h3>
      <PullRequestReviewForm
        active
        environmentId={environmentId}
        reference={reference}
        headSha={report.head}
        completionScope={pullRequestCompletionScope(detail, environmentId, reference)}
        term={changeRequestTermKind(provider.changeRequest)}
        verdicts={verdicts}
        requestChangesSummaryRequired={provider.reviewSummaryRequired("request-changes")}
        textareaRef={textareaRef}
        pending={pending}
        onPendingChange={setPending}
        onSubmitted={refresh}
        onRefused={refresh}
      />
    </section>
  );
}

function useComparison({ workspace, content }: Pick<ReaderReportProps, "workspace" | "content">) {
  const gt = useGT();
  const { projectId, threadRef } = workspace;
  const { environmentId } = threadRef;
  const reference =
    content.pr && content.repository
      ? { projectId, repository: content.repository, number: content.pr }
      : null;
  const detailQuery = useDetail(environmentId, reference);
  const detail = detailQuery.data;
  const [options, setOptions] = useProjectionOptions(environmentId, projectId);
  const merged = detail?.state === "merged";
  const head = reference ? (merged ? detail?.mergeCommitSha : detail?.headSha) : content.head;
  const base = detail
    ? merged
      ? ""
      : detail.baseBranch
    : content.base === content.head + "^"
      ? ""
      : content.base;
  const query = useEnvironmentQuery(
    head
      ? projectionReport({
          environmentId,
          input: { projectId, base, head, mergeBase: !!reference && !merged, ...options },
        })
      : null,
    useMessages(),
  );
  const report = query.data;
  const error =
    detailQuery.error ??
    query.error ??
    (detail && !head ? gt`The host did not return a commit for this review.` : null);
  return { report, detail, reference, error, setOptions, detailQuery, query };
}

export function ProjectionPreview(props: Pick<ReaderReportProps, "workspace" | "content">) {
  const gt = useGT();
  const { report, error } = useComparison(props);
  if (error) return <span>{gt`Open the review to retry the comparison.`}</span>;
  if (!report) return <span>{gt`Comparing architecture…`}</span>;
  const count = report.added.filter((edge) => edge.violatedRule).length;
  return (
    <span className="wrap-anywhere">
      {gt`Changed modules · ${{ modules: report.modules.length }}`}
      {" · "}
      {gt`New violations · ${{ count }}`}
      {" · "}
      {gt`Affected invariants · ${{ hits: report.invariants.length }}`}
      {report.files.length > 0 && (
        <span className="block font-mono">
          {report.files
            .slice(0, 3)
            .map((file) => file.path)
            .join(" · ")}
        </span>
      )}
    </span>
  );
}

export function ProjectionView({ workspace, content, open }: ReaderReportProps) {
  const gt = useGT();
  const { projectId, threadRef } = workspace;
  const { environmentId } = threadRef;
  const { report, detail, reference, error, setOptions, detailQuery, query } = useComparison({
    workspace,
    content,
  });
  if (error)
    return (
      <div className="space-y-2 p-4 text-sm wrap-anywhere">
        <p role="alert">{gt`Could not compare these versions.`}</p>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{gt`Show details`}</summary>
          {error}
        </details>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (reference) detailQuery.refresh();
            query.refresh();
          }}
        >{gt`Retry`}</Button>
      </div>
    );
  if (!report)
    return (
      <p
        role="status"
        className="p-4 text-sm text-muted-foreground"
      >{gt`Comparing architecture…`}</p>
    );
  const pinned = { projectId, base: report.base, head: report.head };
  const description = detail ? (detail.title + "\n" + detail.body).slice(0, 8000) : "";
  const label = detail
    ? "#" + detail.number + " · " + detail.title
    : content.base === content.head + "^"
      ? gt`Commit changes`
      : content.base + " → " + content.head;
  return (
    <article className="mx-auto min-w-0 max-w-5xl space-y-4 p-3 wrap-anywhere">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">{label}</h2>
        <code
          className="text-xs text-muted-foreground"
          aria-description={report.base + " → " + report.head}
        >
          {report.base.slice(0, 7)} → {report.head.slice(0, 7)}
        </code>
      </header>
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          open({
            kind: "atlas",
            view: "assurance",
            comparison: { kind: "pr-report", base: report.base, head: report.head },
          })
        }
      >
        {gt`Check verification coverage`}
      </Button>
      <ProjectionReportView
        report={report}
        onOptions={setOptions}
        onDiff={(path) => {
          const oldPath = report.files.find((f) => f.path === path)?.oldPath;
          useRightPanelStore.getState().openReaderSurface(threadRef, {
            kind: "reader",
            subkind: "projection-diff",
            tabMode: "preview",
            id: "reader:diff:" + JSON.stringify([projectId, report.base, report.head, path]),
            path,
            title: "Δ " + path.split("/").pop(),
            projectionDiff: { ...pinned, path, ...(oldPath ? { oldPath } : {}) },
          });
        }}
        onAsk={(path) => {
          const file = report.files.find((f) => f.path === path);
          const touches = (nodes: ReaderProjectionReport["invariants"]) =>
            nodes
              .filter((n) => !path || n.paths.includes(path))
              .slice(0, 10)
              .map((n) => n.id);
          askAboutProjection(workspace.draftTarget, path ?? label, {
            ...pinned,
            ...reference,
            ...(file
              ? { file }
              : { modules: report.modules.slice(0, 20), changedFiles: report.files.length }),
            invariants: touches(report.invariants),
            flows: touches(report.flows),
            dependencies: report.added
              .filter((e) => !path || e.paths.includes(path))
              .slice(0, 10)
              .map(({ from, to, violatedRule }) => ({
                from,
                to,
                ...(violatedRule ? { violatedRule } : {}),
              })),
          });
        }}
        narrative={
          detail && (
            <Narrative
              key={JSON.stringify([pinned, description])}
              environmentId={environmentId}
              input={{ ...pinned, description }}
            />
          )
        }
      />
      {reference && detail && (
        <Review
          key={report.head}
          environmentId={environmentId}
          reference={reference}
          detail={detail}
          report={report}
          refresh={detailQuery.refresh}
        />
      )}
    </article>
  );
}
