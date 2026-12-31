import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { READER_WS_METHODS, type ReaderAction } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { ReaderWorkspace } from "../readerContent";

export const readingPath = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:path",
  tag: READER_WS_METHODS.getPath,
  staleTimeMs: 0,
});
export const nodeThreads = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:node-threads",
  tag: READER_WS_METHODS.nodeThreads,
  staleTimeMs: 0,
});
export const codemapList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:codemaps",
  tag: READER_WS_METHODS.listCodemaps,
  staleTimeMs: 0,
});
export const saveCodemap = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:save-codemap",
  tag: READER_WS_METHODS.saveCodemap,
  onSuccess: ({ environmentId, input: { threadId, projectId, tourId } }, registry) =>
    Effect.sync(() => {
      const scope = projectId ? { threadId, projectId } : { threadId };
      registry.refresh(codemapList({ environmentId, input: scope }));
      registry.refresh(readingTour({ environmentId, input: { ...scope, tourId } }));
    }),
});
export const readingTour = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:tour",
  tag: READER_WS_METHODS.getTour,
  staleTimeMs: 0,
});
export const saveTour = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:save-tour",
  tag: READER_WS_METHODS.saveTour,
});
export const editPath = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:edit-path",
  tag: READER_WS_METHODS.editPath,
  onSuccess: ({ environmentId, input: { threadId, action } }, registry) =>
    Effect.sync(() => {
      if (action.kind !== "link" && action.kind !== "unlink")
        registry.refresh(readingPath({ environmentId, input: { threadId } }));
      if (
        (action.kind === "link" || action.kind === "unlink" || action.kind === "ask") &&
        action.nodeId
      )
        registry.refresh(
          nodeThreads({ environmentId, input: { threadId, nodeId: action.nodeId } }),
        );
    }),
});

export async function recordReaderAction(
  { threadRef: { environmentId, threadId } }: ReaderWorkspace,
  action: ReaderAction,
): Promise<void> {
  await runAtomCommand(appAtomRegistry, editPath, {
    environmentId,
    input: { threadId, action },
  });
}
