import { ProjectionRiskBadge } from "../ProjectionView";
import type { PullRequestInvolvement, PullRequestListCursors } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { ArrowDownWideNarrowIcon, CircleDashedIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import {
  mergePullRequestDiffStats,
  pullRequestDiffStatKey,
  pullRequestStatsBatches,
  rankPullRequestsByMergeReadiness,
  readPullRequestDiffStat,
} from "~/components/pullRequest/pullRequestList.logic";
import {
  pullRequestChecksStatePresentation,
  PullRequestDiffStat,
  PullRequestReviewDecisionGlyph,
} from "~/components/pullRequest/pullRequestPresentation";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { usePullRequestList, usePullRequestListStats } from "~/state/pullRequests";
import { useDebouncedValue } from "~/state/queries";
import type { ReaderNavigationProps } from "../readerContent";

export function ReaderPullRequests(props: ReaderNavigationProps) {
  const gt = useGT();
  const [group, setGroup] = useState<PullRequestInvolvement>("all");
  const [filter, setFilter] = useState("");
  const query = useDebouncedValue(filter.trim(), 250);
  const [byReadiness, setByReadiness] = useState(false);
  const groups = {
    reviewing: gt`Review requested`,
    authored: gt`Authored by me`,
    all: gt`All open`,
  };
  const sort = byReadiness ? gt`Merge readiness` : gt`Recently updated`;
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <Select<PullRequestInvolvement>
          value={group}
          items={groups}
          onValueChange={(value) => {
            if (value) setGroup(value);
          }}
        >
          <SelectTrigger variant="ghost" size="compact" aria-label={gt`Filter pull requests`}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {Object.entries(groups).map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button
          variant="ghost-muted"
          size={props.maximized ? "compact" : "icon-xs"}
          title={sort}
          aria-pressed={byReadiness}
          aria-label={gt`Sort this page by merge readiness`}
          onClick={() => setByReadiness(!byReadiness)}
        >
          <ArrowDownWideNarrowIcon />
          {props.maximized && sort}
        </Button>
        <div className="order-first min-w-0 basis-full @lg:order-last @lg:flex-1">
          <Input
            size="compact"
            type="search"
            placeholder={gt`Search pull requests`}
            aria-label={gt`Search pull requests`}
            value={filter}
            maxLength={200}
            onValueChange={setFilter}
          />
        </div>
      </div>
      <PullRequestPage
        key={JSON.stringify([group, query])}
        {...props}
        involvement={group}
        query={query}
        byReadiness={byReadiness}
      />
    </>
  );
}

function PullRequestPage({
  workspace,
  open,
  maximized,
  involvement,
  query,
  byReadiness,
}: ReaderNavigationProps & {
  involvement: PullRequestInvolvement;
  query: string;
  byReadiness: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const {
    projectId,
    threadRef: { environmentId },
  } = workspace;
  const [pages, setPages] = useState<PullRequestListCursors[]>([]);
  const list = usePullRequestList([
    {
      environmentId,
      input: {
        projectId,
        state: "open",
        involvement,
        limit: maximized ? 25 : 6,
        ...(query ? { query } : {}),
        cursors: pages.at(-1),
      },
    },
  ]);
  const entries = list.data?.entries ?? [];
  const missing = new Map(
    entries
      .filter((entry) => !entry.additions && !entry.deletions)
      .map((entry) => [pullRequestDiffStatKey(entry), entry]),
  );
  const stats = usePullRequestListStats(
    maximized ? pullRequestStatsBatches(missing, new Set(missing.keys())) : [],
  );
  const counts = mergePullRequestDiffStats(new Map(), stats.stats ?? []);
  const rows = entries.map((entry) => ({ ...entry, ...readPullRequestDiffStat(counts, entry) }));
  const error =
    list.error?.message ??
    list.data?.errors[0]?.message ??
    list.data?.providers.find((provider) => !provider.configured)?.detail;
  const next = list.data?.nextCursors[environmentId];
  return (
    <>
      {error && (
        <p role="alert" className="p-1 wrap-anywhere text-muted-foreground">
          {error}
        </p>
      )}
      {!error && !entries.length && (
        <p className="px-1 py-3 text-muted-foreground">
          {list.isPending ? gt`Loading…` : gt`No matching pull requests.`}
        </p>
      )}
      {(byReadiness ? rankPullRequestsByMergeReadiness(rows) : rows).map((entry) => {
        const status = entry.checksState
          ? pullRequestChecksStatePresentation(entry.checksState, messages)
          : {
              Icon: CircleDashedIcon,
              label: gt`No checks reported`,
              toneClassName: "text-muted-foreground",
            };
        return (
          <button
            key={entry.url}
            type="button"
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-1.5 py-2.5 text-left hover:bg-accent",
              maximized && "flex-wrap border-b border-border/60 py-3",
            )}
            onClick={() =>
              open({
                kind: "pr-report",
                pr: entry.number,
                repository: entry.repository,
                base: entry.baseBranch,
                head: entry.headBranch,
              })
            }
          >
            <span className={cn("min-w-0 flex-1", maximized && "basis-full @lg:basis-48")}>
              <span
                className={cn("line-clamp-2 font-medium wrap-anywhere", maximized && "text-sm")}
              >
                {entry.title}
              </span>
              <span className="mt-1 block truncate text-muted-foreground">
                #{entry.number} · {entry.author?.login ?? gt`Unknown author`}
                {maximized && ` · ${entry.headBranch} → ${entry.baseBranch}`}
              </span>
            </span>
            {maximized && (
              <>
                <PullRequestDiffStat additions={entry.additions} deletions={entry.deletions} />
                {entry.reviewDecision && (
                  <PullRequestReviewDecisionGlyph decision={entry.reviewDecision} />
                )}
                <ProjectionRiskBadge
                  environmentId={environmentId}
                  reference={{ projectId, repository: entry.repository, number: entry.number }}
                />
              </>
            )}
            <SharedTooltipTrigger label={status.label} render={<span className="shrink-0" />}>
              <status.Icon
                role="img"
                aria-label={status.label}
                className={cn("size-3.5 shrink-0", status.toneClassName)}
              />
            </SharedTooltipTrigger>
          </button>
        );
      })}
      <div className="flex items-center justify-end gap-1">
        {pages.length > 0 && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setPages(pages.slice(0, -1))}
          >{gt`Previous`}</Button>
        )}
        {next && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setPages([...pages, next])}
          >{gt`Next`}</Button>
        )}
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt`Refresh pull requests`}
          onClick={() => {
            list.refresh();
            stats.refresh();
          }}
        >
          <RefreshCwIcon />
        </Button>
      </div>
    </>
  );
}
