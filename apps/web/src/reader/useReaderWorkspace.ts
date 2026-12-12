import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useComposerDraftStore, type ComposerThreadTarget } from "../composerDraftStore";
import { useProject, useQuietThreadShell } from "../state/entities";
import type { ReaderWorkspace } from "./readerContent";

export function useReaderWorkspace(
  routeRef: ScopedThreadRef | null,
  draftTarget: ComposerThreadTarget | null,
): ReaderWorkspace | null {
  const draft = useComposerDraftStore((store) =>
    typeof draftTarget === "string" ? store.getDraftSession(draftTarget) : null,
  );
  const threadRef =
    routeRef ?? (draft ? scopeThreadRef(draft.environmentId, draft.threadId) : null);
  const thread = useQuietThreadShell(routeRef) ?? draft;
  const project = useProject(
    threadRef && thread ? scopeProjectRef(threadRef.environmentId, thread.projectId) : null,
  );
  const workspaceRoot = thread?.worktreePath ?? project?.workspaceRoot;
  return threadRef && draftTarget && thread && workspaceRoot
    ? { threadRef, draftTarget, workspaceRoot, projectId: thread.projectId }
    : null;
}
