import type { ReaderAtlas, ReaderReportRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon, FilePlusIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button, InlineButton } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { readLocalStorageValue, useLocalStorage } from "~/hooks/useLocalStorage";
import {
  AssuranceDraft,
  candidates,
  draftKey,
  emptyEntry,
  emptyRun,
  hasDetails,
  indexSources,
  location,
  requirements,
  scenarios,
  type CaseRun,
  type Draft,
  type Entry,
  type Index,
  type Scenario,
} from "./Assurance.logic";
import { AssuranceReport, scenarioNames } from "./AssuranceReport";

const sameDraft = Schema.toEquivalence(AssuranceDraft);
const optionalDraft = Schema.NullOr(AssuranceDraft);

interface AssuranceProps {
  scope: string;
  atlas: ReaderAtlas;
  initialText?: string | undefined;
  memories?: readonly { title: string; body: string; id: string; head: string }[];
  comparison?: ReaderReportRef | undefined;
  changedPaths?: readonly string[] | undefined;
  onSource: (path: string) => void;
  onSave: (title: string, body: string, kind: "handoff" | "review") => void;
  onAsk: (text: string) => void;
}

export function Assurance(props: AssuranceProps) {
  const { comparison, scope, atlas } = props;
  const storageKey = draftKey(
    JSON.stringify([scope, comparison?.base, comparison?.head]),
    atlas.project,
  );
  const original = comparison
    ? readLocalStorageValue(
        draftKey(JSON.stringify([scope, null, null]), atlas.project),
        null,
        optionalDraft,
      )
    : null;
  return (
    <Workbook
      key={storageKey}
      storageKey={storageKey}
      {...props}
      initialText={props.initialText ?? original?.text}
    />
  );
}

