import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";

import {
  AuthOrchestrationOperateScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import {
  ReaderPathEdit,
  ReaderPathEntry,
  ReaderTour,
  ReaderTourInput,
  ReaderTourResult,
} from "./readerPaths.ts";
import { MessageId, ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

import { READER_JOB_METHODS, READER_JOB_SCOPES, readerJobRpcs } from "./readerJobs.ts";
export * from "./readerJobs.ts";

import {
  ReaderProjectionInput,
  ReaderProjectionReport,
  ReaderProjectionDiffInput,
  ReaderRiskLevel,
  ReaderNarrativeInput,
} from "./readerProjection.ts";
export * from "./readerProjection.ts";

import { ReaderCard, ReaderLayout, ReaderUiCommand } from "./readerContent.ts";

import * as Model from "./readerModel.ts";
import * as Atlas from "./readerAtlas.ts";
import * as Code from "./readerCodeIntelligence.ts";
export * from "./readerAtlas.ts";
export * from "./readerCodeIntelligence.ts";

export * from "./readerModel.ts";

import * as Notes from "./readerNotes.ts";

export * from "./readerNotes.ts";

export const READER_WS_METHODS = {
  getProjection: "reader.getProjection",
  projectionRisk: "reader.projectionRisk",
  projectionDiff: "reader.projectionDiff",
  narrateProjection: "reader.narrateProjection",
  getPath: "reader.getPath",
  editPath: "reader.editPath",
  nodeThreads: "reader.nodeThreads",
  listCodemaps: "reader.listCodemaps",
  saveCodemap: "reader.saveCodemap",
  getTour: "reader.getTour",
  saveTour: "reader.saveTour",
  listCards: "reader.listCards",
  getLayout: "reader.getLayout",
  saveLayout: "reader.saveLayout",
  saveCard: "reader.saveCard",
  subscribeCards: "reader.subscribeCards",
  subscribeUiCommands: "reader.subscribeUiCommands",
  getAtlasSource: "reader.getAtlasSource",
  getAtlas: "reader.getAtlas",
  codeIndexStatus: "reader.codeIndexStatus",
  codeIndexAction: "reader.codeIndexAction",
  queryWorkspaceCode: "reader.queryWorkspaceCode",
  generateSymbolWiki: "reader.generateSymbolWiki",
  publishMemory: "reader.publishMemory",
  getModel: "reader.getModel",
  getModelNode: "reader.getModelNode",
  reviewModelNode: "reader.reviewModelNode",
  ...READER_JOB_METHODS,
  ...Notes.READER_NOTE_METHODS,
  getCodeRefs: "reader.getCodeRefs",
  resolveCodeRef: "reader.resolveCodeRef",
  checkAnchors: "reader.checkAnchors",
  subscribeCodeRefs: "reader.subscribeCodeRefs",
} as const;

export const ReaderAnchorStatus = Schema.Literals(["exact", "moved", "changed", "lost"]);
export type ReaderAnchorStatus = typeof ReaderAnchorStatus.Type;

export const ReaderCodeRefRevision = Schema.Struct({
  commit: Schema.NullOr(Schema.String),
  dirtyHash: Schema.NullOr(Schema.String),
});
export type ReaderCodeRefRevision = typeof ReaderCodeRefRevision.Type;

export const ReaderCodeRef = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  linkIndex: Schema.Int,
  path: Schema.String,
  startLine: Schema.Int,
  endLine: Schema.Int,
  rev: ReaderCodeRefRevision,
  snippetHash: Schema.String,
  snippet: Schema.String,
  contextBefore: Schema.optionalKey(Schema.NullOr(Schema.String)),
  contextAfter: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sym: Schema.optionalKey(Schema.NullOr(Schema.String)),
  nodeId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: ReaderAnchorStatus,
  resolvedPath: Schema.optionalKey(Schema.String),
  resolvedRange: Schema.optionalKey(Schema.NullOr(Schema.Tuple([Schema.Int, Schema.Int]))),
  reason: Schema.optionalKey(Schema.String),
  commitUnreachable: Schema.optionalKey(Schema.Boolean),
  updatedAt: Schema.String,
});
export type ReaderCodeRef = typeof ReaderCodeRef.Type;

