import type { ReaderModel, ReaderModelNode } from "@t3tools/contracts";
import DOMPurify from "dompurify";
import { msg, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { Button, InlineButton } from "../../components/ui/button";
import { useRightPanelStore } from "../../rightPanelStore";
import { displayName } from "../cards/readerText";
import { keyedRows, findNode, type ModelProps, nodeRef } from "./model";

const kinds = {
  divergent: {
    label: msg("Deviation"),
    mark: "!",
    style: "bg-destructive/15 text-destructive-foreground",
  },
  absent: {
    label: msg("Missing"),
    mark: "–",
    style: "border border-dashed border-warning text-warning-foreground",
  },
  convergent: { label: msg("Aligned"), mark: "●", style: "bg-success/10 text-success-foreground" },
};
const windowSize = 20;
export function Architecture({ model, open }: { model: ReaderModel; open: ModelProps["open"] }) {
  const gt = useGT();
  const m = useMessages();
  const [row, setRow] = useState(0);
  const [col, setCol] = useState(0);
  const ids = [
    ...new Set([...model.modules.map((m) => m.id), ...model.edges.flatMap((e) => [e.from, e.to])]),
  ];
  const titles = new Map(model.modules.map((mod) => [mod.id, mod.title]));
  const edges = new Map(model.edges.map((edge) => [edge.from + "\0" + edge.to, edge]));
  const columns = ids.slice(col, col + windowSize);
  const labelFor = (kind: string) =>
    model.inferred && kind === "convergent"
      ? gt`Detected dependency`
      : m(kinds[kind as keyof typeof kinds].label);
  function moduleLink(id: string) {
    const target =
      findNode(model, id) ??
      findNode(model, "module." + id) ??
      model.nodes.find((n) => n.kind === "module" && n.title === titles.get(id));
    const title = displayName(titles.get(id) ?? target?.title ?? id, gt`Module`);
    return target ? (
      <InlineButton onClick={() => open(nodeRef(target))}>
        <span className="max-w-40 whitespace-normal wrap-anywhere">{title}</span>
      </InlineButton>
    ) : (
      title
    );
  }
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">{gt`Dependency matrix`}</h2>
      {model.inferred ? (
        <p className="rounded-md bg-muted/60 px-3 py-2 text-sm leading-relaxed">{gt`These dependencies were inferred from the code. There are no design rules to compare them with.`}</p>
      ) : null}
      {ids.length ? (
        <p className="text-sm text-muted-foreground">{gt`Rows depend on columns. Select a module to read its page.`}</p>
      ) : null}
      <div className="flex flex-wrap gap-3 text-xs">
        {Object.entries(kinds)
          .filter(
            ([kind]) =>
              ids.length &&
              (!model.inferred ||
                kind === "convergent" ||
                model.edges.some((e) => e.kind === kind)),
          )
          .map(([kind, item]) => (
            <span key={kind}>
              <span className={item.style + " mr-1 inline-block w-5 rounded text-center"}>
                {item.mark}
              </span>
              {labelFor(kind)} · {model.edges.filter((e) => e.kind === kind).length}
            </span>
          ))}
      </div>
      {ids.length > windowSize ? (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!row}
            onClick={() => setRow(row - windowSize)}
          >{gt`Previous rows`}</Button>
          <Button
            variant="outline"
            size="sm"
            disabled={row + windowSize >= ids.length}
            onClick={() => setRow(row + windowSize)}
          >{gt`Next rows`}</Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!col}
            onClick={() => setCol(col - windowSize)}
          >{gt`Previous columns`}</Button>
          <Button
            variant="outline"
            size="sm"
            disabled={col + windowSize >= ids.length}
            onClick={() => setCol(col + windowSize)}
          >{gt`Next columns`}</Button>
        </div>
      ) : null}
      {ids.length ? (
        <div className="max-h-96 overflow-auto rounded-lg border border-border">
          <table className="w-full border-separate border-spacing-1 text-xs">
            <caption className="sr-only">{gt`Dependency matrix`}</caption>
            <thead className="sticky top-0 z-10 bg-background">
              <tr>
                <th
                  className="sticky start-0 bg-background p-2 text-start"
                  scope="col"
                >{gt`Module`}</th>
                {columns.map((id) => (
                  <th className="min-w-16 p-2" scope="col" key={id}>
                    {moduleLink(id)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ids.slice(row, row + windowSize).map((from) => (
                <tr key={from}>
                  <th className="sticky start-0 bg-background p-2 text-start" scope="row">
                    {moduleLink(from)}
                  </th>
                  {columns.map((to) => {
                    const edge = edges.get(from + "\0" + to);
                    const item = edge ? kinds[edge.kind] : null;
                    return (
                      <td
                        key={to}
                        aria-label={edge?.rule ?? (edge ? labelFor(edge.kind) : undefined)}

                        className={
                          "h-7 min-w-8 rounded text-center " + (item?.style ?? "bg-muted/40")
                        }
                      >
                        {item?.mark}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-muted-foreground">{gt`Generate the Wiki to see which modules depend on each other.`}</p>
      )}
      <ul className="divide-y divide-border text-xs">
        {model.edges
          .filter((e) => e.kind !== "convergent")
          .map((e) => (
            <li key={e.from + "→" + e.to} className="flex flex-wrap items-center gap-2 py-1">
              <span className={kinds[e.kind].style}>{m(kinds[e.kind].label)}</span>
              {moduleLink(e.from)} → {moduleLink(e.to)}
              <code>{e.rule}</code>
            </li>
          ))}
      </ul>
    </section>
  );
}

export function Hotspots({
  model,
  workspace,
}: {
  model: ReaderModel;
  workspace: ModelProps["workspace"];
}) {
  const gt = useGT();
  function file(path: string) {
    return (
      <InlineButton
        onClick={() => useRightPanelStore.getState().openFile(workspace.threadRef, path)}
      >
        <span className="text-start font-mono whitespace-normal wrap-anywhere">{path}</span>
      </InlineButton>
    );
  }

  return (
    <section className="space-y-4 overflow-x-auto">
      <h2 className="text-lg font-semibold">{gt`Change hotspots`}</h2>
      {model.historyDisabled ? (
        <p className="text-muted-foreground">{gt`There is not enough Git history to rank changes.`}</p>
      ) : model.hotspots.length ? (
        <>
          <p className="text-sm text-muted-foreground">{gt`Start with files that change often and have complex code. Select a file to inspect it.`}</p>
          <table className="w-full text-right text-xs tabular-nums [&_td]:px-2 [&_td]:py-2 [&_th]:px-2 [&_th]:pb-2 [&_th]:font-medium [&_th]:text-muted-foreground">
            <thead>
              <tr>
                <th className="text-left">{gt`File`}</th>
                <th>{gt`Changes`}</th>
                <th>{gt`Complexity`}</th>
                <th>{gt`Score`}</th>
              </tr>
            </thead>
            <tbody>
              {model.hotspots.map((h) => (
                <tr key={h.path} className="border-t border-border">
                  <td className="text-left">{file(h.path)}</td>
                  <td>{h.frequency}</td>
                  <td>{h.complexity}</td>
                  <td className="font-semibold">{h.score}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p>{gt`No hotspots found.`}</p>
      )}
      {model.temporalCouplings.length ? (
        <>
          <h3 className="font-medium">{gt`Files that change together`}</h3>
          <ol className="divide-y divide-border text-xs tabular-nums">
            {model.temporalCouplings.map((pair) => (
              <li
                className="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-2 py-2"
                key={pair.from + "→" + pair.to}
              >
                {file(pair.from)} ↔ {file(pair.to)}
                <span className="ml-auto">{gt`Commits · ${{ count: pair.commits }}`}</span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </section>
  );
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function label(value: unknown) {
  return String(value ?? "")
    .replace(/[\r\n;<>%]/g, " ")
    .slice(0, 120);
}
export function Sequence({
  node,
  model,
  open,
  select,
}: {
  node: ReaderModelNode;
  model: ReaderModel;
  open: ModelProps["open"];
  select: (step: number) => void;
}) {
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const site = node.call && node.evidence[node.call.site]?.anchor;
  const definition = node.call && node.evidence[node.call.definition]?.anchor;
  const steps: Record<string, unknown>[] =
    node.call && site?.type === "code" && definition?.type === "code"
      ? [{ from: site.path, to: definition.path, action: node.call.action }]
      : isObject(node.body) && Array.isArray(node.body.steps)
        ? node.body.steps.filter(isObject)
        : [];
  const actors = [...new Set(steps.flatMap((s) => [String(s.from), String(s.to)]))];
  const actorName = (id: string) =>
    displayName(
      findNode(model, id)?.title ?? model.modules.find((mod) => mod.id === id)?.title ?? id,
      gt`Module`,
    );
  const source = [
    "sequenceDiagram",
    ...actors.map((actor, i) => "participant P" + i + " as " + label(actorName(actor))),
    ...steps.map(
      (s, i) =>
        "P" +
        actors.indexOf(String(s.from)) +
        "->>P" +
        actors.indexOf(String(s.to)) +
        ": " +
        (i + 1) +
        ". " +
        label(s.action),
    ),
  ].join("\n");
  function mount(container: HTMLDivElement) {
    let disposed = false;
    let destroy: (() => void) | undefined;
    void loadPele()
      .then(async (pele) => {
        if (disposed) return;
        const diagram = await pele.mountAsync(container, source, {
          links: false,
          images: false,
          zoom: false,
          sanitize: (svg) =>
            DOMPurify.sanitize(svg, {
              FORBID_ATTR: ["href", "xlink:href", "src", "srcset"],
              FORBID_TAGS: ["a", "image", "foreignObject", "style"],
              USE_PROFILES: { svg: true, svgFilters: true },
              RETURN_DOM_FRAGMENT: true,
            }),
          onError: () => setFailed(true),
        });
        if (disposed) diagram.destroy();
        else destroy = () => diagram.destroy();
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    function click(event: MouseEvent) {
      const id =
        event.target instanceof Element
          ? event.target.closest("[data-id]")?.getAttribute("data-id")
          : null;
      if (!id) return;
      const index = Number(id.slice(1));
      if (id.startsWith("i") && steps[index]) select(index);
      if (id.startsWith("P")) {
        const actor = findNode(model, actors[index]);
        if (actor) open(nodeRef(actor));
      }
    }
    container.addEventListener("click", click);
    return () => {
      disposed = true;
      destroy?.();
      container.removeEventListener("click", click);
    };
  }
  if (!steps.length) return null;
  return (
    <figure className="space-y-2">
      <figcaption className="space-y-1">
        <h3 className="font-semibold">{gt`Sequence diagram`}</h3>
        <p className="text-xs text-muted-foreground">{gt`Follow the arrows in order. Select a linked step to inspect its source.`}</p>
      </figcaption>
      {!failed && actors.length <= 30 ? (
        <div
          ref={mount}
          className="chat-markdown-mermaid flex overflow-x-auto rounded-md border border-border p-3 [&_svg]:mx-auto [&_.pele-edge-label]:cursor-pointer"
        />
      ) : null}
      <ol className="space-y-1">
        {keyedRows(steps).map(({ value: step, key }, i) => (
          <li key={key}>
            <button
              disabled={
                !node.call &&
                !node.evidence.some((e) => e.step === i && e.anchor.type !== "external") &&
                !findNode(model, node.refs[i])
              }
              type="button"
              className="flex w-full flex-wrap items-baseline gap-x-2 rounded px-2 py-1 text-left text-sm enabled:cursor-pointer enabled:hover:bg-accent"
              onClick={() => select(i)}
            >
              <span className="font-mono text-xs text-muted-foreground">
                {i + 1}. {actorName(String(step.from ?? ""))} → {actorName(String(step.to ?? ""))}
              </span>
              <span>{String(step.action ?? "")}</span>
              {step.dataChange ? (
                <span className="text-xs text-muted-foreground">{String(step.dataChange)}</span>
              ) : null}
            </button>
          </li>
        ))}
      </ol>
    </figure>
  );
}

function loadPele() {
  return import("pele/lazy");
}