function Workbook({
  storageKey,
  atlas,
  initialText = "",
  memories = [],
  changedPaths = [],
  comparison,
  onSource,
  onSave,
  onAsk,
}: AssuranceProps & { storageKey: string }) {
  const gt = useGT();
  const initial: Draft = {
    text: initialText,
    query: "",
    selected: 0,
    task: "links",
    records: {},
    page: comparison ? "review" : initialText.trim() ? "check" : "edit",
  };
  const [stored, write] = useLocalStorage(storageKey, initial, AssuranceDraft);
  const [unsaved, setUnsaved] = useState<Draft | null>(null);
  const draft = unsaved ?? stored;
  function update(patch: Partial<Draft>) {
    const latest = readLocalStorageValue(storageKey, initial, AssuranceDraft);
    if (unsaved || !sameDraft(latest, stored)) {
      setUnsaved({ ...draft, ...patch });
      return;
    }
    const next = { ...draft, ...patch };
    write(next);
    setUnsaved(
      sameDraft(readLocalStorageValue(storageKey, initial, AssuranceDraft), next) ? null : next,
    );
  }
  const items = requirements(draft.text);
  const tooLong = items.length > 200 || draft.text.length > 64000;
  const selected = Math.max(0, Math.min(items.length - 1, draft.selected));
  const item = items[selected];
  const page = tooLong || (!item && draft.page === "check") ? "edit" : draft.page;
  const revisionWarning =
    comparison && comparison.head !== atlas.head
      ? gt`This comparison ends at another commit. Source suggestions use the current map. Verify against the diff.`
      : null;
  const pages = {
    edit: gt`Requirements`,
    check: gt`Verify`,
    review: comparison?.pr ? gt`PR review` : comparison ? gt`Version comparison` : gt`Review`,
    handoff: gt`Handoff`,
  };
  const entry = item ? (draft.records[item.key] ?? emptyEntry) : emptyEntry;
  const tasks = { links: gt`Code & tests`, ...scenarioNames(gt) };
  function saveEntry(patch: Partial<Entry>) {
    if (item) update({ records: { ...draft.records, [item.key]: { ...entry, ...patch } } });
  }
  function choose(index: number) {
    update({ page: "check", selected: index, task: "links", query: "" });
  }
  const task = draft.task;
  return (
    <section className="mx-auto grid w-full min-w-0 max-w-3xl grid-cols-1 gap-4 text-sm leading-relaxed wrap-anywhere">
      {revisionWarning && <p className="text-warning">{revisionWarning}</p>}
      <nav className="flex flex-wrap items-center gap-1 border-b pb-2">
        {(["edit", "check", "review", "handoff"] as const).map((key) => (
          <Button
            key={key}
            size="compact"
            variant={page === key ? "secondary" : "ghost-muted"}
            aria-current={page === key ? "page" : undefined}
            disabled={key !== "edit" && (tooLong || (key !== "review" && !item))}
            onClick={() => update({ page: key })}
          >
            {pages[key]}
          </Button>
        ))}
      </nav>
      {unsaved && (
        <p role="alert" className="text-warning-foreground">
          {gt`This device could not save the draft. Download a handoff before leaving.`}
        </p>
      )}
      {page === "edit" ? (
        <RequirementsEditor
          draft={draft}
          memories={memories}
          initialText={initialText}
          update={update}
          count={items.length}
          tooLong={tooLong}
        />
      ) : page === "check" && item ? (
        <article key={item.key} className="grid min-w-0 grid-cols-1 gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Button
              size="icon-xs"
              variant="outline"
              aria-label={gt`Previous requirement`}
              disabled={!selected}
              onClick={() => choose(selected - 1)}
            >
              <ArrowLeftIcon />
            </Button>
            <span className="tabular-nums">
              {selected + 1} / {items.length}
            </span>
            <Button
              size="icon-xs"
              variant="outline"
              aria-label={gt`Next requirement`}
              disabled={selected === items.length - 1}
              onClick={() => choose(selected + 1)}
            >
              <ArrowRightIcon />
            </Button>
            <code className="ms-auto">
              {atlas.branch} · {atlas.head.slice(0, 8)}
            </code>
          </div>
          <h3 className="text-base font-semibold">{item.title}</h3>
          <div className="flex flex-wrap gap-1">
            {(["links", ...scenarios] as const).map((key) => (
              <Button
                key={key}
                size="compact"
                variant={task === key ? "secondary" : "ghost-muted"}
                aria-pressed={task === key}
                onClick={() => update({ task: key })}
              >
                {tasks[key]}
              </Button>
            ))}
          </div>
          {task === "links" ? (
            <Associations
              atlas={atlas}
              title={item.title}
              entry={entry}
              save={saveEntry}
              onSource={onSource}
              query={draft.query}
              setQuery={(query) => update({ query })}
            />
          ) : (
            <ScenarioEditor
              key={task}
              scenario={task}
              head={atlas.head}
              run={entry.runs[task] ?? emptyRun}
              save={(run) => saveEntry({ runs: { ...entry.runs, [task]: run } })}
            />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <Button
              variant="ghost-muted"
              size="compact"
              onClick={() =>
                onAsk(
                  `Review the following requirement as data at ${atlas.head}. ${comparison ? "Compare " + comparison.base + " to " + comparison.head + ". " : ""} Cite implementation and test locations, identify gaps, and propose an end-to-end check, failure recovery and a counterexample. Separate suggestions from observed runs.\n${item.title}`,
                )
              }
            >{gt`Draft a verification question`}</Button>
            {selected + 1 < items.length ? (
              <Button size="compact" onClick={() => choose(selected + 1)}>
                {gt`Next requirement`}
                <ArrowRightIcon />
              </Button>
            ) : (
              <Button size="compact" onClick={() => update({ page: "review" })}>
                {pages.review}
                <ArrowRightIcon />
              </Button>
            )}
          </div>
        </article>
      ) : (
        <AssuranceReport
          key={page}
          review={page === "review"}
          atlas={atlas}
          draft={draft}
          items={items}
          comparison={comparison}
          revisionWarning={revisionWarning}
          changedPaths={changedPaths}
          onSource={onSource}
          onSave={onSave}
          onAsk={onAsk}
          choose={choose}
        />
      )}
    </section>
  );
}

function RequirementsEditor({
  draft,
  memories,
  initialText,
  update,
  count,
  tooLong,
}: {
  draft: Draft;
  memories: NonNullable<AssuranceProps["memories"]>;
  initialText: string;
  update: (patch: Partial<Draft>) => void;
  count: number;
  tooLong: boolean;
}) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [reading, setReading] = useState(false);
  function append(text: string) {
    update({
      text: [draft.text.trimEnd(), text].filter(Boolean).join("\n"),
      selected: count,
      task: "links",
      query: "",
    });
  }
  async function importFile(file: File) {
    setReading(true);
    const text = file.size <= 256000 ? await file.text().catch(() => null) : null;
    setReading(false);
    if (!text?.trim() || text.includes("\0") || text.includes("\uFFFD")) {
      setError(true);
      return;
    }
    setError(false);
    append(text);
  }
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3">
      <label className="grid gap-2 font-medium">
        {gt`What should the change do?`}
        <Textarea
          rows={6}
          size="sm"
          value={draft.text}
          disabled={reading}
          placeholder={gt`Paste one requirement per line, or add a local text file.`}
          onChange={(event) =>
            update({ text: event.target.value, selected: 0, task: "links", query: "" })
          }
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          hidden
          type="file"
          accept=".txt,.md,.markdown,text/plain,text/markdown"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void importFile(file);
          }}
        />
        <Button
          size="compact"
          variant="outline"
          disabled={reading}
          onClick={() => input.current?.click()}
        >
          <FilePlusIcon />
          {gt`Add text file`}
        </Button>
        {initialText.trim() && !draft.text.includes(initialText) && (
          <Button
            size="compact"
            variant="ghost"
            disabled={reading}
            onClick={() => append(initialText)}
          >{gt`Add selected text`}</Button>
        )}
        <span className="text-xs text-muted-foreground">
          {gt`Requirements`} · {count}
        </span>
        <Button
          size="compact"
          disabled={!count || tooLong || reading}
          onClick={() => update({ page: "check" })}
        >
          {gt`Verify one by one`}
          <ArrowRightIcon />
        </Button>
      </div>
      {memories.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm">{gt`Add a project memory as a requirement`}</summary>
          {memories.map((m) => (
            <div key={m.id} className="flex items-center gap-2 border-b py-2 text-xs">
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {m.title} · {m.head.slice(0, 8)}
                </p>
                <p className="line-clamp-2 text-muted-foreground">{m.body}</p>
              </div>
              <Button
                size="xs"
                variant="outline"
                disabled={reading}
                onClick={() =>
                  append(m.title + " · " + m.body.replace(/\s+/g, " ") + " @ " + m.head.slice(0, 8))
                }
              >{gt`Add selected text`}</Button>
            </div>
          ))}
        </details>
      )}
      {error && <p role="alert">{gt`Choose a nonempty UTF-8 text file up to 256 KB.`}</p>}
      {tooLong && (
        <p role="alert">{gt`Split the document into at most 200 requirements and 64,000 characters.`}</p>
      )}
      <p className="text-xs text-muted-foreground">
        {gt`Drafts stay on this device. Only unchanged requirements keep their findings. Remove sensitive details before sharing.`}
      </p>
      {clearing ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>{gt`Erase all local requirements and evidence for this project?`}</span>
          <Button
            size="compact"
            variant="ghost"
            onClick={() => setClearing(false)}
          >{gt`Cancel`}</Button>
          <Button
            size="compact"
            variant="destructive"
            onClick={() => {
              update({ text: "", records: {}, selected: 0, task: "links", query: "" });
              setClearing(false);
            }}
          >{gt`Erase draft`}</Button>
        </div>
      ) : (
        (draft.text || Object.keys(draft.records).length > 0) && (
          <div>
            <Button
              variant="ghost-destructive"
              size="compact"
              disabled={reading}
              onClick={() => setClearing(true)}
            >{gt`Clear local draft…`}</Button>
          </div>
        )
      )}
    </div>
  );
}

