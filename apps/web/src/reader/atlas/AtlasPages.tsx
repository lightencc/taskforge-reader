import {
  type ReaderAtlas,
  type ReaderAtlasRef,
  type ReaderContentRef,
  type ReaderMemory,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowDownRightIcon,
  ArrowRightIcon,
  BookOpenIcon,
  GitCommitHorizontalIcon,
  LayersIcon,
  RouteIcon,
  ArrowUpRightIcon,
  CheckIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import type { ReaderWorkspace } from "../readerContent";
import { searchSources } from "./atlasSearch";
export { Explore, SourceView } from "./Explore";

type Source = ReaderAtlas["sources"][number];
type Module = ReaderAtlas["modules"][number];
export interface Page {
  workspace: ReaderWorkspace;
  atlas: ReaderAtlas;
  navigate: (next: ReaderAtlasRef) => void;
  open: (next: ReaderContentRef) => void;
  onSource: (path: string) => void;
  onAsk: (text: string) => void;
  focus: string | undefined;
  scope: string;
  memories: readonly ReaderMemory[];
  save: (title: string, body: string, kind?: ReaderMemory["kind"], path?: string) => boolean;
}

export function SourceList({
  files,
  onSource,
  limit = 7,
}: {
  files: readonly Source[];
  onSource: Page["onSource"];
  limit?: number;
}) {
  const gt = useGT();
  const [count, more] = useState(limit);
  return (
    <div className="divide-y divide-border/60">
      {files.slice(0, count).map((s) => (
        <button
          type="button"
          className="group flex w-full items-center gap-2 py-3 text-left hover:text-primary"
          key={s.path}
          onClick={() => onSource(s.path)}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="font-medium">{s.title || s.path}</div>
            <div className="truncate text-xs text-muted-foreground">
              {s.path} · L{s.line}
            </div>
            {s.summary && s.summary !== s.title && (
              <p className="line-clamp-2 text-sm text-muted-foreground">{s.summary}</p>
            )}
          </div>
          <ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
        </button>
      ))}
      {files.length > count && (
        <div className="pt-2">
          <Button size="sm" variant="ghost" onClick={() => more(count + 20)}>
            {gt`More files`} · {files.length - count}
          </Button>
        </div>
      )}
    </div>
  );
}

const style = {
  interface: "border-sky-500/40 bg-sky-500/5",
  service: "border-teal-500/40 bg-teal-500/5",
  domain: "border-violet-500/40 bg-violet-500/5",
  storage: "border-amber-500/40 bg-amber-500/5",
  integration: "border-rose-500/40 bg-rose-500/5",
  other: "border-border bg-muted/20",
};
function ModuleLink({ module, navigate }: { module: Module; navigate: Page["navigate"] }) {
  return (
    <button
      type="button"
      aria-label={module.id}
      className="group inline-flex max-w-full items-center gap-2 rounded-lg border border-border/70 bg-background/85 px-2.5 py-1.5 text-left text-sm font-medium shadow-xs hover:border-primary/60 hover:text-primary"
      onClick={() => navigate({ kind: "atlas", view: "module", focus: module.id })}
    >
      <span className="truncate">{module.title}</span>
      <span className="font-mono text-xs text-muted-foreground">{module.files}</span>
      <ArrowRightIcon className="size-3 text-muted-foreground group-hover:text-primary" />
    </button>
  );
}

function Layer({
  modules,
  title,
  navigate,
}: {
  modules: readonly Module[];
  title: string;
  navigate: Page["navigate"];
}) {
  const gt = useGT();
  const [expanded, expand] = useState(false);
  const first = modules[0];
  if (!first) return null;
  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-r-xl border-l-2 px-4 py-3 @md:flex-row @md:items-center",
        style[first.layer],
      )}
    >
      <h3 className="w-32 shrink-0 font-medium">{title}</h3>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {modules.slice(0, expanded ? modules.length : 5).map((module) => (
          <ModuleLink key={module.id} module={module} navigate={navigate} />
        ))}
        {modules.length > 5 && (
          <Button variant="ghost" size="xs" onClick={() => expand(!expanded)}>
            {expanded ? gt`Show less` : "+" + (modules.length - 5)}
          </Button>
        )}
      </div>
    </div>
  );
}

