import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  READER_WS_METHODS,
  ReaderMemory,
  ReaderAtlasRef,
  type ReaderAtlas,
  type ReaderContentRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import {
  MapIcon,
  HistoryIcon,
  BookMarkedIcon,
  SearchIcon,
  ClipboardCheckIcon,
  GraduationCapIcon,
  RefreshCwIcon,
  GitBranchIcon,
} from "lucide-react";
import {
  resolveComposerDraftKey,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { readerQuestions } from "../readerCodeRefContext";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { connectionAtomRuntime } from "~/connection/runtime";
import { readLocalStorageValue, useLocalStorage } from "~/hooks/useLocalStorage";
import { cn, randomUUID } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentQuery } from "~/state/query";
import type { ReaderWorkspace } from "../readerContent";
import { atlasTarget } from "./atlasTypes";
import { projectionReport } from "../projection/projectionState";
import { Assurance } from "./Assurance";
import { Memory } from "./Memory";
import { Tutor } from "./Tutor";
import { Overview, ModuleView, Timeline, Explore, SourceView } from "./AtlasPages";

const snapshots = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:atlas",
  tag: READER_WS_METHODS.getAtlas,
  idleTtlMs: 120_000,
  staleTimeMs: 90_000,
});
const publish = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:publish",
  tag: READER_WS_METHODS.publishMemory,
});
const isMemory = Schema.is(ReaderMemory);
const localRecords = Schema.Array(ReaderMemory);
const noRecords: readonly ReaderMemory[] = [];
const lastPage = Schema.NullOr(ReaderAtlasRef);

const sections = [
  ["map", MapIcon],
  ["explore", SearchIcon],
  ["timeline", HistoryIcon],
  ["memory", BookMarkedIcon],
  ["assurance", ClipboardCheckIcon],
  ["tutor", GraduationCapIcon],
] as const;

export function useAtlasLabels() {
  const gt = useGT();
  return {
    map: gt`System map`,
    module: gt`Module`,
    source: gt`Source walkthrough`,
    timeline: gt`Evolution`,
    memory: gt`Project memory`,
    assurance: gt`Verification`,
    tutor: gt`Check understanding`,
    explore: gt`Explore a question`,
  };
}

interface Props {
  workspace: ReaderWorkspace;
  content: ReaderAtlasRef;
  open: (content: ReaderContentRef) => void;
  onAsk: ((text: string) => void) | undefined;
}

export function AtlasView(props: Props) {
  const gt = useGT();
  const request = atlasTarget(props.workspace);
  const query = useEnvironmentQuery(snapshots(request), useMessages());
  if (!query.data)
    return (
      <div className="mx-auto my-14 max-w-lg space-y-3 px-6">
        <h2 className="text-lg font-semibold">
          {query.error ? gt`Could not build this map` : gt`Reading the local Git snapshot…`}
        </h2>
        <p className="text-sm leading-6 text-muted-foreground">
          {query.error
            ? gt`Open a local Git repository with a commit and read access. You can still read existing Wiki pages.`
            : gt`Organizing source files, tests, decisions and history. Your code stays local.`}
        </p>
        {query.error && (
          <>
            <p role="alert" className="text-xs">
              {query.error}
            </p>
            <Button variant="outline" onClick={query.refresh}>{gt`Retry`}</Button>
          </>
        )}
      </div>
    );
  const scope = JSON.stringify([
    request.environmentId,
    props.workspace.projectId,
    props.workspace.workspaceRoot,
  ]);
  return (
    <Loaded
      {...props}
      key={scope}
      scope={scope}
      {...query.data}
      reload={query.refresh}
      loading={query.isPending}
      error={query.error}
    />
  );
}