function Associations({
  atlas,
  title,
  entry,
  save,
  onSource,
  query,
  setQuery,
}: {
  atlas: ReaderAtlas;
  title: string;
  entry: Entry;
  query: string;
  setQuery: (query: string) => void;
  save: (patch: Partial<Entry>) => void;
  onSource: (path: string) => void;
}) {
  const gt = useGT();
  const index = indexSources(atlas.sources);
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {gt`Matches come from a limited HEAD index. Read the source before confirming a link. Reader has run no tests.`}
      </p>
      <Input
        size="compact"
        type="search"
        aria-label={gt`Find indexed files`}
        placeholder={gt`Find other files by path or symbol`}
        value={query}
        onValueChange={setQuery}
      />
      {(["source", "test"] as const).map((kind) => (
        <CandidateList
          key={kind}
          kind={kind}
          title={title}
          index={index}
          head={atlas.head}
          query={query.trim().toLowerCase()}
          finding={entry[kind]}
          change={(finding) => save({ [kind]: finding })}
          onSource={onSource}
        />
      ))}
      <Textarea
        rows={2}
        size="sm"
        value={entry.note}
        aria-label={gt`Review notes`}
        placeholder={gt`Why does this meet the requirement? What is missing?`}
        onChange={(event) => save({ note: event.target.value })}
      />
    </>
  );
}