export const ReaderGetCodeRefsInput = Schema.Struct({
  threadId: ThreadId,
  messageIds: Schema.optionalKey(Schema.Array(MessageId)),
});
export type ReaderGetCodeRefsInput = typeof ReaderGetCodeRefsInput.Type;

export const ReaderGetCodeRefsResult = Schema.Struct({
  threadId: ThreadId,
  codeRefs: Schema.Array(ReaderCodeRef),
});
export type ReaderGetCodeRefsResult = typeof ReaderGetCodeRefsResult.Type;

export const ReaderResolveCodeRefInput = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
  projectId: Schema.optionalKey(ProjectId),
  cwd: Schema.optionalKey(Schema.String),
  path: Schema.String,
  startLine: Schema.Int,
  endLine: Schema.optionalKey(Schema.Int),
  rev: Schema.optionalKey(ReaderCodeRefRevision),
  snippetHash: Schema.optionalKey(Schema.String),
  snippet: Schema.optionalKey(Schema.String),
  contextBefore: Schema.optionalKey(Schema.NullOr(Schema.String)),
  contextAfter: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sym: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ReaderResolveCodeRefInput = typeof ReaderResolveCodeRefInput.Type;

export const ReaderResolveCodeRefResult = Schema.Struct({
  codeRef: ReaderCodeRef,
  fileContent: Schema.NullOr(Schema.String),
  totalLines: Schema.NullOr(Schema.Int),
  oldSnippet: Schema.NullOr(Schema.String),
  language: Schema.NullOr(Schema.String),
});
export type ReaderResolveCodeRefResult = typeof ReaderResolveCodeRefResult.Type;

export const ReaderCheckAnchorInput = Schema.Struct({
  path: Schema.String,
  startLine: Schema.Int,
  endLine: Schema.optionalKey(Schema.Int),
  rev: Schema.optionalKey(ReaderCodeRefRevision),
  snippetHash: Schema.optionalKey(Schema.String),
  snippet: Schema.optionalKey(Schema.String),
  contextBefore: Schema.optionalKey(Schema.NullOr(Schema.String)),
  contextAfter: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sym: Schema.optionalKey(Schema.NullOr(Schema.String)),
  nodeId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  linkIndex: Schema.optionalKey(Schema.Int),
});
export type ReaderCheckAnchorInput = typeof ReaderCheckAnchorInput.Type;

export const ReaderCheckAnchorsInput = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  cwd: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(ThreadId),
  messageId: Schema.optionalKey(MessageId),
  anchors: Schema.Array(ReaderCheckAnchorInput),
  register: Schema.optionalKey(Schema.Boolean),
});
export type ReaderCheckAnchorsInput = typeof ReaderCheckAnchorsInput.Type;

export const ReaderCheckAnchorResult = Schema.Struct({
  path: Schema.String,
  startLine: Schema.Int,
  endLine: Schema.Int,
  status: ReaderAnchorStatus,
  resolvedPath: Schema.NullOr(Schema.String),
  resolvedRange: Schema.NullOr(Schema.Tuple([Schema.Int, Schema.Int])),
  reason: Schema.String,
  sym: Schema.NullOr(Schema.String),
  nodeId: Schema.NullOr(Schema.String),
  snippetHash: Schema.String,
  snippet: Schema.String,
  commitUnreachable: Schema.optionalKey(Schema.Boolean),
});
export type ReaderCheckAnchorResult = typeof ReaderCheckAnchorResult.Type;

export const ReaderCheckAnchorsResult = Schema.Struct({
  results: Schema.Array(ReaderCheckAnchorResult),
});
export type ReaderCheckAnchorsResult = typeof ReaderCheckAnchorsResult.Type;

export const ReaderSubscribeCodeRefsInput = Schema.Struct({
  threadId: ThreadId,
});
export type ReaderSubscribeCodeRefsInput = typeof ReaderSubscribeCodeRefsInput.Type;

export const ReaderCodeRefsSnapshot = Schema.Struct({
  threadId: ThreadId,
  sequence: Schema.Int,
  codeRefs: Schema.Array(ReaderCodeRef),
});
export type ReaderCodeRefsSnapshot = typeof ReaderCodeRefsSnapshot.Type;

