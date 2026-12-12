import type { ReaderAtlas } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useState } from "react";
import { CatalogCombobox } from "~/components/settings/CatalogCombobox";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Textarea } from "~/components/ui/textarea";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import {
  advance,
  diagnostic,
  initialLesson,
  Lesson,
  lessonKey,
  levels,
  reviewPlan,
  type Skill,
} from "./Tutor.logic";

interface TutorProps {
  atlas: ReaderAtlas;
  scope: string;
  path?: string | undefined;
  onSource: (path: string) => void;
  onAsk: (text: string) => void;
}

type Source = ReaderAtlas["sources"][number];
const storedLesson = Schema.NullOr(Lesson);

export function Tutor(props: TutorProps) {
  return <TopicPicker key={JSON.stringify([props.scope, props.path])} {...props} />;
}

function TopicPicker({ atlas, scope, path, onSource, onAsk }: TutorProps) {
  const gt = useGT();
  const [recent, remember] = useLocalStorage(`reader.tutor.recent.v1:${scope}`, "", Schema.String);
  const [choice, setChoice] = useState(path);
  const source =
    atlas.sources.find((item) => item.path === choice) ??
    atlas.sources.find((item) => item.path === recent) ??
    atlas.sources.find((item) => item.kind === "source") ??
    atlas.sources[0];
  if (!source)
    return (
      <p className="text-sm text-muted-foreground">{gt`Index a source file to start a self-check.`}</p>
    );
  const storageKey = lessonKey(scope, source.path);
  return (
    <section className="mx-auto grid w-full min-w-0 max-w-3xl grid-cols-1 gap-3 text-sm wrap-anywhere">
      <CatalogCombobox
        label={gt`Practice topic`}
        placeholder={gt`Find a file`}
        empty={gt`No matching files.`}
        items={atlas.sources.map((item) => ({ id: item.path, name: item.path }))}
        value={source.path}
        onChange={(value) => {
          if (value) setChoice(value);
        }}
      />
      <Practice
        key={storageKey}
        storageKey={storageKey}
        head={atlas.head}
        source={source}
        remember={() => remember(source.path)}
        onSource={onSource}
        onAsk={onAsk}
      />
    </section>
  );
}

