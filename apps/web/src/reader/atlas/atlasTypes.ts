import type { ReaderWorkspace } from "../readerContent";
import { target } from "../model/model";
import type { ReaderMemory } from "@t3tools/contracts";

export function atlasTarget(workspace: ReaderWorkspace) {
  const { environmentId, input } = target(workspace);
  return { environmentId, input: { ...input, workspaceRoot: workspace.workspaceRoot } };
}

export type AtlasMemory = ReaderMemory;
