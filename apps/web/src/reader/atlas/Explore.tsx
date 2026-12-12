import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  READER_WS_METHODS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ReaderAtlas,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { ArrowRightIcon, ImageIcon, BookOpenIcon, NotebookPenIcon } from "lucide-react";
import { useRef, useState } from "react";
import ChatMarkdown from "~/components/ChatMarkdown";
import { useComposerDraftStore } from "~/composerDraftStore";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { randomUUID } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { openCodeRefInRightPanel } from "../CodeRefChip";
import { atlasTarget } from "./atlasTypes";
import { SourceList, type Page } from "./AtlasPages";
import { searchSources, relatedFiles } from "./atlasSearch";
import { Trace } from "./Trace";

const details = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:atlas-source",
  tag: READER_WS_METHODS.getAtlasSource,
  idleTtlMs: 30_000,
  staleTimeMs: 30_000,
});
type FileRef = ReaderAtlas["sources"][number];

export function Explore({
  atlas,
  workspace,
  scope,
  onSource,
  onAsk,
  navigate,
  save,
  memories,
}: Page) {
  const gt = useGT();
  const [query, search] = useLocalStorage("reader.lookup:" + scope, "", Schema.String);
  const [text, setText] = useState(query);
  const [failed, setFailed] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const results = searchSources(atlas.sources, query);
  const choices = atlas.sources.filter((s) => s.kind === "decision").slice(0, 3);
  const matches = memories.filter(
    (m) => m.path && results.slice(0, 6).some((s) => s.path === m.path),
  );
  const question = gt`Trace this behavior from user action to state change, evidence and tests at ${{ revision: atlas.head }}. Cite exact files and lines. Describe gaps and uncertainty. Only read the repository.`;
  function attach(file: File) {
    if (
      !/^image\/(png|jpeg|webp)$/i.test(file.type) ||
      file.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
    ) {
      setFailed(true);
      return;
    }
    const url = URL.createObjectURL(file);
    const ok = useComposerDraftStore.getState().addImage(workspace.draftTarget, {
      id: randomUUID(),
      type: "image",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: url,
      file,
    });
    setFailed(!ok);
    if (!ok) {
      URL.revokeObjectURL(url);
      return;
    }
    onAsk(
      [
        question,
        gt`Use the attached screenshot as a starting point. Distinguish visual matches from verified source locations.`,
        text,
      ].join("\n"),
    );
  }
  return (
    <>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">{gt`What are you trying to understand?`}</h1>
        <p className="text-muted-foreground">{gt`Search the local index by symptom, feature, pasted code or log text. Screenshots and questions open an editable draft. Nothing is sent automatically.`}</p>
      </header>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          search(text.trim());
        }}
      >
        <Textarea
          rows={4}
          value={text}
          maxLength={12000}
          onChange={(e) => setText(e.target.value)}
          placeholder={gt`Describe an action or paste a code fragment…`}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={!text.trim()}>{gt`Find evidence`}</Button>
          <Button type="button" variant="outline" onClick={() => picker.current?.click()}>
            <ImageIcon />
            {gt`Ask with screenshot`}
          </Button>
          <input
            ref={picker}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) attach(file);
            }}
          />
          <Button
            type="button"
            variant="ghost"
            disabled={!text.trim()}
            onClick={() =>
              onAsk(
                [
                  question,
                  text,
                  ...searchSources(atlas.sources, text)
                    .slice(0, 4)
                    .map((s) => s.path + ":" + s.line),
                ].join("\n"),
              )
            }
          >{gt`Draft a question`}</Button>
          {query && (
            <Button
              variant="ghost"
              type="button"
              onClick={() => {
                search("");
                setText("");
              }}
            >{gt`Clear search`}</Button>
          )}
        </div>
        {failed && (
          <p role="alert">{gt`Could not attach this screenshot. Choose a PNG, JPEG or WebP up to 10 MB.`}</p>
        )}
      </form>
      {query ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">
              {gt`Possible matches`} · {results.length}
            </h2>
            <Button
              size="sm"
              variant="outline"
              onClick={() => save(query.slice(0, 80), query, "question", results[0]?.path)}
            >{gt`Save open question`}</Button>
          </div>
          {matches.length > 0 && (
            <Button variant="ghost" onClick={() => navigate({ kind: "atlas", view: "memory" })}>
              {gt`Related project notes`} · {matches.length}
            </Button>
          )}
          {!results.length && (
            <p>{gt`No match in the sample. Try a symbol or a short term from the interface.`}</p>
          )}
          {(
            [
              ["document", gt`Design context`],
              ["source", gt`Implementation`],
              ["test", gt`Test evidence`],
            ] as const
          ).map(([kind, name]) => {
            const files = results.filter(
              (s) => s.kind === kind || (kind === "document" && s.kind === "decision"),
            );
            return files.length ? (
              <section key={kind}>
                <h3 className="font-medium">{name}</h3>
                <SourceList files={files} onSource={onSource} limit={3} />
              </section>
            ) : null;
          })}
        </section>
      ) : (
        <>
          <Button variant="outline" onClick={() => navigate({ kind: "atlas", view: "assurance" })}>
            {gt`Compare a requirements document`}
            <ArrowRightIcon />
          </Button>
          <section>
            <h2 className="font-medium">{gt`Explore an existing decision`}</h2>
            <SourceList
              files={choices.length ? choices : atlas.sources.slice(0, 3)}
              onSource={onSource}
            />
          </section>
        </>
      )}
    </>
  );
}

