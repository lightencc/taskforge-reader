import type {
  ReaderProjectionReport as ProjectionReport,
  ReaderRiskWeights as RiskWeights,
} from "@t3tools/contracts";
import { msg, part, plural, useGT, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";

import { PullRequestDiffStat } from "~/components/pullRequest/pullRequestPresentation";
import { Badge } from "~/components/ui/badge";
import { Button, InlineButton } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";

type Props = {
  report: ProjectionReport;
  onOptions: (options: { ranking: boolean; weights: RiskWeights }) => void;
  onDiff: (path: string) => void;
  onAsk: (path?: string) => void;
  narrative: ReactNode;
};

const factors = [
  ["invariant", msg("Invariant touched")],
  ["violation", msg("New dependency violation")],
  ["hotspot", msg("Historical hotspot")],
  ["churn", msg("Lines changed")],
  ["missingTests", msg("No test changes")],
] as const;

function Batch<T>({
  items,
  size,
  children,
}: {
  items: readonly T[];
  size: number;
  children: (item: T, index: number) => ReactNode;
}) {
  const gt = useGT();
  const [limit, setLimit] = useState(size);
  return (
    <>
      {items.slice(0, limit).map(children)}
      {items.length > limit && (
        <div className="col-span-full py-1">
          <InlineButton tone="muted" onClick={() => setLimit(limit + size)}>
            {gt`Show more`} · {limit}/{items.length}
          </InlineButton>
        </div>
      )}
    </>
  );
}

function FileCount({ count }: { count: number }) {
  const gt = useGT();
  return gt`${plural({ count }, { one: part`${{ count }} file`, other: part`${{ count }} files` })}`;
}

function WeightEditor({
  weights,
  onOptions,
}: {
  weights: RiskWeights;
  onOptions: Props["onOptions"];
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{gt`Adjust risk weights`}</summary>
      <p className="mt-1 text-muted-foreground">{gt`Higher weights give a factor more influence. Set it to zero to ignore it.`}</p>
      <form
        className="mt-2 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const next = { ...weights };
          for (const [key] of factors) next[key] = Number(data.get(key));
          onOptions({ ranking: true, weights: next });
        }}
      >
        {factors.map(([key, label]) => (
          <label key={key} className="grid w-36 max-w-full gap-1">
            {m(label)}
            <Input
              key={weights[key]}
              name={key}
              size="compact"
              type="number"
              min={0}
              max={1000}
              step="any"
              required
              defaultValue={weights[key]}
            />
          </label>
        ))}
        <Button type="submit" size="compact" variant="outline">{gt`Apply weights`}</Button>
      </form>
    </details>
  );
}

