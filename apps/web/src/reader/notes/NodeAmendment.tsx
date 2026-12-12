import { useAtomValue } from "@effect/atom-react";
import type { ReaderNoteSelection } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { findNode, nodeQuery, reviewCommand, target, useModel } from "../model/model";
import type { NoteProps } from "./notes";

export function NodeAmendment({
  workspace,
  open,
  nodeId,
  summary,
  evidence,
  close,
  onSaved,
}: Pick<NoteProps, "workspace" | "open"> & {
  nodeId: string | undefined;
  summary?: string;
  evidence?: ReaderNoteSelection;
  close: () => void;
  onSaved?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [id, setId] = useState(nodeId ?? "");
  const [query, setQuery] = useState("");
  const [claim, setClaim] = useState(summary ?? "");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const { environmentId, input } = target(workspace);
  const { data: model, refresh, error: modelError } = useModel(workspace);
  const selected = model && findNode(model, id.trim());
  const search = query.trim().toLowerCase();
  const exact = model && findNode(model, query.trim());
  const matches = exact
    ? [exact]
    : !selected && model
      ? model.nodes
          .filter(
            (page) =>
              page.title.toLowerCase().includes(search) ||
              page.id.toLowerCase().includes(search) ||
              page.aliases.some((alias) => alias.toLowerCase().includes(search)),
          )
          .slice(0, 5)
      : [];
  const {
    data: node,
    error: nodeError,
    refresh: retryNode,
  } = useEnvironmentQuery(
    selected && model
      ? nodeQuery({
          environmentId,
          input: { ...input, nodeId: selected.id, snapshot: model.snapshot },
        })
      : null,
    useMessages(),
  );
  const writable = useAtomValue(reviewCommand.permissionAtom(environmentId));
  const submit = useAtomCommand(reviewCommand, { reportFailure: false });
  const ready =
    writable &&
    node &&
    node.id === selected?.id &&
    node.status !== "source" &&
    node.status !== "disputed" &&
    (evidence || claim.trim());
  async function confirm() {
    if (!ready || !node || pending) return;
    setPending(true);
    const result = await submit({
      environmentId,
      input: {
        ...input,
        nodeId: node.id,
        version: node.version,
        action: "amend",
        ...(evidence ? { evidence } : { summary: claim.trim() }),
      },
    });
    if (result._tag === "Failure") {
      setPending(false);
      setFailed(true);
      refresh();
      return;
    }
    close();
    onSaved?.();
    open({ kind: "wiki-page", nodeId: node.id });
  }
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2 text-xs wrap-anywhere">
      <h3 className="text-sm font-medium">
        {evidence ? gt`Add evidence to a Wiki page` : gt`Propose a page summary`}
      </h3>
      {selected ? (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <strong>{selected.title || selected.id}</strong>
            <Button
              size="xs"
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setId("");
                setQuery("");
              }}
            >{gt`Change page`}</Button>
          </div>
          <p className="max-h-24 overflow-auto text-muted-foreground">{selected.summary}</p>
        </div>
      ) : (
        <label className="grid min-w-0 gap-1">
          {gt`Wiki page`}
          <Input
            size="compact"
            disabled={pending}
            placeholder={gt`Search by page title or ID`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      {modelError || nodeError ? (
        <div role="alert" className="flex flex-wrap items-center gap-1">
          {gt`Could not load the Wiki page.`}
          <Button
            size="xs"
            variant="outline"
            onClick={modelError ? refresh : retryNode}
          >{gt`Retry`}</Button>
        </div>
      ) : !model || (selected && !node) ? (
        <p role="status">{gt`Loading Wiki…`}</p>
      ) : !selected ? (
        <div className="grid min-w-0 grid-cols-1">
          {matches.map((page) => (
            <button
              key={page.id}
              type="button"
              className="truncate rounded-md px-2 py-1.5 text-start hover:bg-accent"
              aria-description={page.id}
              onClick={() => setId(page.id)}
            >
              {page.title || page.id}
            </button>
          ))}
          {!matches.length && (
            <p className="text-muted-foreground">
              {model.nodes.length
                ? gt`No matching pages.`
                : gt`Generate a Wiki before adding a suggestion.`}
            </p>
          )}
        </div>
      ) : !writable || node?.status === "source" || node?.status === "disputed" ? (
        <p className="text-warning-foreground">{gt`This page cannot be edited.`}</p>
      ) : null}
      {evidence?.kind === "code" ? (
        <pre className="max-h-40 overflow-auto rounded-md bg-muted/50 p-2 whitespace-pre-wrap">
          {evidence.path} · {evidence.range.join("–")}
          {"\n"}
          {evidence.snippet}
        </pre>
      ) : (
        <Textarea
          maxLength={8192}
          value={claim}
          disabled={pending}
          aria-label={gt`Proposed summary`}
          onChange={(e) => setClaim(e.target.value)}
        />
      )}
      <p className="text-muted-foreground">{gt`Confirming writes this change to the repository and its review log.`}</p>
      {failed && (
        <p role="alert">{gt`Could not save. Check the page and selection before retrying.`}</p>
      )}
      <div className="flex flex-wrap justify-end gap-1">
        <Button size="xs" variant="ghost" disabled={pending} onClick={close}>{gt`Cancel`}</Button>
        <Button
          size="xs"
          disabled={!ready || pending}
          onClick={() => void confirm()}
        >{gt`Confirm change`}</Button>
      </div>
    </div>
  );
}