function NotesForSource({ file, page }: { file: FileRef; page: Page }) {
  const gt = useGT();
  const [note, setNote] = useState("");
  const related = page.memories.filter((m) => m.path === file.path);
  return (
    <section className="space-y-2 border-t pt-4">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <NotebookPenIcon className="size-4" />
        {gt`What did you learn?`}
      </h2>
      {related.map((m) => (
        <details key={m.id}>
          <summary className="cursor-pointer">
            {m.title} · {m.head.slice(0, 8)}
          </summary>
          <p className="whitespace-pre-wrap">{m.body}</p>
        </details>
      ))}
      <Textarea
        rows={2}
        maxLength={32000}
        value={note}
        placeholder={gt`Add context, a correction or something to investigate later…`}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={!note.trim()}
          onClick={() => {
            if (page.save(file.title, note.trim(), "topic", file.path)) setNote("");
          }}
        >{gt`Save topic`}</Button>
        <Button
          variant="ghost"
          disabled={!note.trim()}
          onClick={() => {
            if (page.save(file.title, note.trim(), "question", file.path)) setNote("");
          }}
        >{gt`Save open question`}</Button>
      </div>
    </section>
  );
}

function PathLinks({
  files,
  title,
  page,
}: {
  files: readonly FileRef[];
  title: string;
  page: Page;
}) {
  const [expanded, toggle] = useState(false);
  const gt = useGT();
  return (
    <div className="space-y-2">
      <h3 className="text-xs text-muted-foreground">
        {title} · {files.length}
      </h3>
      <div className="flex flex-wrap gap-2">
        {files.slice(0, expanded ? files.length : 5).map((s) => (
          <button
            key={s.path}
            type="button"
            className="rounded-md border border-border/80 px-2 py-1 text-xs hover:border-primary hover:text-primary"
            onClick={() => page.onSource(s.path)}
            aria-label={s.path}
          >
            {s.title}
          </button>
        ))}
        {files.length > 5 && (
          <Button variant="ghost" size="xs" onClick={() => toggle(!expanded)}>
            {expanded ? gt`Show less` : "+" + (files.length - 5)}
          </Button>
        )}
      </div>
    </div>
  );
}

