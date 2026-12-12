import { AuthOrchestrationReadScope, READER_WS_METHODS } from "@t3tools/contracts";

export const READER_RPC_REQUIRED_SCOPES = {
  [READER_WS_METHODS.getCodeRefs]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.resolveCodeRef]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.checkAnchors]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.subscribeCodeRefs]: AuthOrchestrationReadScope,
} as const;

export const READER_RPC_AGGREGATES = {
  [READER_WS_METHODS.getCodeRefs]: "reader",
  [READER_WS_METHODS.resolveCodeRef]: "reader",
  [READER_WS_METHODS.checkAnchors]: "reader",
  [READER_WS_METHODS.subscribeCodeRefs]: "reader",
} as const;