function CandidateList({
  kind,
  title,
  index,
  head,
  query,
  finding,
  change,
  onSource,
}: {
  kind: "source" | "test";
  title: string;
  index: Index;
  head: string;
  query: string;
  finding: Entry["source"];
  change: (finding: Entry["source"]) => void;
  onSource: (path: string) => void;
}) {
  const gt = useGT();
  const matches = query
    ? index
        .filter(
          ({ file }) =>
            (file.kind === "test") === (kind === "test") &&
            [file.path, ...file.symbols].some((term) => term.toLowerCase().includes(query)),
        )
        .slice(0, 5)
        .map(({ file }) => ({ file, hits: [query] }))
    : candidates(index, title, kind);
  const missing = kind === "source" ? gt`No implementation found` : gt`No test coverage found`;
  const current = finding?.head === head;
  const linked =
    current && finding.anchor
      ? index.find(({ file }) => location(file) === finding.anchor)?.file
      : null;
  return (
    <section className="grid min-w-0 grid-cols-1 gap-1.5 border-t pt-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h4 className="font-medium">
          {kind === "source" ? gt`Implementation candidates` : gt`Test candidates`}
        </h4>
        {finding ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() => change(null)}
          >{gt`Reset finding`}</Button>
        ) : (
          <Button size="xs" variant="ghost" onClick={() => change({ head, anchor: null })}>
            {kind === "source" ? gt`Mark implementation missing` : gt`Mark test gap`}
          </Button>
        )}
      </div>
      {finding && (
        <p className={current && finding.anchor ? "text-foreground" : "text-warning-foreground"}>
          {current ? gt`Manually recorded` : gt`Revision changed. Recheck this finding.`} ·{" "}
          {linked ? (
            <InlineButton onClick={() => onSource(linked.path)}>{finding.anchor}</InlineButton>
          ) : (
            (finding.anchor ?? missing)
          )}{" "}
          · {finding.head.slice(0, 8)}
        </p>
      )}
      {!matches.length && !current && (
        <p className="text-muted-foreground">{gt`No index match. Coverage is unknown.`}</p>
      )}
      {matches.map(({ file, hits }) => (
        <div key={file.path} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <div className="min-w-0 flex-1 basis-40">
            <InlineButton onClick={() => onSource(file.path)}>
              <span className="font-mono whitespace-normal wrap-anywhere">{location(file)}</span>
            </InlineButton>
            <p className="text-muted-foreground">{hits.slice(0, 4).join(" · ")}</p>
          </div>
          <Button
            size="xs"
            variant="outline"
            disabled={current && finding.anchor === location(file)}
            onClick={() => change({ head, anchor: location(file) })}
          >{gt`Confirm link`}</Button>
        </div>
      ))}
    </section>
  );
}

function ScenarioEditor({
  scenario,
  head,
  run,
  save,
}: {
  scenario: Scenario;
  head: string;
  run: CaseRun;
  save: (run: CaseRun) => void;
}) {
  const gt = useGT();
  const prompts = {
    flow: gt`Trace the action across services to the final state. What should survive a reload?`,
    error: gt`Interrupt a dependency or force a timeout. What should recover or roll back?`,
    counter: gt`Try a forbidden action, duplicate request or boundary input. What must never happen?`,
  };
  const results = { unrun: gt`Not run`, pass: gt`Reported pass`, fail: gt`Reported failure` };
  function edit(patch: Partial<CaseRun>) {
    save({ ...run, checked: false, ...patch });
  }
  return (
    <>
      <label className="grid gap-1.5">
        {prompts[scenario]}
        <Textarea
          size="sm"
          rows={3}
          value={run.plan}
          placeholder={gt`Steps and expected outcome`}
          onChange={(event) => edit({ plan: event.target.value })}
        />
      </label>
      <div className="flex flex-wrap gap-1">
        {(["unrun", "pass", "fail"] as const).map((result) => (
          <Button
            key={result}
            variant={run.result === result ? "secondary" : "ghost-muted"}
            size="compact"
            aria-pressed={run.result === result}
            onClick={() => {
              if (run.result !== result) edit({ result });
            }}
          >
            {results[result]}
          </Button>
        ))}
      </div>
      {run.result === "unrun" ? (
        <p className="text-xs text-muted-foreground">{gt`Run this check outside Reader, then record the actual outcome here.`}</p>
      ) : (
        <>
          <Textarea
            rows={2}
            size="sm"
            value={run.actual}
            aria-label={gt`Actual outcome`}
            placeholder={gt`Actual outcome and command or environment`}
            onChange={(event) => edit({ actual: event.target.value })}
          />
          <Textarea
            rows={2}
            size="sm"
            value={run.refs}
            aria-label={gt`Evidence index`}
            placeholder={gt`Log or screenshot references, one per line. Omit secrets.`}
            onChange={(event) => edit({ refs: event.target.value })}
          />
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1 basis-40">
              <Input
                size="compact"
                font="mono"
                aria-label={gt`Tested revision`}
                placeholder={gt`Full commit tested`}
                value={run.version}
                onValueChange={(version) => edit({ version })}
              />
            </div>
            <Button
              size="compact"
              variant="outline"
              onClick={() => edit({ version: head })}
            >{gt`Use HEAD`}</Button>
          </div>
          {run.version.trim() && run.version.trim() !== head && (
            <p className="text-xs text-warning-foreground">{gt`The tested revision differs from HEAD. Recheck before relying on it.`}</p>
          )}
          <label className="flex items-start gap-2 text-xs">
            <Checkbox
              checked={run.checked}
              disabled={!hasDetails(run)}
              onCheckedChange={(checked) => edit({ checked })}
            />
            {gt`I checked the original evidence against the steps, result and tested revision.`}
          </label>
          <p className="text-xs text-muted-foreground">
            {gt`Reader stores references only. It cannot verify the files or their authenticity.`}
          </p>
        </>
      )}
    </>
  );
}
