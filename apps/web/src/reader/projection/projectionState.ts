import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  READER_WS_METHODS,
  ReaderRiskWeights,
  type ProjectId,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useLocalStorage } from "~/hooks/useLocalStorage";

export const projectionReport = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:projection",
  tag: READER_WS_METHODS.getProjection,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
});
export const projectionRisk = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:projection-risk",
  tag: READER_WS_METHODS.projectionRisk,
  staleTimeMs: 30_000,
  idleTtlMs: 60_000,
});
export const projectionDiff = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "reader:projection-diff",
  tag: READER_WS_METHODS.projectionDiff,
  staleTimeMs: Infinity,
  idleTtlMs: 60_000,
});
export const narrateProjection = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:narrate-projection",
  tag: READER_WS_METHODS.narrateProjection,
});

const Options = Schema.Struct({
  ranking: Schema.Boolean,
  weights: Schema.optionalKey(ReaderRiskWeights),
});
export function useProjectionOptions(environmentId: EnvironmentId, projectId: ProjectId) {
  return useLocalStorage(
    "reader:projection:" + JSON.stringify([environmentId, projectId]),
    { ranking: true },
    Options,
  );
}