export const ReaderRpcErrorCode = Schema.Literals([
  "invalid_path",
  "invalid_revision",
  "workspace_not_found",
  "storage_error",
  "internal_error",
]);
export type ReaderRpcErrorCode = typeof ReaderRpcErrorCode.Type;

export class ReaderRpcError extends Schema.TaggedError<ReaderRpcError>()("ReaderRpcError", {
  code: ReaderRpcErrorCode,
  message: Schema.String,
}) {}

const ReaderRpcFailure = Schema.Union([ReaderRpcError, EnvironmentAuthorizationError]);

const WsReaderGetCodeRefsRpc = Rpc.make(READER_WS_METHODS.getCodeRefs, {
  payload: ReaderGetCodeRefsInput,
  success: ReaderGetCodeRefsResult,
  error: ReaderRpcFailure,
});

const WsReaderResolveCodeRefRpc = Rpc.make(READER_WS_METHODS.resolveCodeRef, {
  payload: ReaderResolveCodeRefInput,
  success: ReaderResolveCodeRefResult,
  error: ReaderRpcFailure,
});

const WsReaderCheckAnchorsRpc = Rpc.make(READER_WS_METHODS.checkAnchors, {
  payload: ReaderCheckAnchorsInput,
  success: ReaderCheckAnchorsResult,
  error: ReaderRpcFailure,
});

export type ReaderSubscriptionRpcTag = Extract<
  (typeof READER_WS_METHODS)[keyof typeof READER_WS_METHODS],
  `reader.subscribe${string}`
>;

const WsReaderSubscribeCodeRefsRpc = Rpc.make(READER_WS_METHODS.subscribeCodeRefs, {
  payload: ReaderSubscribeCodeRefsInput,
  success: ReaderCodeRefsSnapshot,
  error: ReaderRpcFailure,
  stream: true,
});

