import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useReading } from "../cards/readerCards";
import { LegendList } from "@legendapp/list/react";
import type { ReaderModel, ReaderModelRow } from "@t3tools/contracts";
import { msg, useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  GitBranchIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { cn } from "../../lib/utils";
import {
  type ModelProps,
  type ModelRef,
  nodeRef,
  reviewQueue,
  statusStyle,
  statusText,
  useModel,
} from "./model";

const statusDots = {
  confirmed: "bg-success",
  draft: "border border-muted-foreground",
  "needs-review": "bg-warning",
  stale: "bg-destructive",
  disputed: "bg-destructive",
  source: "bg-muted-foreground/50",
};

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
  tour: "intent",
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
  activeId,
  refresh,
  maximized,
  open,
}: {
  model: ReaderModel;
  activeId: string | undefined;
  refresh: () => void;
  maximized: boolean;
  open: ModelProps["open"];
}) {
  const gt = useGT();
  const m = useMessages();
  const [collapsed, setCollapsed] = useState(
    () => new Set<string>(maximized ? [] : ["node:architecture", "flow", "data"]),
  );
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"draft" | "stale" | null>(null);
  const needle = query.trim().toLowerCase();
  const reviewing = reviewQueue(model).length;
  const stale = model.nodes.filter((n) => n.status === "stale").length;
  const confirmed = model.nodes.filter((n) => n.status === "confirmed").length;
  const drafts = model.nodes.filter((n) => n.status === "draft").length;
  const denominator = confirmed + reviewing - drafts;
  const health = denominator ? Math.round((100 * confirmed) / denominator) + "%" : "–";
  const deviations = model.edges.filter((e) => e.kind === "divergent").length;
  const hasMatrix = model.modules.length > 0 || model.edges.length > 0;
  const hasHotspots = model.hotspots.length > 0 || model.temporalCouplings.length > 0;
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
    const fold = children.has(node.id) || node.steps.length > 1;
    rows.push({ key, depth, title: node.title, node, ref, fold });
    if (!needle && !filter && collapsed.has(key)) return;
    for (const child of children.get(node.id) ?? []) addNode(child, depth + 1);
    if (node.steps.length > 1)
      node.steps.forEach((title, i) =>
        rows.push({ key: key + ":" + i, depth: depth + 1, title: i + 1 + ". " + title, ref }),
      );
  }
  for (const section of Object.keys(sections) as Section[]) {
    const nodes = matching.filter((n) => groups[n.kind] === section);
    const diagrams = section === "architecture" && hasMatrix && !filter && !needle;
    if (!nodes.length && !diagrams) continue;
    rows.push({ key: section, depth: 0, title: m(sections[section]), fold: true });
    if (!needle && !filter && collapsed.has(section)) continue;
    if (diagrams)
      rows.push({
        key: "matrix",
        depth: 1,
        title: deviations
          ? gt`Dependency matrix · ${{ count: deviations }} deviations`
          : gt`Dependency matrix`,
        ref: { kind: "diagram", diagram: "architecture" },
      });
    for (const node of nodes) {
      const parent = node.parentId ? lookup.get(node.parentId) : null;
      if (!parent || groups[parent.kind] !== section) addNode(node, 1);
    }
  }
  if (hasHotspots && !filter && !needle)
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
  const size = maximized ? 56 : 32;
  return (
    <>
      <header className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 px-2 text-xs">
        <h3 className="shrink-0 font-semibold">{gt`Contents`}</h3>
        {model.branch && (
          <span
            aria-label={model.branch}
            className="flex min-w-0 flex-1 basis-10 items-center gap-1 text-muted-foreground"
          >
            <GitBranchIcon className="size-3 shrink-0 text-muted-foreground" />
            <span className="truncate">{model.branch}</span>
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {reviewing > 0 && (
            <Button size="micro" variant="warning-outline" onClick={() => open({ kind: "review" })}>
              {drafts === reviewing
                ? gt`Drafts · ${{ count: drafts }}`
                : gt`Needs review · ${{ count: reviewing - drafts }}`}
            </Button>
          )}
          <Menu>
            <MenuTrigger
              render={<Button size="icon-xs" variant="ghost-muted" aria-label={gt`Page options`} />}
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {denominator > 0 && (
                <p className="px-2 py-1 text-xs text-muted-foreground">{gt`Health · ${{ health }}`}</p>
              )}
              {!reviewing && (
                <MenuItem onClick={() => open({ kind: "review" })}>{gt`Review queue`}</MenuItem>
              )}
              {drafts > 0 && (
                <MenuItem
                  onClick={() => setFilter("draft")}
                >{gt`Drafts · ${{ count: drafts }}`}</MenuItem>
              )}
              {stale > 0 && (
                <MenuItem
                  onClick={() => setFilter("stale")}
                >{gt`Stale · ${{ count: stale }}`}</MenuItem>
              )}
              {!hasMatrix && (
                <MenuItem
                  onClick={() => open({ kind: "diagram", diagram: "architecture" })}
                >{gt`Dependency matrix`}</MenuItem>
              )}
              {!hasHotspots && (
                <MenuItem
                  onClick={() => open({ kind: "diagram", diagram: "hotspots" })}
                >{gt`Change hotspots`}</MenuItem>
              )}
              <MenuItem onClick={refresh}>
                <RefreshCwIcon />
                {gt`Reload model`}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </header>
      {(model.nodes.length > 0 || filter || query) && (
        <div className="flex max-w-lg items-center gap-1 px-2">
          <Input
            size="compact"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={gt`Find a page`}
            aria-label={gt`Find a page`}
          />
          {filter && (
            <Button size="compact" variant="secondary" onClick={() => setFilter(null)}>
              {m(statusText[filter])}
              <XIcon />
            </Button>
          )}
        </div>
      )}
      {model.nodes.every((node) => node.status === "source") && (
        <p className="max-w-md px-3 text-xs leading-relaxed text-muted-foreground">
          {gt`Generate a Wiki to see how the code is organized and follow key flows.`}
        </p>
      )}
      {rows.length === 0 ? (
        needle || filter ? (
          <p className="px-3 text-xs text-muted-foreground">{gt`No matching pages.`}</p>
        ) : null
      ) : (
        <div className="min-h-24 flex-1 overflow-hidden">
          <LegendList<Row>
            className="h-full min-h-0 overflow-x-hidden overscroll-y-contain"
            recycleItems={false}
            showsHorizontalScrollIndicator={false}
            data={rows}
            keyExtractor={(row) => row.key}
            estimatedItemSize={size}
            getFixedItemSize={() => size}
            renderItem={({ item }) => {
              const { node, ref, key, fold } = item;
              const selected = !!node && node.id === activeId;
              const Icon = collapsed.has(key) ? ChevronRightIcon : ChevronDownIcon;
              return (
                <div
                  className={cn(
                    "flex items-center gap-1 rounded-md pr-2 hover:bg-accent",
                    maximized && !ref && "bg-muted/50",
                    selected && "bg-accent font-medium text-accent-foreground",
                  )}
                  style={{ height: size, paddingLeft: 8 + Math.min(6, item.depth) * 14 }}
                >
                  {fold && ref ? (
                    <Button
                      size="icon-micro"
                      variant="ghost-muted"
                      aria-expanded={!collapsed.has(key)}
                      aria-label={gt`Show or hide subpages of ${{ title: item.title }}`}
                      onClick={() => toggle(key)}
                    >
                      <Icon />
                    </Button>
                  ) : null}
                  <button
                    type="button"
                    aria-expanded={fold && !ref ? !collapsed.has(key) : undefined}
                    aria-current={selected ? "page" : undefined}

                    className="flex h-full min-w-0 flex-1 items-center gap-2 text-left text-sm"
                    onClick={() => (ref ? open(ref) : toggle(key))}
                  >
                    {!ref ? <Icon className="size-3 shrink-0 text-muted-foreground" /> : null}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className={item.depth === 0 ? "truncate font-semibold" : "truncate"}>
                        {item.title}
                      </span>
                      {node && maximized ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {node.summary}
                        </span>
                      ) : null}
                    </span>
                    {node && maximized ? (
                      <Badge size="sm" variant={statusStyle[node.status]}>
                        {m(statusText[node.status])}
                      </Badge>
                    ) : node ? (
                      <span
                        role="img"
                        aria-label={m(statusText[node.status])}
                        className={cn("size-1.5 shrink-0 rounded-full", statusDots[node.status])}
                      />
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
  const [reading] = useReading(scopedThreadKey(workspace.threadRef));
  const active = reading?.stack[reading.index];
  return (
    <section className="flex min-h-52 flex-1 flex-col gap-2 py-2">
      {error ? (
        <div className="flex items-center gap-1 px-3">
          <p
            role="alert"
            className="min-w-0 flex-1 text-xs wrap-anywhere text-destructive-foreground"
          >
            {error}
          </p>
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
      ) : null}
      {data ? (
        <NavTree
          key={workspace.workspaceRoot}
          model={data}
          activeId={active && "nodeId" in active ? active.nodeId : undefined}
          refresh={refresh}
          maximized={maximized}
          open={open}
        />
      ) : !error ? (
        <p className="px-3 text-xs text-muted-foreground">{gt`Loading model…`}</p>
      ) : null}
    </section>
  );
}
