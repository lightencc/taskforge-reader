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
  const [claim, setClaim] = useState(summary ?? "");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const { environmentId, input } = target(workspace);
  const { data: model, refresh } = useModel(workspace);
  const selected = model && findNode(model, id.trim());
  const { data: node } = useEnvironmentQuery(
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
    <div className="grid gap-2 text-xs">
      <label className="grid gap-1">
        {gt`Page ID`}
        <Input disabled={pending} value={id} onChange={(e) => setId(e.target.value)} />
      </label>
      {node && (
        <p className="text-muted-foreground">
          <strong>{node.title}</strong> · {node.summary}
        </p>
      )}
      {evidence?.kind === "code" ? (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap">
          {evidence.path} · {evidence.range.join("–")}
          {"\n"}
          {evidence.snippet}
        </pre>
      ) : (
        <Textarea
          value={claim}
          disabled={pending}
          aria-label={gt`Proposed summary`}
          onChange={(e) => setClaim(e.target.value)}
        />
      )}
      <p>{gt`Confirming writes this change to the repository and its review log.`}</p>
      {failed && (
        <p role="alert">{gt`Could not save. Check the page and selection before retrying.`}</p>
      )}
      <div className="flex gap-1">
        <Button
          size="xs"
          disabled={!ready || pending}
          onClick={() => void confirm()}
        >{gt`Confirm change`}</Button>
        <Button size="xs" variant="ghost" disabled={pending} onClick={close}>{gt`Cancel`}</Button>
      </div>
    </div>
  );
}
