import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  READER_WS_METHODS,
  type ReaderModelRow,
  type ReaderModel,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { msg, useGT, useMessages } from "gt-react";
import type { ComposerThreadTarget } from "../../composerDraftStore";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";

export type ModelRef =
  | { kind: "wiki-page"; nodeId: string }
  | { kind: "diagram"; diagram: "architecture" | "flow" | "hotspots"; nodeId?: string }
  | { kind: "review" };
export interface Workspace {
  threadRef: ScopedThreadRef;
  projectId: ProjectId;
  workspaceRoot: string;
  draftTarget: ComposerThreadTarget;
}
export interface ModelProps {
  workspace: Workspace;
  open: (ref: ModelRef) => void;
}

export const indexQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:model",
  tag: READER_WS_METHODS.getModel,
  idleTtlMs: 30_000,
  staleTimeMs: 15_000,
});
export const nodeQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:model-node",
  tag: READER_WS_METHODS.getModelNode,
  idleTtlMs: 30_000,
  staleTimeMs: 10_000,
});
export const reviewCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:review-model-node",
  tag: READER_WS_METHODS.reviewModelNode,
  onSuccess: ({ environmentId, input }, registry) =>
    Effect.sync(() =>
      registry.refresh(
        indexQuery({
          environmentId,
          input: {
            ...(input.threadId ? { threadId: input.threadId } : {}),
            projectId: input.projectId,
          },
        }),
      ),
    ),
});

export function target(workspace: Workspace) {
  const { threadId, environmentId } = workspace.threadRef;
  return {
    environmentId,
    input: {
      ...(typeof workspace.draftTarget === "string" ? {} : { threadId }),
      projectId: workspace.projectId,
    },
  };
}
export function useModel(workspace: Workspace) {
  return useEnvironmentQuery(indexQuery(target(workspace)), useMessages());
}

export const statusText = {
  draft: msg("Draft"),
  confirmed: msg("Confirmed"),
  "needs-review": msg("Needs review"),
  stale: msg("Stale"),
  disputed: msg("Disputed"),
  source: msg("Repository document"),
};
export const statusStyle = {
  draft: "outline",
  confirmed: "success",
  "needs-review": "warning",
  stale: "error",
  disputed: "error",
  source: "secondary",
} as const;

export function findNode(model: ReaderModel, id?: string) {
  return id ? model.nodes.find((n) => n.id === id || n.aliases.includes(id)) : undefined;
}
export function nodeRef(node: ReaderModelRow): ModelRef {
  return node.kind === "flow"
    ? { kind: "diagram", diagram: "flow", nodeId: node.id }
    : { kind: "wiki-page", nodeId: node.id };
}

export function reviewQueue(model: ReaderModel) {
  const rank = (node: ReaderModelRow) =>
    node.status !== "draft"
      ? 0
      : node.kind === "overview"
        ? 1
        : node.kind === "intent"
          ? 2
          : node.kind === "architecture"
            ? 3
            : 4;
  return model.nodes
    .filter(
      (node) =>
        node.status === "needs-review" || node.status === "stale" || node.status === "draft",
    )
    .sort((a, b) => rank(a) - rank(b));
}

export function useReaderModelSummary(workspace: Workspace, content: ModelRef) {
  const gt = useGT();
  const m = useMessages();
  const { data } = useModel(workspace);
  if (!data) return;
  if (content.kind === "review") {
    const queue = reviewQueue(data);
    return {
      title: gt`Review queue`,
      summary: gt`Pages in queue · ${{ count: queue.length }}`,
      preview: queue[0]?.title ?? "",
    };
  }
  if (content.kind === "diagram" && content.diagram === "architecture") {
    return {
      title: gt`Architecture`,
      summary: gt`Dependency deviations · ${{ count: data.edges.filter((e) => e.kind === "divergent").length }}`,
      preview: data.modules
        .slice(0, 4)
        .map((n) => n.title)
        .join(" · "),
    };
  }
  if (content.kind === "diagram" && content.diagram === "hotspots") {
    return {
      title: gt`Change hotspots`,
      summary: gt`Change frequency and complexity`,
      preview: data.hotspots
        .slice(0, 3)
        .map((h) => h.path)
        .join(" · "),
    };
  }
  const node = findNode(data, content.nodeId);
  if (!node) return;
  return {
    title: node.title,
    summary: node.summary,
    preview: node.preview,
    status: m(statusText[node.status]),
  };
}

// YAML permits repeated steps and identical evidence. Keep unrelated insertions out of their keys.
export function keyedRows<T>(items: readonly T[]) {
  const occurrences = new Map<string, number>();
  return items.map((value) => {
    const label = JSON.stringify(value);
    const occurrence = occurrences.get(label) ?? 0;
    occurrences.set(label, occurrence + 1);
    return { value, key: label + ":" + occurrence };
  });
}
