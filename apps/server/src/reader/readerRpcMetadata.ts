import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationReadScope,
  READER_WS_METHODS,
} from "@t3tools/contracts";

export const READER_RPC_REQUIRED_SCOPES = {
  [READER_WS_METHODS.projectionDiff]: AuthFilesystemReadScope,
  [READER_WS_METHODS.projectionRisk]: AuthFilesystemReadScope,
  [READER_WS_METHODS.getProjection]: AuthFilesystemReadScope,
  [READER_WS_METHODS.listCards]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.subscribeCards]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.subscribeUiCommands]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.getModel]: AuthFilesystemReadScope,
  [READER_WS_METHODS.getModelNode]: AuthFilesystemReadScope,
  [READER_WS_METHODS.reviewModelNode]: AuthFilesystemWriteScope,
  [READER_WS_METHODS.getJob]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.subscribeJobs]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.getCodeRefs]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.resolveCodeRef]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.checkAnchors]: AuthOrchestrationReadScope,
  [READER_WS_METHODS.subscribeCodeRefs]: AuthOrchestrationReadScope,
} as const;

export const READER_RPC_AGGREGATES = {
  [READER_WS_METHODS.narrateProjection]: "reader",
  [READER_WS_METHODS.projectionDiff]: "reader",
  [READER_WS_METHODS.projectionRisk]: "reader",
  [READER_WS_METHODS.getProjection]: "reader",
  [READER_WS_METHODS.saveCard]: "reader",
  [READER_WS_METHODS.listCards]: "reader",
  [READER_WS_METHODS.subscribeCards]: "reader",
  [READER_WS_METHODS.subscribeUiCommands]: "reader",
  [READER_WS_METHODS.getModel]: "reader",
  [READER_WS_METHODS.getModelNode]: "reader",
  [READER_WS_METHODS.reviewModelNode]: "reader",
  [READER_WS_METHODS.startJob]: "reader",
  [READER_WS_METHODS.cancelJob]: "reader",
  [READER_WS_METHODS.retryJob]: "reader",
  [READER_WS_METHODS.getJob]: "reader",
  [READER_WS_METHODS.subscribeJobs]: "reader",

  [READER_WS_METHODS.getCodeRefs]: "reader",
  [READER_WS_METHODS.resolveCodeRef]: "reader",
  [READER_WS_METHODS.checkAnchors]: "reader",
  [READER_WS_METHODS.subscribeCodeRefs]: "reader",
} as const;
