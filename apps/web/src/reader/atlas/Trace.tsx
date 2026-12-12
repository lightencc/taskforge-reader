import { useGT } from "gt-react";
import { GitForkIcon } from "lucide-react";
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
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { tracePoints, type Evidence, type TracePoint } from "./Trace.logic";

interface Props {
  path: string;
  text: string;
  scope: string;
  head: string;
  onLine: (line: number) => void;
  onAsk: (text: string) => void;
  onSave: (title: string, body: string) => void;
}

type GT = ReturnType<typeof useGT>;

function short(text: string) {
  return text.length > 140 ? text.slice(0, 139) + "…" : text;
}

function describe(gt: GT, item: Evidence) {
  const code = short(item.code);
  switch (item.kind) {
    case "write": {
      const assignment = /^([\w$.]+)\s*=\s*(.+)$/.exec(code);
      return assignment
        ? gt`Set ${{ name: assignment[1]! }} to ${{ value: assignment[2]! }}.`
        : gt`Update the current value with ${{ code }}.`;
    }
    case "return":
      return code === "return"
        ? gt`Exit without returning a value.`
        : gt`Exit and return ${{ value: code.slice(6).trim() }}.`;
    case "throw":
      return gt`Signal an error here with ${{ code }}.`;
    case "call":
      return /(?:^|\.)(?:emit|dispatch|publish|send)\(/.test(code)
        ? gt`Possible event via ${{ code }}. Check the receiver to see what changes.`
        : gt`Call ${{ code }}. Its effect depends on the implementation.`;
    case "condition":
      return gt`Another decision depends on ${{ code }}. Explore it separately.`;
  }
}

function question(gt: GT, point: TracePoint) {
  const code = short(point.code);
  if (point.kind === "function") return gt`Inside ${{ code }}`;
  if (point.kind === "switch") return gt`Which value does ${{ code }} have?`;
  if (point.kind === "change") return code;
  const match = /^([\w$.]+)\s*([!=]==?)\s*([\w$.]+|"[^"]*"|'[^']*')$/.exec(code);
  if (match) {
    const name = match[1]!;
    const value = match[3]!;
    return match[2]!.startsWith("!")
      ? gt`Is ${{ name }} different from ${{ value }}?`
      : gt`Is ${{ name }} equal to ${{ value }}?`;
  }
  return gt`Does this condition hold? ${{ code }}`;
}

export function Trace(props: Props) {
  return <Walkthrough key={JSON.stringify([props.scope, props.head, props.path])} {...props} />;
}

function Walkthrough({ path, text, head, onSave, onAsk, onLine }: Props) {
  const gt = useGT();
  const points = tracePoints(path, text);
  const [selected, select] = useState("");
  const [branch, choose] = useState(0);
  const first = points.findIndex(
    (p) => p.choices.length > 1 && p.choices.every((c) => c.evidence.length),
  );
  const fallback = points.findIndex(
    (p) => (p.kind === "if" || p.kind === "switch") && p.choices.some((c) => c.evidence.length),
  );
  const index = selected ? Number(selected) : first >= 0 ? first : Math.max(0, fallback);
  const point = points[index];
  if (!point)
    return (
      <p className="text-xs text-muted-foreground">
        {gt`No clear branch, state change or function found here. Try an implementation file.`}
      </p>
    );

  const choice = point.choices[branch]!;
  const isTest = point.kind === "if";
  const isSwitch = point.kind === "switch";
  const options = [gt`Condition met`, gt`Not met`];
  const assumption = isTest ? options[branch] : isSwitch ? short(choice.code) : "";
  const context = point.owner && gt`Inside ${{ code: short(point.owner.code) }}`;
  const title = question(gt, point);
  const note = gt`Static approximation only. No code runs. Source order does not establish an execution path.`;
  const rows = choice.evidence.map((item) => ({
    line: item.line,
    text: describe(gt, item),
    nested:
      item.kind === "condition"
        ? points.findIndex(
            (p, i) => i > index && p.line === item.line && (p.kind === "if" || p.kind === "switch"),
          )
        : -1,
  }));
  if (!rows.length) {
    rows.push({
      line: choice.line,
      nested: -1,
      text:
        isTest && !choice.code
          ? gt`Skip this block. There is no explicit alternative here.`
          : gt`No direct outcome identified. Check the surrounding code.`,
    });
  }
  const details = [
    ...(point.owner ? [`${path}:${point.owner.line} · ${context}`] : []),
    `${path}:${point.line} · ${title}`,
    ...(assumption ? [`${path}:${choice.line} · ${assumption}`] : []),
    ...rows.map((row) => `${path}:${row.line} · ${row.text}`),
  ].join("\n");

  function pick(value: string) {
    if (!value) return;
    select(value);
    choose(0);
  }

  function link(line: number) {
    return (
      <Button
        variant="link"
        size="xs"
        aria-label={gt`Go to line ${{ line: String(line) }}`}
        onClick={() => onLine(line)}
      >
        L{line}
      </Button>
    );
  }

  return (
    <section className="grid min-w-0 grid-cols-1 gap-2 rounded-xl border border-border/70 p-3 text-sm wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-1.5 font-semibold">
          <GitForkIcon className="size-4" />
          {gt`What changes here?`}
        </h2>
        {points.length > 1 && (
          <div className="min-w-0 flex-[1_1_14rem]">
            <CatalogCombobox
              items={points.map((p, i) => ({
                id: String(i),
                name: `L${p.line} · ${p.owner ? p.owner.code + " · " : ""}${short(p.code)}`,
              }))}
              value={String(index)}
              onChange={pick}
              label={gt`Pick a condition, function or state change`}
              placeholder={gt`Find a code location`}
              showIds={false}
              empty={gt`No matching locations.`}
            />
          </div>
        )}
      </div>
      {point.owner && (
        <div className="flex items-baseline gap-1 text-xs text-muted-foreground">
          {link(point.owner.line)}
          {context}
        </div>
      )}
      {point.kind !== "change" && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <div className="flex min-w-0 flex-1 basis-44 items-baseline gap-1 font-medium">
            {link(point.line)}
            <span>{title}</span>
          </div>
          {isTest && (
            <ToggleGroup
              aria-label={title}
              value={[String(branch)]}
              onValueChange={([value]) => {
                if (value) choose(Number(value));
              }}
            >
              {options.map((option, i) => (
                <Toggle key={option} value={String(i)}>
                  {option}
                </Toggle>
              ))}
            </ToggleGroup>
          )}
          {isSwitch && (
            <div className="min-w-0 flex-[1_1_10rem]">
              <Select<number>
                value={branch}
                onValueChange={(value) => {
                  if (value !== null) choose(value);
                }}
              >
                <SelectTrigger size="sm" aria-label={title}>
                  <SelectValue>{assumption}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {point.choices.map((item, i) => (
                    <SelectItem key={`${item.line}:${item.code}`} value={i}>
                      <span className="block truncate">
                        L{item.line} · {short(item.code)}
                      </span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          )}
        </div>
      )}
      <ul
        aria-live="polite"
        className="grid gap-1 rounded-r-md border-l-2 border-primary/50 bg-muted/40 py-2 pr-2 pl-1"
      >
        {rows.map((row) => (
          <li key={`${row.line}:${row.text}`} className="flex items-baseline gap-1">
            {link(row.line)}
            {row.nested === -1 ? (
              <span>{row.text}</span>
            ) : (
              <div className="min-w-0">
                <Button variant="link" size="xs-multiline" onClick={() => pick(String(row.nested))}>
                  {row.text}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 flex-[1_1_16rem] text-xs text-muted-foreground">{note}</p>
        <Button
          size="compact"
          variant="ghost"
          onClick={() =>
            onAsk(
              gt`Explain the design and state changes at revision ${{ head }} in plain language. Check these assumptions against source lines and distinguish evidence from inference.\n${{ details }}`,
            )
          }
        >{gt`Ask about this path`}</Button>
        <Button
          size="compact"
          variant="outline"
          onClick={() =>
            onSave(
              short(`${path.split("/").at(-1)} · L${point.line} · ${assumption || title}`),
              `${head}\n${details}\n\n${note}`,
            )
          }
        >{gt`Save as topic`}</Button>
      </div>
    </section>
  );
}