export function Overview({
  atlas,
  navigate,
  last,
  memories,
  seen,
  acknowledge,
  onSource,
  open,
}: Page & { last: ReaderAtlasRef | null; seen: string; acknowledge: () => void }) {
  const gt = useGT();
  const layers = {
    interface: gt`Interface & API`,
    service: gt`Application services`,
    domain: gt`Domain model`,
    storage: gt`Persistence`,
    integration: gt`Integrations`,
    other: gt`Other modules`,
  };
  const decisions = atlas.sources.filter((s) => s.kind === "decision");
  const docs = atlas.sources.filter((s) => s.kind === "document");
  const sources = atlas.sources.filter((s) => s.kind === "source");
  const active = new Set(sources.map((s) => s.module));
  const modules = atlas.modules.filter((m) => active.has(m.id));
  const entry =
    decisions.find((s) => !/(supersed|replaced|废弃|已取代|已替代)/i.test(s.summary)) ??
    docs.find((s) => s.path.toLowerCase().startsWith("readme")) ??
    sources[0];
  const resume =
    last?.focus &&
    (last.view === "module"
      ? modules.find((m) => m.id === last.focus)?.title
      : atlas.sources.find((s) => s.path === last.focus)?.title);
  const recent = atlas.history.flatMap((period) => period.changes);
  const changes = recent.filter((c) => memories.some((m) => m.path && c.paths.includes(m.path)));
  const tip = recent.find((c) => c.sha === atlas.head) ?? recent[0];
  return (
    <>
      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-mono">{atlas.branch}</span>· <code>{atlas.head.slice(0, 8)}</code> ·{" "}
          {gt`Committed snapshot`}
        </div>
        <h1 className="text-2xl font-semibold tracking-tight @xl:text-3xl">{atlas.project}</h1>
        {atlas.overview && (
          <p className="max-w-3xl text-base leading-7 text-foreground/85">{atlas.overview}</p>
        )}
        <div className="flex flex-wrap gap-1.5">
          {atlas.stack.slice(0, 8).map((name) => (
            <span
              key={name}
              className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground"
            >
              {name}
            </span>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {resume && last ? (
            <Button onClick={() => navigate(last)}>
              <RouteIcon />
              {gt`Continue reading`}
              <span className="max-w-56 truncate">· {resume}</span>
            </Button>
          ) : entry ? (
            <Button onClick={() => onSource(entry.path)}>
              <BookOpenIcon />
              {gt`Start here`}
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => navigate({ kind: "atlas", view: "explore" })}>
            {gt`Trace a feature`}
            <ArrowRightIcon />
          </Button>
        </div>
        {entry && !resume && (
          <p className="text-xs text-muted-foreground">
            {gt`Suggested first stop`} · {entry.title}
          </p>
        )}
      </header>
      {tip && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-border/70 py-2 text-xs">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-primary"
            onClick={() => navigate({ kind: "atlas", view: "timeline" })}
          >
            <GitCommitHorizontalIcon className="size-4 shrink-0" />
            <strong className="shrink-0 font-medium">
              {seen && seen !== atlas.head ? gt`New revision` : gt`Latest change`}
            </strong>
            <span className="truncate text-muted-foreground">{tip.subject}</span>
          </button>
          {changes.length > 0 && (
            <span>
              {gt`Related to your notes`} · {changes.length}
            </span>
          )}
          {seen && seen !== atlas.head && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => open({ kind: "pr-report", base: seen, head: atlas.head })}
            >{gt`Since last review`}</Button>
          )}
          {seen !== atlas.head && (
            <Button size="xs" variant="ghost" onClick={acknowledge}>
              <CheckIcon />
              {gt`Mark as read`}
            </Button>
          )}
        </div>
      )}
      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <LayersIcon className="size-5" />
            {gt`System layers`}
          </h2>
          <span className="text-xs text-muted-foreground">
            {gt`Map sample`} · {atlas.sources.length} / {atlas.totalFiles} · {gt`Commits`}{" "}
            {atlas.commits}
          </span>
        </div>
        <div className="space-y-1.5">
          {Object.entries(layers).map(([key, title]) => (
            <Layer
              key={key}
              title={title}
              modules={modules.filter((m) => m.layer === key)}
              navigate={navigate}
            />
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          {modules.length
            ? gt`Layers are inferred from directories. Choose a module to inspect imports, source and tests. Counts refer to indexed files.`
            : gt`No source modules were indexed. Start with the documents or Git history.`}
        </p>
      </section>
      {decisions.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold">
            {gt`Design decisions`} · {decisions.length}
          </h2>
          <SourceList files={decisions} onSource={onSource} limit={3} />
        </section>
      )}
      {docs.length > 0 && (
        <section>
          <h2 className="text-lg font-semibold">{gt`Repository guides`}</h2>
          <SourceList files={docs} onSource={onSource} limit={3} />
        </section>
      )}
    </>
  );
}

export function ModuleView({ atlas, navigate, focus, onSource, onAsk }: Page) {
  const gt = useGT();
  const selected = atlas.modules.find((m) => m.id === focus);
  const [query, setQuery] = useState("");
  if (!selected) return <p>{gt`This module is not in the current snapshot.`}</p>;
  const files = atlas.sources.filter((s) => s.module === selected.id);
  const incoming = atlas.modules.filter((m) => m.imports.includes(selected.id));
  const outgoing = atlas.modules.filter((m) => selected.imports.includes(m.id));
  const relations = [
    { title: gt`Imported by`, list: incoming },
    { title: gt`Imports`, list: outgoing },
  ];
  const tests = atlas.sources.filter(
    (s) => s.kind === "test" && s.imports.some((path) => files.some((f) => f.path === path)),
  );
  const docs = searchSources(
    atlas.sources.filter((s) => s.kind === "decision" || s.kind === "document"),
    selected.title,
  ).slice(0, 3);
  return (
    <>
      <div className="space-y-2">
        <p className="font-mono text-xs text-muted-foreground">{selected.id}</p>
        <h1 className="text-2xl font-semibold">{selected.title}</h1>
        {docs[0] && (
          <button
            type="button"
            className="block text-left text-sm text-muted-foreground hover:text-primary"
            onClick={() => onSource(docs[0]!.path)}
          >
            {gt`Potential design context`} · {docs[0].title}
          </button>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            onAsk(
              gt`Explain the role and design trade-offs of ${{ module: selected.id }} using source and decisions at ${{ revision: atlas.head }}. Distinguish evidence from inference.`,
            )
          }
        >{gt`Discuss this module`}</Button>
      </div>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{gt`Dependency path`}</h2>
        {relations.map(({ title, list }, i) => (
          <div className="space-y-3" key={title}>
            {i === 1 && (
              <div className="flex items-center gap-2 border-y border-border py-3 text-base font-medium text-primary">
                <ArrowDownRightIcon className="size-4" />
                {selected.id}
              </div>
            )}
            <h3 className="text-xs text-muted-foreground">{title}</h3>
            <div className="flex flex-wrap gap-1.5">
              {list.length ? (
                list.map((module) => (
                  <ModuleLink key={module.id} module={module} navigate={navigate} />
                ))
              ) : (
                <span className="text-sm text-muted-foreground">{gt`No direct import found in this sample.`}</span>
              )}
            </div>
          </div>
        ))}
      </section>
      {docs.length > 0 && (
        <section>
          <h2 className="font-semibold">{gt`Related design documents`}</h2>
          <SourceList files={docs} onSource={onSource} />
        </section>
      )}
      <section className="space-y-2">
        <h2 className="text-lg font-semibold">
          {gt`Implementation files`} · {files.length}
        </h2>
        <Input
          value={query}
          placeholder={gt`Find a file or symbol`}
          onChange={(e) => setQuery(e.target.value)}
        />
        <SourceList
          key={query}
          onSource={onSource}
          files={query.trim() ? searchSources(files, query) : files}
        />
      </section>
      {tests.length > 0 && (
        <section>
          <h2 className="font-semibold">{gt`Tests importing this module`}</h2>
          <SourceList files={tests} onSource={onSource} />
        </section>
      )}
    </>
  );
}

export function Timeline({ atlas, onSource, open, onAsk }: Page) {
  const gt = useGT();
  const [active, select] = useState(atlas.history[0]?.period);
  const period = atlas.history.find((p) => p.period === active);
  const maximum = Math.max(1, ...atlas.history.map((p) => p.count));
  const paths = new Set(period?.changes.flatMap((c) => c.paths));
  const documents = atlas.sources.filter(
    (s) => paths.has(s.path) && (s.kind === "decision" || s.kind === "document"),
  );
  const modules = [
    ...new Set(
      atlas.sources.filter((s) => s.kind === "source" && paths.has(s.path)).map((s) => s.module),
    ),
  ];
  return (
    <>
      <header>
        <h1 className="text-2xl font-semibold">{gt`How the project evolved`}</h1>
        <p className="mt-2 text-muted-foreground">
          {gt`Commits`} · {atlas.commits} ·{" "}
          {gt`Choose a month to inspect selected commits. File links open the current map.`}
        </p>
        {atlas.shallow && <p>{gt`This clone only includes part of the history.`}</p>}
      </header>
      <div className="flex items-end gap-2 overflow-x-auto pb-2">
        {atlas.history.toReversed().map((p) => (
          <button
            key={p.period}
            type="button"
            aria-pressed={p.period === active}
            className="group flex min-w-16 flex-1 flex-col items-center gap-1.5 text-xs"
            onClick={() => select(p.period)}
          >
            <span className="font-mono">{p.count}</span>
            <span
              className={cn(
                "w-full max-w-20 rounded-t-md transition-colors group-hover:bg-primary/75",
                p.period === active ? "bg-primary" : "bg-primary/25",
              )}
              style={{ height: Math.max(4, (p.count * 98) / maximum) }}
            />
            <span
              className={p.period === active ? "font-medium text-primary" : "text-muted-foreground"}
            >
              {p.period}
            </span>
          </button>
        ))}
      </div>
      {period && (
        <section className="space-y-1">
          <h2 className="mb-4 text-lg font-semibold">
            {period.period} · {gt`Selected changes`}
          </h2>
          <div className="mb-5 space-y-2">
            {modules.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {gt`Modules in these changes`} · {modules.slice(0, 6).join(" · ")}
              </p>
            )}
            {documents.slice(0, 2).map((doc) => (
              <button
                type="button"
                key={doc.path}
                className="block text-left text-primary"
                onClick={() => onSource(doc.path)}
              >
                {doc.title}
              </button>
            ))}
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                onAsk(
                  [
                    gt`Explain which design choices changed during this period and how the code evolved. Read the commits, cite evidence and flag omissions. Do not change files.`,
                    period.period,
                    ...period.changes.map((c) => c.sha + " " + c.subject),
                  ].join("\n"),
                )
              }
            >{gt`Discuss this period`}</Button>
          </div>
          {period.changes.map((c) => (
            <div key={c.sha} className="relative ml-2 space-y-2 border-l border-border pb-5 pl-5">
              <span className="absolute top-1.5 -left-1.25 size-2.5 rounded-full bg-primary ring-4 ring-background" />
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {c.date}
                <code>{c.sha.slice(0, 8)}</code>
                {c.hasParent && (
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => open({ kind: "pr-report", base: c.sha + "^", head: c.sha })}
                  >
                    {gt`Review this change`}
                    <ArrowRightIcon />
                  </Button>
                )}
              </div>
              <p className="font-medium">{c.subject}</p>
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {c.paths.map((path) => (
                  <button
                    type="button"
                    key={path}
                    className="truncate font-mono text-xs text-muted-foreground hover:text-primary"
                    onClick={() => onSource(path)}
                  >
                    {path}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