const readerThread = Schema.Struct({ threadId: ThreadId });
export const ReaderRpcGroup = RpcGroup.make(
  Rpc.make(READER_WS_METHODS.getProjection, {
    payload: ReaderProjectionInput,
    success: ReaderProjectionReport,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.projectionRisk, {
    payload: ReaderProjectionInput,
    success: ReaderRiskLevel,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.projectionDiff, {
    payload: ReaderProjectionDiffInput,
    success: Schema.String,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.narrateProjection, {
    payload: ReaderNarrativeInput,
    success: Schema.String,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.getLayout, {
    payload: { threadId: ThreadId, clientId: Schema.String.check(Schema.isUUID()) },
    success: Schema.NullOr(ReaderLayout),
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.saveLayout, {
    payload: {
      threadId: ThreadId,
      clientId: Schema.String.check(Schema.isUUID()),
      layout: ReaderLayout,
    },
    success: Schema.Void,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.listCards, {
    payload: readerThread,
    success: Schema.Array(ReaderCard),
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.saveCard, {
    payload: Schema.Struct({ threadId: ThreadId, card: ReaderCard }),
    success: Schema.Void,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.subscribeCards, {
    payload: readerThread,
    success: Schema.Struct({ cards: Schema.Array(ReaderCard), expand: Schema.Boolean }),
    error: ReaderRpcFailure,
    stream: true,
  }),
  Rpc.make(READER_WS_METHODS.subscribeUiCommands, {
    payload: readerThread,
    success: ReaderUiCommand,
    error: ReaderRpcFailure,
    stream: true,
  }),
  Rpc.make(READER_WS_METHODS.getAtlasSource, {
    payload: Atlas.ReaderAtlasSourceInput,
    success: Schema.String,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.codeIndexStatus, {
    payload: Atlas.ReaderAtlasInput,
    success: Code.ReaderCodeIndexStatus,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.codeIndexAction, {
    payload: Code.ReaderCodeIndexAction,
    success: Code.ReaderCodeIndexStatus,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.queryWorkspaceCode, {
    payload: Schema.Struct({ ...Atlas.ReaderAtlasInput.fields, query: Code.ReaderCodeQuery }),
    success: Code.ReaderCodeResult,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.generateSymbolWiki, {
    payload: Code.ReaderSymbolWikiInput,
    success: Code.ReaderSymbolWikiArticle,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.getAtlas, {
    payload: Atlas.ReaderAtlasInput,
    success: Schema.Struct({ atlas: Atlas.ReaderAtlas, shared: Schema.Array(Atlas.ReaderMemory) }),
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.publishMemory, {
    payload: Atlas.ReaderPublishInput,
    success: Schema.Void,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.getModel, {
    payload: Model.ReaderModelInput,
    success: Model.ReaderModel,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.getModelNode, {
    payload: Model.ReaderModelNodeInput,
    success: Model.ReaderModelNode,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.reviewModelNode, {
    payload: Model.ReaderModelReviewInput,
    success: Schema.Void,
    error: ReaderRpcFailure,
  }),
  ...readerJobRpcs,
  Rpc.make(READER_WS_METHODS.listNotes, {
    payload: Notes.ReaderNotesScope,
    success: Schema.Array(Notes.ReaderNoteEntry),
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.subscribeNotes, {
    payload: Notes.ReaderNotesScope,
    success: Schema.Array(Notes.ReaderNoteEntry),
    error: ReaderRpcFailure,
    stream: true,
  }),
  Rpc.make(READER_WS_METHODS.saveNote, {
    payload: Notes.ReaderSaveNoteInput,
    success: Schema.String,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.deleteNote, {
    payload: Notes.ReaderDeleteNoteInput,
    success: Schema.Void,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.shareNote, {
    payload: Notes.ReaderShareNoteInput,
    success: Schema.Void,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.getPath, {
    payload: { threadId: ThreadId },
    success: Schema.Array(ReaderPathEntry),
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.editPath, {
    payload: ReaderPathEdit,
    success: Schema.Void,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.nodeThreads, {
    payload: { threadId: ThreadId, nodeId: TrimmedNonEmptyString },
    success: Schema.Array(ThreadId),
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.listCodemaps, {
    payload: { threadId: ThreadId, projectId: Schema.optionalKey(ProjectId) },
    success: Schema.Array(
      Schema.Struct({
        id: TrimmedNonEmptyString,
        title: Schema.String,
        question: Schema.String,
        temporary: Schema.Boolean,
      }),
    ),
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.saveCodemap, {
    payload: {
      threadId: ThreadId,
      projectId: Schema.optionalKey(ProjectId),
      tourId: TrimmedNonEmptyString,
      title: TrimmedNonEmptyString,
    },
    success: Schema.Void,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.getTour, {
    payload: {
      threadId: ThreadId,
      projectId: Schema.optionalKey(ProjectId),
      tourId: TrimmedNonEmptyString,
    },
    success: ReaderTour,
    error: ReaderRpcFailure,
  }),
  Rpc.make(READER_WS_METHODS.saveTour, {
    payload: { threadId: ThreadId, tour: ReaderTourInput },
    success: ReaderTourResult,
    error: ReaderRpcFailure,
  }),
  WsReaderGetCodeRefsRpc,
  WsReaderResolveCodeRefRpc,
  WsReaderCheckAnchorsRpc,
  WsReaderSubscribeCodeRefsRpc,
);

export * from "./readerContent.ts";
export * from "./readerPaths.ts";

export const narrationScopes = [AuthOrchestrationOperateScope, AuthFilesystemReadScope] as const;

export const READER_WRITE_SCOPES = {
  [READER_WS_METHODS.narrateProjection]: AuthOrchestrationOperateScope,
  [READER_WS_METHODS.saveLayout]: AuthOrchestrationOperateScope,
  [READER_WS_METHODS.saveCard]: AuthOrchestrationOperateScope,
  [READER_WS_METHODS.publishMemory]: AuthFilesystemWriteScope,
  [READER_WS_METHODS.reviewModelNode]: AuthFilesystemWriteScope,
  [READER_WS_METHODS.editPath]: AuthOrchestrationOperateScope,
  [READER_WS_METHODS.saveCodemap]: AuthFilesystemWriteScope,
  [READER_WS_METHODS.saveTour]: AuthFilesystemWriteScope,
  [READER_WS_METHODS.codeIndexAction]: AuthOrchestrationOperateScope,
  [READER_WS_METHODS.generateSymbolWiki]: AuthOrchestrationOperateScope,
  ...READER_JOB_SCOPES,
  ...Notes.READER_NOTE_WRITE_SCOPES,
} as const;