function Practice({
  storageKey,
  head,
  source,
  remember,
  onSource,
  onAsk,
}: {
  storageKey: string;
  head: string;
  source: Source;
  remember: () => void;
  onSource: TutorProps["onSource"];
  onAsk: TutorProps["onAsk"];
}) {
  const gt = useGT();
  const [lesson, save] = useLocalStorage(storageKey, null, storedLesson);
  const [clearing, setClearing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(Date.now);
  const labels = {
    purpose: gt`Responsibility`,
    flow: gt`Dependencies`,
    boundary: gt`Edge cases`,
    transfer: gt`Putting it together`,
  };
  const ratings = [
    gt`New to me`,
    gt`I recognize it`,
    gt`I can follow along`,
    gt`I need some help`,
    gt`I can do it independently`,
    gt`I can teach it and handle exceptions`,
  ];
  const skill = lesson?.queue[0];
  const last = lesson?.reflections.find((entry) => entry.skill === skill);
  const name = source.symbols[0] || source.title || source.path;
  const dependency = source.imports[0];
  const question = skill && lesson && questionFor(gt, skill, name, dependency, lesson);
  const plan = lesson ? reviewPlan(lesson, head, now) : [];
  const phase =
    lesson?.mode === "mixed"
      ? gt`Mixed review`
      : lesson?.mode === "review"
        ? gt`Practice`
        : gt`Initial check`;
  function start(next: Lesson) {
    remember();
    setChecking(false);
    setNow(Date.now());
    save(next);
  }
  const progress = lesson && (
    <div className="grid gap-2 text-xs">
      <p className="text-muted-foreground">{gt`Your latest self-assessments. Review after a day, or a week if you felt independent.`}</p>
      {plan.map(({ skill: topic, last: entry, due }, index) => (
        <div key={topic} className="grid gap-1 border-t pt-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="font-medium">{labels[topic]}</span>
            {entry ? (
              <span aria-label={ratings[entry.level]} className="font-mono tabular-nums">
                {"█".repeat(entry.level)}
                {"░".repeat(5 - entry.level)} {entry.level}/5
              </span>
            ) : (
              <span className="text-muted-foreground">{gt`Not assessed`}</span>
            )}
            {!skill && !lesson.paused && (
              <Button
                variant={index === 0 ? "default" : "outline"}
                size="compact"
                onClick={() => start({ ...lesson, mode: "review", queue: [topic] })}
              >
                {due ? gt`Review due` : index === 0 ? gt`Practice next` : gt`Practice`}
              </Button>
            )}
          </div>
          {entry && (
            <details>
              <summary className="cursor-pointer text-muted-foreground">
                {gt`Last reflection`} · {entry.head.slice(0, 8)}
              </summary>
              <p className="my-1 font-medium">{entry.question}</p>
              <p className="whitespace-pre-wrap">{entry.answer}</p>
            </details>
          )}
        </div>
      ))}
    </div>
  );

  if (clearing)
    return (
      <>
        <p>{gt`Erase the answers and progress for this file on this device?`}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="compact"
            variant="destructive"
            onClick={() => {
              save(null);
              setClearing(false);
            }}
          >{gt`Erase progress`}</Button>
          <Button
            size="compact"
            variant="ghost"
            onClick={() => setClearing(false)}
          >{gt`Cancel`}</Button>
        </div>
      </>
    );
  if (!lesson || lesson.paused || !skill || !question)
    return (
      <>
        <h3 className="font-medium">
          {lesson && !lesson.paused ? gt`Topic progress` : gt`Open-book self-check`}
        </h3>
        {!lesson && (
          <p>{gt`Start with three questions, one at a time. Look at the code whenever you like, then rate your own understanding.`}</p>
        )}
        <p className="text-xs text-muted-foreground">{gt`Drafts and reflections stay on this device. No automatic grading or messages.`}</p>
        {progress}
        <div className="flex flex-wrap gap-2">
          {!lesson || lesson.paused ? (
            <Button
              size="compact"
              onClick={() => start(lesson ? { ...lesson, paused: false } : initialLesson)}
            >
              {lesson ? gt`Resume` : gt`Start self-check`}
            </Button>
          ) : (
            <Button
              size="compact"
              variant="outline"
              onClick={() =>
                start({ ...lesson, mode: "mixed", queue: [...diagnostic, "transfer"] })
              }
            >
              {gt`Start mixed review`}
            </Button>
          )}
          {lesson && (
            <Button
              size="compact"
              variant="ghost-destructive"
              onClick={() => setClearing(true)}
            >{gt`Erase progress…`}</Button>
          )}
        </div>
      </>
    );

  function finish(level?: (typeof levels)[number]) {
    if (!lesson || !question) return;
    const at = Date.now();
    setNow(at);
    setChecking(false);
    save(advance(lesson, level === undefined ? undefined : { level, at, question, head }));
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
        <span>
          {phase} · {labels[skill]} {lesson.mode === "diagnostic" && `${4 - lesson.queue.length}/3`}
        </span>
        <Button
          size="compact"
          variant="ghost"
          onClick={() => save({ ...lesson, paused: true })}
        >{gt`Pause`}</Button>
      </div>
      {last && last.head !== head && (
        <p className="text-xs text-warning-foreground">{gt`The revision changed since your last answer. Check the current source.`}</p>
      )}
      <h3 aria-live="polite" className="font-medium leading-relaxed">
        {question}
      </h3>
      <details
        key={question}
        open={checking}
        className="min-w-0 rounded-lg bg-muted/50 p-2 text-xs"
      >
        <summary className="cursor-pointer text-muted-foreground">
          {gt`Source evidence`} · {source.path}:{source.line}
        </summary>
        {source.snippet && (
          <pre dir="ltr" className="my-2 max-h-56 overflow-auto select-text">
            <code>{source.snippet}</code>
          </pre>
        )}
        <Button
          size="compact"
          variant="link"
          onClick={() => onSource(source.path)}
        >{gt`Open source`}</Button>
      </details>
      <Textarea
        size="sm"
        rows={4}
        aria-label={gt`Your reasoning`}
        placeholder={gt`Explain in your own words. Cite a line if it helps.`}
        value={lesson.draft}
        onChange={(event) => save({ ...lesson, draft: event.target.value })}
      />
      {checking ? (
        <>
          <p className="text-xs text-muted-foreground">{gt`Compare your explanation with the code. Choose your own level to save and continue.`}</p>
          <Select<number>
            value={null}
            onValueChange={(value) => {
              const rating = levels.find((level) => level === value);
              if (rating !== undefined && lesson.draft.trim()) finish(rating);
            }}
            disabled={!lesson.draft.trim()}
          >
            <SelectTrigger size="sm" aria-label={gt`Self-assessment`}>
              <SelectValue placeholder={gt`Choose your level`} />
            </SelectTrigger>
            <SelectPopup>
              {levels.map((level) => (
                <SelectItem key={level} value={level}>
                  {level} · {ratings[level]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </>
      ) : null}
      <div className="flex flex-wrap gap-1">
        {!checking && (
          <Button
            size="compact"
            disabled={!lesson.draft.trim()}
            onClick={() => setChecking(true)}
          >{gt`Check against source`}</Button>
        )}
        {!lesson.narrow && lesson.mode !== "diagnostic" && (
          <Button
            variant="outline"
            size="compact"
            onClick={() => {
              setChecking(false);
              save({ ...lesson, narrow: true });
            }}
          >{gt`Narrow the question`}</Button>
        )}
        <Button size="compact" variant="ghost" onClick={() => finish()}>{gt`Skip`}</Button>
        <Button
          size="compact"
          variant="ghost"
          onClick={() =>
            onAsk(
              `Explore ${source.path}:${source.line} with me, open book. Ask one Socratic question at a time and wait for my reasoning. Probe gaps with narrower questions and use source lines as evidence. Start here: ${question}`,
            )
          }
        >{gt`Draft question for Agent`}</Button>
      </div>
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">{gt`Topic progress`}</summary>
        {progress}
      </details>
    </>
  );
}

function questionFor(
  gt: ReturnType<typeof useGT>,
  skill: Skill,
  name: string,
  dependency: string | undefined,
  lesson: Lesson,
) {
  if (lesson.narrow) return gt`Which single line best supports your prediction about ${{ name }}?`;
  if (skill === "transfer")
    return gt`How would you test a change to ${{ name }} that preserves normal behavior but breaks an edge case for a caller?`;
  if (lesson.mode === "diagnostic") {
    if (skill === "purpose")
      return gt`What responsibility would go unfulfilled if ${{ name }} disappeared?`;
    if (skill === "flow")
      return dependency
        ? gt`How does ${{ dependency }} affect what ${{ name }} can do?`
        : gt`What relies on the result or behavior of ${{ name }}?`;
    return gt`What unusual input or situation would expose an assumption in ${{ name }}?`;
  }
  if (lesson.mode === "mixed") {
    if (skill === "purpose")
      return gt`How would you explain the limits of ${{ name }} to a new contributor?`;
    if (skill === "flow")
      return gt`Which other part of the project would first notice a behavior change in ${{ name }}?`;
    return gt`Which concrete example would disprove a claim that ${{ name }} works in every case?`;
  }
  if (skill === "purpose")
    return gt`What change would belong outside ${{ name }}, based on the code?`;
  if (skill === "flow")
    return gt`If a dependency of ${{ name }} stopped working, what effect would you expect to see first?`;
  return gt`How could you distinguish a handled edge case in ${{ name }} from a failure using a test?`;
}
