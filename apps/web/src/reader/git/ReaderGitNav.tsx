import { trimAsciiWhitespace } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { usePaginatedBranches } from "~/state/queries";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import type { ReaderNavigationProps } from "../readerContent";
import { ReaderPullRequests } from "./ReaderPullRequests";

export function ReaderGitNav(props: ReaderNavigationProps) {
  const { threadRef, projectId, workspaceRoot } = props.workspace;
  return (
    <GitWorkspace
      key={JSON.stringify([threadRef.environmentId, projectId, workspaceRoot])}
      {...props}
    />
  );
}

function GitWorkspace(props: ReaderNavigationProps) {
  const gt = useGT();
  const messages = useMessages();
  const {
    threadRef: { environmentId },
    workspaceRoot: cwd,
  } = props.workspace;
  const branches = usePaginatedBranches({ environmentId, cwd }, messages);
  const data = branches.data;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-2 pb-4 text-xs">
      {branches.error && (
        <p role="alert" className="p-1 wrap-anywhere text-destructive-foreground">
          {branches.error}
        </p>
      )}
      {!data?.isRepo && (
        <div className="flex items-center justify-between gap-2 p-1 text-muted-foreground">
          {data ? gt`Not a Git repository.` : branches.isPending && gt`Loading…`}
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Refresh branches`}
            onClick={branches.refresh}
          >
            <RefreshCwIcon />
          </Button>
        </div>
      )}
      {data?.isRepo && (
        <div
          className={cn(
            "grid items-start gap-5",
            props.maximized &&
              data.hasPrimaryRemote &&
              "lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-8",
          )}
        >
          {data.hasPrimaryRemote && (
            <section className="@container min-w-0">
              <h3 className="mb-2 px-1 text-sm font-semibold">{gt`Pull requests`}</h3>
              <ReaderPullRequests {...props} />
            </section>
          )}
          <LocalVersions {...props} branches={branches} />
        </div>
      )}
    </div>
  );
}

function LocalVersions({
  workspace,
  branches,
  maximized,
  open,
}: ReaderNavigationProps & { branches: ReturnType<typeof usePaginatedBranches> }) {
  const gt = useGT();
  const messages = useMessages();
  const {
    threadRef: { environmentId },
    workspaceRoot: cwd,
  } = workspace;
  const access = useFilesystemReadAccess(environmentId, messages);
  const current = branches.refs.find((branch) => branch.current)?.name ?? "HEAD";
  const baseline =
    branches.refs.find((branch) => branch.isDefault)?.name ??
    branches.refs.find((branch) => branch.name === "main" || branch.name === "master")?.name ??
    current;
  const [base, setBase] = useState<string | null>(null);
  const [head, setHead] = useState<string | null>(null);
  const fromRevision = base ?? (baseline === current ? "HEAD^" : baseline);
  const toRevision = head ?? current;
  const from = trimAsciiWhitespace(fromRevision);
  const to = trimAsciiWhitespace(toRevision);
  const canCompare = from.length > 0 && to.length > 0 && from !== to;
  const choices = useId();
  const history = useEnvironmentQuery(
    access.canReadFiles ? reviewEnvironment.branchCommits({ environmentId, input: { cwd } }) : null,
    messages,
  );
  // The branch RPC lists merge-base..HEAD, which is empty on a local default branch.
  const recent = useEnvironmentQuery(
    history.data?.commits.length === 0
      ? reviewEnvironment.branchCommits({ environmentId, input: { cwd, baseRef: "HEAD~10" } })
      : null,
    messages,
  );
  const latest = useEnvironmentQuery(
    recent.error
      ? reviewEnvironment.branchCommits({ environmentId, input: { cwd, baseRef: "HEAD^" } })
      : null,
    messages,
  );
  const commits = (latest.data ?? recent.data ?? history.data)?.commits.slice(0, 10) ?? [];
  const compare = (base: string, head: string) => open({ kind: "pr-report", base, head });
  return (
    <div className="@container min-w-0">
      <div className="grid items-start gap-4 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @3xl:gap-x-8">
        <section className="min-w-0">
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (canCompare) compare(from, to);
            }}
          >
            <h3 className="px-1 text-sm font-semibold">{gt`Compare versions`}</h3>
            {!branches.data?.hasPrimaryRemote && (
              <p className="px-1 leading-relaxed text-muted-foreground">{gt`No remote configured. You can compare local versions.`}</p>
            )}
            <label className="grid min-w-0 gap-1 text-muted-foreground">
              {gt`Base revision`}
              <Input
                size="compact"
                font="mono"
                list={choices}
                value={fromRevision}
                onValueChange={setBase}
              />
            </label>
            <label className="grid min-w-0 gap-1 text-muted-foreground">
              {gt`Head revision`}
              <Input
                size="compact"
                font="mono"
                list={choices}
                value={toRevision}
                onValueChange={setHead}
              />
            </label>
            <Button type="submit" variant="outline" size="compact" disabled={!canCompare}>
              {gt`Compare`}
            </Button>
            <datalist id={choices}>
              {branches.refs.map((branch) => (
                <option key={branch.name} value={branch.name} />
              ))}
              {commits.map((commit) => (
                <option key={commit.sha} value={commit.sha}>
                  {commit.subject}
                </option>
              ))}
            </datalist>
          </form>
        </section>
        <section className="min-w-0 border-t border-border pt-2">
          <h3 className="flex items-center justify-between px-1 py-1 font-semibold">
            {gt`Branches`}
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Refresh branches`}
              onClick={branches.refresh}
            >
              <RefreshCwIcon />
            </Button>
          </h3>
          <div className="max-h-52 overflow-y-auto">
            {branches.refs.map((branch) => {
              const branchBase =
                branch.name !== baseline ? baseline : branch.name !== current ? current : "HEAD^";
              return (
                <SharedTooltipTrigger
                  key={branch.name}
                  label={`${branchBase} → ${branch.name}`}
                  render={
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-md px-1.5 py-2 text-left hover:bg-accent"
                      onClick={() => compare(branchBase, branch.name)}
                    />
                  }
                >
                  <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{branch.name}</span>
                  {branch.current && (
                    <span className="ml-auto shrink-0 text-muted-foreground">{gt`Current`}</span>
                  )}
                </SharedTooltipTrigger>
              );
            })}
            {branches.refs.length === 0 && (
              <p className="p-1 text-muted-foreground">{gt`No branches`}</p>
            )}
            {branches.data?.nextCursor != null && (
              <Button
                size="xs"
                variant="ghost"
                disabled={branches.isFetchingNextPage}
                onClick={branches.loadNext}
              >{gt`Load more branches`}</Button>
            )}
          </div>
        </section>
        <details
          open={maximized || !branches.data?.hasPrimaryRemote}
          className="group/commits min-w-0 border-t border-border pt-2 @3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1 @3xl:border-t-0 @3xl:pt-0"
        >
          <summary className="flex cursor-pointer list-none items-center gap-1 px-1 py-2 font-semibold hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-3.5 text-muted-foreground group-open/commits:rotate-90" />
            {gt`Recent commits`}
          </summary>

          {commits.map((commit) => (
            <button
              key={commit.sha}
              type="button"
              className="flex w-full items-center gap-2 rounded-md px-1.5 py-2 text-left hover:bg-accent"
              onClick={() => compare(`${commit.sha}^`, commit.sha)}
            >
              <GitCommitHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="line-clamp-2 min-w-0 wrap-anywhere">{commit.subject}</span>
              <code className="ml-auto shrink-0 text-muted-foreground">
                {commit.sha.slice(0, 7)}
              </code>
            </button>
          ))}
          {commits.length === 0 && (
            <p className="p-1 text-muted-foreground">
              {access.isPending || history.isPending || recent.isPending || latest.isPending
                ? gt`Loading…`
                : (access.error ??
                  history.error ??
                  (!access.canReadFiles
                    ? gt`This connection cannot read local diffs.`
                    : gt`No commits to compare.`))}
            </p>
          )}
          <div className="flex justify-end">
            {access.canReadFiles && (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Refresh commits`}
                onClick={() => {
                  history.refresh();
                  if (recent.data || recent.error) recent.refresh();
                  if (latest.data || latest.error) latest.refresh();
                }}
              >
                <RefreshCwIcon />
              </Button>
            )}
          </div>
        </details>
      </div>
    </div>
  );
}