export function SourceView(page: Page) {
  const gt = useGT();
  const { atlas, workspace, focus, onAsk, navigate, onSource } = page;
  const file = atlas.sources.find((s) => s.path === focus);
  if (!file)
    return (
      <div className="space-y-3">
        <p>{gt`This file is outside the current sample or has moved.`}</p>
        <Button
          onClick={() => navigate({ kind: "atlas", view: "explore" })}
        >{gt`Find evidence`}</Button>
      </div>
    );
  const { deps, consumers, related } = relatedFiles(atlas, file);
  const code = file.kind === "source" || file.kind === "test";
  const tests = consumers.filter((s) => s.kind === "test");
  const callers = consumers.filter((s) => s.kind !== "test");
  const links = code
    ? related
    : searchSources(
        atlas.sources.filter((s) => s.kind === "source"),
        [file.title, file.summary, file.snippet].join(" "),
      ).slice(0, 5);
  const next = code ? (tests[0] ?? deps[0] ?? callers[0]) : links[0];
  const status = file.kind === "decision" ? file.summary.match(/^\[([^\]]+)\]/)?.[1] : null;
  function show(line: number, endLine = line) {
    if (file)
      openCodeRefInRightPanel(workspace.threadRef, {
        path: file.path,
        codeRef: null,
        startLine: line,
        endLine,
      });
  }
  const direct = atlas.history.flatMap((p) => p.changes.filter((c) => c.paths.includes(file.path)));
  return (
    <>
      <header className="space-y-2">
        <button
          type="button"
          className="font-mono text-xs text-muted-foreground hover:text-primary"
          onClick={() => navigate({ kind: "atlas", view: "module", focus: file.module })}
        >
          {file.module} /
        </button>
        <h1 className="text-2xl leading-tight font-semibold">{file.title}</h1>
        {status && (
          <span className="inline-block rounded bg-muted px-2 py-0.5 font-mono text-xs">
            {status}
          </span>
        )}
        {code && file.summary && <p className="text-base leading-7">{file.summary}</p>}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onAsk(
                gt`Explain this passage in plain language and trace the design, implementation and downstream effects. Cite evidence and mark assumptions. Read only.` +
                  "\n" +
                  file.path +
                  ":" +
                  file.line +
                  " @ " +
                  atlas.head +
                  "\n" +
                  file.snippet,
              )
            }
          >{gt`Explain this passage`}</Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate({ kind: "atlas", view: "tutor", focus: file.path })}
          >{gt`Check understanding`}</Button>
        </div>
      </header>
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
          <code className="text-muted-foreground">
            {file.path} · {atlas.head.slice(0, 8)}
          </code>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => show(file.line, file.line + file.snippet.split("\n").length - 1)}
          >
            <BookOpenIcon />
            {gt`Open working copy`}
          </Button>
        </div>
        {code ? (
          <pre className="overflow-x-auto rounded-xl border bg-muted/40 p-3 text-xs leading-6">
            {file.snippet
              .split("\n")
              .map((line, i) => ({ line, number: file.line + i }))
              .map(({ line, number }) => (
                <button
                  type="button"
                  onClick={() => show(number)}
                  className="block w-full text-left whitespace-pre hover:bg-primary/10"
                  key={number}
                >
                  <span className="mr-4 inline-block w-8 text-right text-muted-foreground select-none">
                    {number}
                  </span>
                  {line}
                </button>
              ))}
          </pre>
        ) : (
          <div className="max-w-3xl border-l-2 border-primary/40 pl-4 text-sm leading-7">
            <ChatMarkdown
              cwd={workspace.workspaceRoot}
              threadRef={workspace.threadRef}
              text={file.snippet.replaceAll("![", "[")}
              parseRawHtml={false}
              renderInsights={false}
              headingLevelOffset={1}
            />
          </div>
        )}
      </section>
      {next && (
        <button
          type="button"
          onClick={() => onSource(next.path)}
          className="group flex w-full items-center justify-between gap-3 rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 text-left hover:bg-primary/10"
        >
          <span className="min-w-0">
            <span className="block text-xs text-muted-foreground">
              {!code
                ? gt`Next · Check a possible implementation`
                : next.kind === "test"
                  ? gt`Next · Read a test that imports this file`
                  : deps.includes(next)
                    ? gt`Next · Follow a dependency`
                    : gt`Next · Check a caller`}
            </span>
            <span className="mt-1 block font-medium">{next.path}</span>
          </span>
          <ArrowRightIcon className="size-4 shrink-0 text-primary" />
        </button>
      )}
      {code && <TraceFile page={page} file={file} onLine={show} />}
      {code && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{gt`Upstream and downstream`}</h2>
          <p className="text-xs text-muted-foreground">{gt`Direct imports in the sample. They do not prove execution order.`}</p>
          <PathLinks page={page} title={gt`Files that import this one`} files={callers} />
          <div className="border-y py-2 font-mono text-primary">↳ {file.title}</div>
          <PathLinks page={page} title={gt`Imports`} files={deps} />
          <PathLinks page={page} title={gt`Tests referencing this file`} files={tests} />
        </section>
      )}
      {links.length > 0 && (
        <section>
          <h2 className="text-base font-semibold">
            {code ? gt`Potential design context` : gt`Possible implementation matches`}
          </h2>
          <SourceList onSource={onSource} files={links} limit={3} />
        </section>
      )}
      {direct.length > 0 && (
        <section>
          <h2 className="text-base font-semibold">{gt`Related history`}</h2>
          {direct.map((c) => (
            <button
              type="button"
              className="block py-1 text-left hover:text-primary"
              key={c.sha}
              disabled={!c.hasParent}
              onClick={() => page.open({ kind: "pr-report", base: c.sha + "^", head: c.sha })}
            >
              {c.date} · {c.subject}
            </button>
          ))}
        </section>
      )}
      <NotesForSource file={file} page={page} />
    </>
  );
}

function TraceFile({
  page,
  file,
  onLine,
}: {
  page: Page;
  file: FileRef;
  onLine: (line: number) => void;
}) {
  const gt = useGT();
  const req = atlasTarget(page.workspace);
  const query = useEnvironmentQuery(
    details({
      environmentId: req.environmentId,
      input: { ...req.input, head: page.atlas.head, path: file.path },
    }),
    useMessages(),
  );
  if (query.error)
    return (
      <p className="text-xs text-muted-foreground">{gt`Only a preview is available. Refresh the map if the revision changed.`}</p>
    );
  if (!query.data) return <p>{gt`Reading source…`}</p>;
  return (
    <Trace
      text={query.data}
      head={page.atlas.head}
      path={file.path}
      scope={page.scope}
      onLine={onLine}
      onAsk={page.onAsk}
      onSave={(title, body) => page.save(title, body, "topic", file.path)}
    />
  );
}