function Loaded({
  workspace,
  content,
  open,
  onAsk,
  atlas,
  shared,
  scope,
  reload,
  loading,
  error,
}: Props & {
  atlas: ReaderAtlas;
  shared: readonly ReaderMemory[];
  scope: string;
  reload: () => void;
  loading: boolean;
  error: string | null;
}) {
  const gt = useGT();
  const labels = useAtlasLabels();
  const request = atlasTarget(workspace);
  const canPublish = useAtomValue(publish.permissionAtom(request.environmentId));
  const memoryKey = "reader.memory.v1:" + scope;
  const [items, change] = useLocalStorage(memoryKey, noRecords, localRecords);
  const [last, setLast] = useLocalStorage("reader.last.v1:" + scope, null, lastPage);
  const [seen, setSeen] = useLocalStorage("reader.seen.v1:" + scope, "", Schema.String);
  const [notice, notify] = useState("");
  const [pending, setPending] = useState(false);
  const { comparison, view, focus } = content;
  const comparisonQuery = useEnvironmentQuery(
    comparison
      ? projectionReport({
          environmentId: request.environmentId,
          input: {
            projectId: workspace.projectId,
            base: comparison.base,
            head: comparison.head,
            ranking: true,
          },
        })
      : null,
    useMessages(),
  );
  function navigate(next: ReaderAtlasRef) {
    if (view === next.view && focus === next.focus && comparison === next.comparison) return;
    if (next.view === "source" || next.view === "module") setLast(next);
    open(next);
  }
  function onSource(path: string) {
    navigate({ kind: "atlas", view: "source", focus: path });
  }
  function ask(text: string) {
    if (onAsk) return onAsk(text);
    const store = useComposerDraftStore.getState();
    const target = workspace.draftTarget;
    const key = resolveComposerDraftKey(store, target);
    if (!key) return;
    store.setPrompt(target, [readComposerDraftPrompt(target), text].filter(Boolean).join("\n"));
    readerQuestions.dispatchEvent(new CustomEvent("ask", { detail: key }));
  }
  function persist(next: readonly ReaderMemory[]) {
    change(next);
    const saved = readLocalStorageValue(memoryKey, noRecords, localRecords);
    if (saved.length !== next.length || !saved.every((item, i) => item.id === next[i]?.id)) {
      notify(gt`This device could not save the memory. Keep a copy before leaving.`);
      return false;
    }
    notify(gt`Saved privately on this device.`);
    return true;
  }
  function save(title: string, body: string, kind: ReaderMemory["kind"] = "topic", path?: string) {
    const item: ReaderMemory = {
      id: randomUUID(),
      head: atlas.head,
      createdAt: Date.now(),
      kind,
      title,
      body,
      ...(path ? { path } : {}),
    };
    if (!isMemory(item)) {
      notify(gt`Use a title up to 320 characters and text up to 64,000 characters.`);
      return false;
    }
    return persist([item, ...items]);
  }
  async function archive(item: ReaderMemory) {
    if (!canPublish) {
      notify(gt`This connection cannot write repository files.`);
      return;
    }
    if (item.head !== atlas.head) {
      notify(gt`This note belongs to an earlier revision. Review and save a new version first.`);
      return;
    }
    if (pending) return;
    setPending(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      publish,
      { environmentId: request.environmentId, input: { ...request.input, item } },
      { reportFailure: false },
    );
    setPending(false);
    if (result._tag === "Failure") {
      notify(
        gt`Could not publish. Refresh the map and check the revision, permissions and existing entries.`,
      );
      return;
    }
    notify(gt`Saved in .taskforge-reader/memory/. No commit was made.`);
    reload();
  }
  const page = {
    workspace,
    atlas,
    navigate,
    open,
    focus,
    onSource,
    onAsk: ask,
    save,
    scope,
    memories: [...items.filter((item) => !shared.some((s) => s.id === item.id)), ...shared],
  };
  const currentFile =
    view === "source" ? atlas.sources.find((file) => file.path === focus) : undefined;
  const current = view === "module" || view === "source" ? "map" : view;
  return (
    <article
      className="@container mx-auto w-full max-w-5xl space-y-6 px-4 pt-4 pb-12 text-sm leading-relaxed wrap-anywhere @xl/reading:px-8"
      data-reader-atlas={view}
      data-reader-summary={[
        atlas.project,
        atlas.head,
        focus,
        currentFile?.snippet,
        view === "map" ? atlas.overview : "",
      ]
        .filter(Boolean)
        .join("\n")}
    >
      <nav
        className="flex flex-wrap items-center gap-x-1 border-b border-border/70"
        aria-label={gt`Explore repository`}
      >
        {sections.map(([key, Icon]) => (
          <button
            key={key}
            type="button"
            aria-current={current === key ? "page" : undefined}
            onClick={() => navigate({ kind: "atlas", view: key })}
            className={cn(
              "-mb-px inline-flex items-center gap-1.5 border-b-2 px-2 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset transition-colors hover:text-foreground",
              current === key
                ? "border-primary font-medium text-foreground"
                : "border-transparent text-muted-foreground",
            )}
          >
            <Icon className="size-4" />
            {labels[key]}
          </button>
        ))}
      </nav>
      {notice && (
        <div
          role="status"
          className="sticky top-1 z-10 flex items-center justify-between gap-3 rounded-lg bg-muted px-3 py-1.5"
        >
          {notice}
          <Button variant="ghost" size="xs" onClick={() => notify("")}>{gt`Dismiss`}</Button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {view === "map" && (
        <Overview {...page} last={last} seen={seen} acknowledge={() => setSeen(atlas.head)} />
      )}
      {view === "module" && <ModuleView {...page} />}
      {view === "source" && <SourceView {...page} />}
      {view === "timeline" && <Timeline {...page} />}
      {view === "explore" && <Explore {...page} />}
      {view === "memory" && (
        <Memory
          workspace={workspace}
          scope={scope}
          atlas={atlas}
          items={items}
          shared={shared}
          onChange={persist}
          onPublish={(item) => void archive(item)}
          onSource={onSource}
          onAsk={ask}
        />
      )}
      {view === "tutor" && (
        <Tutor
          scope={scope}
          atlas={atlas}
          {...(focus ? { path: focus } : {})}
          onSource={onSource}
          onAsk={ask}
        />
      )}
      {view === "assurance" && (
        <>
          {comparison && (
            <div className="space-y-2">
              <p className="font-mono text-xs">
                {comparison.base.slice(0, 8)} → {comparison.head.slice(0, 8)}
              </p>
              {comparison.head !== atlas.head && (
                <p className="text-sm text-warning">{gt`This comparison ends at another commit. Source suggestions use the current map. Verify against the diff.`}</p>
              )}
              {!comparisonQuery.data && (
                <p>{comparisonQuery.error ?? gt`Reading changed files…`}</p>
              )}
            </div>
          )}
          {(!comparison || comparisonQuery.data) && (
            <Assurance
              scope={scope}
              comparison={comparison}
              memories={page.memories.filter((m) => m.kind !== "handoff" && m.kind !== "review")}
              atlas={atlas}
              changedPaths={comparisonQuery.data?.files.map((f) => f.path)}
              onSource={onSource}
              onSave={save}
              onAsk={ask}
            />
          )}
        </>
      )}
      <footer className="flex flex-wrap items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
        <GitBranchIcon className="size-3.5" />
        {atlas.branch} · <code>{atlas.head.slice(0, 8)}</code>
        <span>{gt`Committed files only`}</span>
        {atlas.dirty && <span>{gt`Index differs from HEAD`}</span>}
        <Button variant="ghost" size="xs" disabled={loading} onClick={reload}>
          <RefreshCwIcon />
          {gt`Refresh map`}
        </Button>
      </footer>
    </article>
  );
}
