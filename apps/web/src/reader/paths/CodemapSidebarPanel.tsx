import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { MapIcon, PencilIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import type { ReaderNavigationProps } from "../readerContent";
import { codemapList, saveCodemap } from "./commands";

export function CodemapSidebarPanel({ workspace, open }: ReaderNavigationProps) {
  const gt = useGT();
  const { environmentId, threadId } = workspace.threadRef;
  const list = useEnvironmentQuery(
    codemapList({ environmentId, input: { threadId, projectId: workspace.projectId } }),
  );
  const changeTitle = useAtomCommand(saveCodemap);
  const canWrite = useAtomValue(saveCodemap.permissionAtom(environmentId));
  const [filter, setFilter] = useState("");
  const [rename, setRename] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState("");

  const items = list.data ?? [];
  const query = filter.trim().toLowerCase();
  const visible = query
    ? items.filter(
        (item) =>
          item.title.toLowerCase().includes(query) || item.question.toLowerCase().includes(query),
      )
    : items;

  async function commitRename() {
    if (!rename || !rename.title.trim()) return;
    setError("");
    const result = await changeTitle({
      environmentId,
      input: {
        threadId,
        projectId: workspace.projectId,
        tourId: rename.id,
        title: rename.title.trim(),
      },
    });
    if (result._tag === "Success") setRename(null);
    else setError(gt`Could not rename map.`);
  }

  return (
    <section
      aria-label={gt`Code maps`}
      className="flex min-h-0 flex-1 flex-col overflow-hidden text-sm"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          <MapIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{gt`Code maps`}</span>
        </div>
        <Button size="xs" variant="secondary" onClick={() => open({ kind: "codemaps" })}>
          <PlusIcon />
          {gt`New`}
        </Button>
      </header>

      {items.length >= 4 && (
        <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2">
          <Input
            size="sm"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={gt`Filter code maps`}
            aria-label={gt`Filter code maps`}
          />
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        {list.error && (
          <p role="alert" className="px-2 py-1 text-xs text-destructive">
            {list.error}
          </p>
        )}
        {error && (
          <p role="alert" className="px-2 py-1 text-xs text-destructive">
            {error}
          </p>
        )}
        {!list.error && items.length === 0 && (
          <div className="space-y-3 rounded-lg border border-dashed border-sidebar-border p-3 text-xs">
            <p className="leading-relaxed text-muted-foreground">
              {gt`Generate interactive step-by-step code maps from questions or selected symbols.`}
            </p>
            <Button size="xs" variant="default" onClick={() => open({ kind: "codemaps" })}>
              <PlusIcon />
              {gt`Create code map`}
            </Button>
          </div>
        )}
        {!list.error && items.length > 0 && visible.length === 0 && (
          <p className="px-2 py-3 text-xs text-muted-foreground">{gt`No matching code maps.`}</p>
        )}
        {visible.map((item) => (
          <div
            key={item.id}
            className="group rounded-md border border-transparent px-2 py-1.5 transition-colors hover:border-sidebar-border hover:bg-accent/60"
          >
            {rename?.id === item.id ? (
              <div className="space-y-1.5">
                <Input
                  aria-label={gt`Title`}
                  value={rename.title}
                  onChange={(event) => setRename({ ...rename, title: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void commitRename();
                    if (event.key === "Escape") setRename(null);
                  }}
                />
                <div className="flex items-center gap-1">
                  <Button
                    size="xs"
                    disabled={!rename.title.trim()}
                    onClick={() => void commitRename()}
                  >
                    {gt`Save`}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setRename(null)}>
                    {gt`Cancel`}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-1.5">
                <button
                  type="button"
                  className="min-w-0 flex-1 space-y-0.5 text-left"
                  onClick={() => open({ kind: "tour", tourId: item.id })}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {item.title}
                    </span>
                    {item.temporary && <Badge variant="outline">{gt`Temporary`}</Badge>}
                  </div>
                  {item.question && (
                    <span className="line-clamp-2 block text-2xs leading-relaxed text-muted-foreground">
                      {item.question}
                    </span>
                  )}
                </button>
                {!item.temporary && canWrite && (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Rename`}
                    onClick={() => setRename({ id: item.id, title: item.title })}
                  >
                    <PencilIcon />
                  </Button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