function FileReview({ report, onDiff, onAsk, onOptions }: Omit<Props, "narrative">) {
  const gt = useGT();
  const m = useMessages();
  const [reviewed, setReviewed] = useState<ReadonlySet<string>>(new Set());
  const ranking = report.level !== null;
  const nextFile = report.files.find((file) => !reviewed.has(file.path));
  return (
    <section className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{ranking ? gt`Files by risk` : gt`Changed files`}</h3>
        <span className="text-muted-foreground tabular-nums">
          {gt`${{ reviewed: reviewed.size }} of ${{ total: report.files.length }} reviewed`}
        </span>
      </div>
      {ranking && <WeightEditor weights={report.weights} onOptions={onOptions} />}
      <div className="divide-y divide-border/60 border-t">
        <Batch items={report.files} size={20}>
          {({ path, oldPath, module, additions, deletions, score, factors: points }, index) => (
            <div role="group" aria-label={path} className="space-y-1.5 py-2.5" key={path}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                {ranking && <span className="font-mono text-muted-foreground">#{index + 1}</span>}
                <div className="min-w-0 flex-1 basis-36 font-mono wrap-anywhere">
                  {oldPath && <span className="text-muted-foreground">{oldPath} → </span>}
                  {path}
                </div>
                <PullRequestDiffStat additions={additions} deletions={deletions} />
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="me-auto min-w-0 text-muted-foreground wrap-anywhere">
                  {module}
                </span>
                <Button
                  variant={path === nextFile?.path ? "default" : "outline"}
                  size="xs"
                  onClick={() => onDiff(path)}
                >{gt`View diff`}</Button>
                {ranking && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => onAsk(path)}
                  >{gt`Ask AI`}</Button>
                )}
                <label className="flex cursor-pointer items-center gap-1.5">
                  <Checkbox
                    checked={reviewed.has(path)}
                    onCheckedChange={(checked) => {
                      const next = new Set(reviewed);
                      if (checked) next.add(path);
                      else next.delete(path);
                      setReviewed(next);
                    }}
                  />
                  {gt`Reviewed`}
                </label>
              </div>
              {ranking && score !== null && points && (
                <details>
                  <summary className="cursor-pointer font-medium tabular-nums hover:underline">
                    {gt`Risk score ${{ score: Number(score.toFixed(2)) }}`}
                  </summary>
                  <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                    {factors.map(([key, label]) => (
                      <div key={key} className="flex items-baseline gap-1">
                        <dt>{m(label)}</dt>
                        <dd className="font-mono text-foreground">
                          {Number(points[key].toFixed(2))}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </div>
          )}
        </Batch>
      </div>
    </section>
  );
}

export function ProjectionReportView({ report, onOptions, onDiff, onAsk, narrative }: Props) {
  const gt = useGT();
  const { files, level, modules, added, removed, invariants, flows, weights } = report;
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  const peak = modules.reduce((max, item) => Math.max(max, item.additions + item.deletions), 1);
  const changed = new Map(files.map((file) => [file.path, file.path]));
  for (const file of files) {
    if (file.oldPath && !changed.has(file.oldPath)) changed.set(file.oldPath, file.path);
  }

  function paths(sources: readonly string[]) {
    return (
      <div className="font-mono text-muted-foreground wrap-anywhere [--inline-button-text-align:left] [--inline-button-white-space:normal]">
        <Batch items={sources} size={3}>
          {(source) => {
            const path = changed.get(source);
            return (
              <div key={source}>
                {path ? (
                  <InlineButton tone="muted" onClick={() => onDiff(path)}>
                    {source}
                  </InlineButton>
                ) : (
                  source
                )}
              </div>
            );
          }}
        </Batch>
      </div>
    );
  }

  function dependencies(title: string, edges: ProjectionReport["added"]) {
    if (!edges.length) return null;
    return (
      <section className="min-w-0 space-y-2">
        <h3 className="font-medium">
          {title} · {edges.length}
        </h3>
        <Batch items={edges} size={5}>
          {({ from, to, paths: sources, confidence, violatedRule }) => (
            <div key={JSON.stringify([from, to])} className="space-y-0.5 wrap-anywhere">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-mono">
                  {from} → {to}
                </span>
                <span className="text-muted-foreground">
                  {confidence === "authoritative"
                    ? gt`Declared dependency`
                    : confidence === "heuristic"
                      ? gt`Inferred from imports`
                      : gt`Inferred from directory`}
                </span>
              </div>
              {violatedRule && (
                <div className="font-medium text-destructive-foreground">
                  <Badge variant="error">{gt`Rule violation`}</Badge> {violatedRule}
                </div>
              )}
              {paths(sources)}
            </div>
          )}
        </Batch>
      </section>
    );
  }

  function hits(title: string, items: ProjectionReport["invariants"]) {
    if (!items.length) return null;
    return (
      <section className="min-w-0 space-y-2">
        <h3 className="font-medium">
          {title} · {items.length}
        </h3>
        <Batch items={items} size={5}>
          {(item) => (
            <div key={item.id} className="wrap-anywhere">
              {item.title}
              {paths(item.paths)}
            </div>
          )}
        </Batch>
      </section>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        {level && (
          <Badge variant={level === "high" ? "error" : level === "medium" ? "warning" : "success"}>
            {level === "high" ? gt`High risk` : level === "medium" ? gt`Medium risk` : gt`Low risk`}
          </Badge>
        )}
        <FileCount count={files.length} />
        <PullRequestDiffStat additions={additions} deletions={deletions} />
        <label className="ms-auto flex cursor-pointer items-center gap-2">
          <Switch
            size="sm"
            checked={level !== null}
            onCheckedChange={(ranking) => onOptions({ ranking, weights })}
          />
          {gt`Risk analysis`}
        </label>
        {level && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => onAsk()}
          >{gt`Ask about changes`}</Button>
        )}
      </div>
      {level && narrative}
      {report.warnings.length > 0 && (
        <details className="space-y-1 text-xs wrap-anywhere">
          <summary className="cursor-pointer text-warning-foreground">
            {gt`Some changes could not be fully analyzed`} · {report.warnings.length}
          </summary>
          <Batch items={report.warnings} size={3}>
            {(warning, index) => (
              <p className="text-muted-foreground" key={index}>
                {warning}
              </p>
            )}
          </Batch>
        </details>
      )}
      {modules.length > 0 && (
        <section className="space-y-2 text-xs">
          <h3 className="font-medium">
            {gt`Changes by module`} · {modules.length}
          </h3>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,12rem),1fr))] gap-2">
            <Batch items={modules} size={8}>
              {(item) => (
                <div
                  key={item.id}
                  className="relative overflow-hidden rounded-md border border-border/60 px-2.5 py-2"
                >
                  <div
                    aria-hidden
                    className="absolute inset-0 bg-info"
                    style={{ opacity: 0.03 + (0.2 * (item.additions + item.deletions)) / peak }}
                  />
                  <div className="relative font-mono wrap-anywhere">{item.id}</div>
                  <div className="relative mt-1 flex flex-wrap justify-between gap-x-2 text-muted-foreground">
                    <FileCount count={item.files} />
                    <PullRequestDiffStat additions={item.additions} deletions={item.deletions} />
                  </div>
                </div>
              )}
            </Batch>
          </div>
        </section>
      )}
      {added.length + removed.length + invariants.length + flows.length > 0 ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))] gap-4 text-xs">
          {dependencies(
            gt`Added dependencies`,
            added.toSorted((a, b) => Number(!!b.violatedRule) - Number(!!a.violatedRule)),
          )}
          {dependencies(gt`Removed dependencies`, removed)}
          {hits(gt`Affected invariants`, invariants)}
          {hits(gt`Affected flows`, flows)}
        </div>
      ) : files.length > 0 && !report.warnings.length ? (
        <p className="text-xs text-muted-foreground">{gt`No changes to dependencies, invariants or flows were detected.`}</p>
      ) : null}
      {files.length > 0 ? (
        <FileReview
          key={JSON.stringify([report.base, report.head])}
          report={report}
          onOptions={onOptions}
          onDiff={onDiff}
          onAsk={onAsk}
        />
      ) : (
        <p className="text-sm text-muted-foreground">{gt`No files changed between these versions.`}</p>
      )}
    </>
  );
}
