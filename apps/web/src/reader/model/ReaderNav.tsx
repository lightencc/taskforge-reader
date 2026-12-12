import { LegendList } from "@legendapp/list/react";
import type { ReaderModel, ReaderModelRow } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, GitBranchIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Badge } from "../../components/ui/badge";
import {
  type ModelProps,
  type ModelRef,
  nodeRef,
  statusStyle,
  statusText,
  useModel,
} from "./model";

const sections = {
  intent: msg("Intent and decisions"),
  architecture: msg("Architecture"),
  flow: msg("Flows"),
  data: msg("Data and states"),
};
type Section = keyof typeof sections;
const groups: Record<ReaderModelRow["kind"], Section> = {
  overview: "intent",
  intent: "intent",
  decision: "intent",
  invariant: "intent",
  module: "architecture",
  architecture: "architecture",
  flow: "flow",
  entity: "data",
  "state-machine": "data",
  tour: "flow",
};
interface Row {
  key: string;
  depth: number;
  title: string;
  node?: ReaderModelRow;
  ref?: ModelRef;
  fold?: boolean;
}
function NavTree({
  model,
  maximized,
  open,
}: {
  model: ReaderModel;
  maximized: boolean;
  open: ModelProps["open"];
}) {
  const gt = useGT();
  const m = useMessages();
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ReaderModelRow["status"] | null>(null);
  const needle = query.trim().toLowerCase();
  const reviewing = model.nodes.filter((n) => n.status === "needs-review").length;
  const stale = model.nodes.filter((n) => n.status === "stale").length;
  const confirmed = model.nodes.filter((n) => n.status === "confirmed").length;
  const drafts = model.nodes.filter((n) => n.status === "draft").length;
  const denominator = confirmed + reviewing + stale;
  const health = denominator ? Math.round((100 * confirmed) / denominator) + "%" : "–";
  const deviations = model.edges.filter((e) => e.kind === "divergent").length;
  const rows: Row[] = [];
  const matching = model.nodes.filter(
    (n) =>
      (!filter || n.status === filter) &&
      (!needle || [n.title, n.summary, n.id].some((v) => v.toLowerCase().includes(needle))),
  );
  const lookup = new Map(
    matching.flatMap((n) => [n.id, ...n.aliases].map((id) => [id, n] as const)),
  );
  const children = new Map<string, ReaderModelRow[]>();
  for (const node of matching) {
    const parent = node.parentId ? lookup.get(node.parentId) : null;
    if (!parent || groups[node.kind] !== groups[parent.kind]) continue;
    const list = children.get(parent.id) ?? [];
    list.push(node);
    children.set(parent.id, list);
  }
  const visited = new Set<string>();
  function addNode(node: ReaderModelRow, depth: number) {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    const ref = nodeRef(node);
    const key = "node:" + node.id;
    const fold = children.has(node.id) || node.steps.length > 0;
    rows.push({ key, depth, title: node.title, node, ref, fold });
    if (collapsed.has(key)) return;
    for (const child of children.get(node.id) ?? []) addNode(child, depth + 1);
    node.steps.forEach((title, i) =>
      rows.push({ key: key + ":" + i, depth: depth + 1, title: i + 1 + ". " + title, ref }),
    );
  }
  for (const section of Object.keys(sections) as Section[]) {
    const nodes = matching.filter((n) => groups[n.kind] === section);
    const diagrams = section === "architecture" && !filter && !needle;
    if (!nodes.length && !diagrams) continue;
    rows.push({ key: section, depth: 0, title: m(sections[section]), fold: true });
    if (collapsed.has(section)) continue;
    if (diagrams)
      rows.push({
        key: "matrix",
        depth: 1,
        title: gt`Dependency matrix · ${{ count: deviations }} deviations`,
        ref: { kind: "diagram", diagram: "architecture" },
      });
    for (const node of nodes) {
      const parent = node.parentId ? lookup.get(node.parentId) : null;
      if (!parent || groups[parent.kind] !== section) addNode(node, 1);
    }
  }
  if (!filter && !needle)
    rows.push({
      key: "hotspots",
      depth: 0,
      title: gt`Change hotspots`,
      ref: { kind: "diagram", diagram: "hotspots" },
    });
  function toggle(key: string) {
    const next = new Set(collapsed);
    if (!next.delete(key)) next.add(key);
    setCollapsed(next);
  }
  const size = maximized ? 48 : 30;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1 px-2 text-xs">
        <span className="mr-auto text-muted-foreground">{gt`Health · ${{ health }}`}</span>
        <Button
          size="micro"
          variant={reviewing ? "warning-outline" : "ghost-muted"}
          onClick={() => open({ kind: "review" })}
        >{gt`Needs review · ${{ count: reviewing }}`}</Button>
        <Button
          size="micro"
          aria-pressed={filter === "draft"}
          variant={filter === "draft" ? "secondary" : "ghost-muted"}
          onClick={() => setFilter(filter === "draft" ? null : "draft")}
        >{gt`Drafts · ${{ count: drafts }}`}</Button>
        {stale > 0 ? (
          <Button
            size="micro"
            variant="ghost-destructive"
            aria-pressed={filter === "stale"}
            onClick={() => setFilter(filter === "stale" ? null : "stale")}
          >{gt`Stale · ${{ count: stale }}`}</Button>
        ) : null}
      </div>
      <div className="px-2">
        <Input
          size="sm"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={gt`Find a page`}
          aria-label={gt`Find a page`}
        />
      </div>
      {rows.length === 0 ? (
        <p className="px-3 text-xs text-muted-foreground">{gt`No matching pages.`}</p>
      ) : (
        <div className="min-h-24 flex-1 overflow-hidden">
          <LegendList<Row>
            className="h-full min-h-0 overflow-x-hidden overscroll-y-contain"
            showsHorizontalScrollIndicator={false}
            data={rows}
            keyExtractor={(row) => row.key}
            estimatedItemSize={size}
            getFixedItemSize={() => size}
            renderItem={({ item }) => {
              const { node, ref, key, fold } = item;
              const Icon = collapsed.has(key) ? ChevronRightIcon : ChevronDownIcon;
              return (
                <div
                  className="flex items-center gap-1 rounded-md pr-2 hover:bg-accent"
                  style={{ height: size, paddingLeft: 6 + Math.min(6, item.depth) * 12 }}
                >
                  {fold && ref ? (
                    <Button
                      size="icon-micro"
                      variant="ghost-muted"
                      aria-expanded={!collapsed.has(key)}
                      aria-label={item.title}
                      onClick={() => toggle(key)}
                    >
                      <Icon />
                    </Button>
                  ) : null}
                  <button
                    type="button"
                    aria-expanded={fold && !ref ? !collapsed.has(key) : undefined}
                    className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-xs"
                    onClick={() => (ref ? open(ref) : toggle(key))}
                  >
                    {!ref ? <Icon className="size-3 shrink-0" /> : null}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className={item.depth === 0 ? "truncate font-medium" : "truncate"}>
                        {item.title}
                      </span>
                      {node && maximized ? (
                        <span className="truncate text-muted-foreground">{node.summary}</span>
                      ) : null}
                    </span>
                    {node ? (
                      <Badge size="sm" variant={statusStyle[node.status]}>
                        {m(statusText[node.status])}
                      </Badge>
                    ) : null}
                  </button>
                </div>
              );
            }}
          />
        </div>
      )}
    </>
  );
}
export function ReaderNav({ workspace, open, maximized }: ModelProps & { maximized: boolean }) {
  const gt = useGT();
  const { data, error, refresh, isPending } = useModel(workspace);
  return (
    <section className="flex h-full min-h-0 flex-col gap-2 py-1">
      <header className="flex items-center gap-2 px-2 text-xs">
        <strong className="min-w-0 truncate">{data?.project ?? gt`Repository`}</strong>
        {data?.branch ? (
          <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
            <GitBranchIcon className="size-3 shrink-0" />
            <span className="truncate">{data.branch}</span>
          </span>
        ) : null}
        <div className="ml-auto">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Reload model`}
            disabled={isPending}
            onClick={refresh}
          >
            <RefreshCwIcon />
          </Button>
        </div>
      </header>
      {error ? (
        <p role="alert" className="px-3 text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
      {data ? (
        <NavTree key={workspace.workspaceRoot} model={data} maximized={maximized} open={open} />
      ) : !error ? (
        <p className="px-3 text-xs text-muted-foreground">{gt`Loading model…`}</p>
      ) : null}
    </section>
  );
}
