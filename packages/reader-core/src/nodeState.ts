import type { NodeActor, NodeStatus, AnchorStatus } from "./types.ts";
export function deriveNodeStatus(
  currentStatus: NodeStatus,
  anchorStatuses: readonly AnchorStatus[],
): NodeStatus {
  if (currentStatus !== "confirmed" && currentStatus !== "needs-review") return currentStatus;
  if (anchorStatuses.includes("lost")) return "stale";
  return anchorStatuses.includes("changed") ? "needs-review" : currentStatus;
}
export function canTransitionNodeStatus(
  from: NodeStatus | null,
  to: NodeStatus,
  actor: NodeActor,
): boolean {
  if (actor === "ai")
    return to === "draft" && (from === null || from === "draft" || from === "disputed");
  if (from === null) return to === "draft";
  if (from === to) return true;
  switch (from) {
    case "draft":
    case "stale":
      return to === "confirmed";
    case "confirmed":
      return to === "disputed" || to === "needs-review" || to === "stale";
    case "needs-review":
      return to === "confirmed" || to === "disputed";
    case "disputed":
      return to === "draft";
  }
}
export function assertNodeMutationAllowed(
  existingStatus: NodeStatus | null,
  nextStatus: NodeStatus,
  actor: NodeActor,
) {
  return canTransitionNodeStatus(existingStatus, nextStatus, actor)
    ? ({ ok: true } as const)
    : ({ ok: false, reason: "Node mutation requires an allowed transition and actor" } as const);
}
