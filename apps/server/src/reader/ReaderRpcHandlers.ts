import { READER_WS_METHODS, ReaderRpcGroup, RpcScopeAuthorization } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { RpcInstrumentation } from "../observability/RpcInstrumentation.ts";
import * as ProjectionService from "./ProjectionService.ts";
import * as ReaderService from "./ReaderService.ts";

export const ReaderServerRpcGroup =
  ReaderRpcGroup.middleware(RpcScopeAuthorization).middleware(RpcInstrumentation);

export const handlers = Effect.gen(function* () {
  const projections = yield* ProjectionService.ProjectionService;
  const readerService = yield* ReaderService.ReaderService;
  return ReaderServerRpcGroup.of({
    [READER_WS_METHODS.getProjection]: projections.get,
    [READER_WS_METHODS.projectionRisk]: projections.risk,
    [READER_WS_METHODS.projectionDiff]: projections.diff,
    [READER_WS_METHODS.narrateProjection]: projections.narrate,
    [READER_WS_METHODS.getLayout]: ({ threadId, clientId }) =>
      readerService.getLayout(threadId, clientId),
    [READER_WS_METHODS.saveLayout]: ({ threadId, clientId, layout }) =>
      readerService.saveLayout(threadId, clientId, layout),
    [READER_WS_METHODS.listCards]: ({ threadId }) => readerService.listCards(threadId),
    [READER_WS_METHODS.saveCard]: ({ threadId, card }) => readerService.saveCard(threadId, card),
    [READER_WS_METHODS.subscribeCards]: ({ threadId }) =>
      Stream.unwrap(readerService.subscribeCards(threadId)),
    [READER_WS_METHODS.subscribeUiCommands]: ({ threadId }) =>
      Stream.unwrap(readerService.subscribeUiCommands(threadId)),
    [READER_WS_METHODS.getAtlasSource]: (input) => readerService.getAtlasSource(input),
    [READER_WS_METHODS.codeIndexStatus]: readerService.codeIndexStatus,
    [READER_WS_METHODS.codeIndexAction]: readerService.codeIndexAction,
    [READER_WS_METHODS.queryWorkspaceCode]: readerService.queryWorkspaceCode,
    [READER_WS_METHODS.generateSymbolWiki]: readerService.generateSymbolWiki,
    [READER_WS_METHODS.getAtlas]: (input) => readerService.getAtlas(input),
    [READER_WS_METHODS.publishMemory]: (input) => readerService.publishMemory(input),
    [READER_WS_METHODS.getModel]: (input) => readerService.getModel(input),
    [READER_WS_METHODS.getModelNode]: (input) => readerService.getModelNode(input),
    [READER_WS_METHODS.reviewModelNode]: (input) => readerService.reviewModelNode(input),
    [READER_WS_METHODS.startJob]: (input) => readerService[READER_WS_METHODS.startJob](input),
    [READER_WS_METHODS.cancelJob]: (input) => readerService[READER_WS_METHODS.cancelJob](input),
    [READER_WS_METHODS.retryJob]: (input) => readerService[READER_WS_METHODS.retryJob](input),
    [READER_WS_METHODS.getJob]: (input) => readerService[READER_WS_METHODS.getJob](input),
    [READER_WS_METHODS.subscribeJobs]: (input) =>
      readerService[READER_WS_METHODS.subscribeJobs](input),
    [READER_WS_METHODS.listNotes]: (input) => readerService.listNotes(input),
    [READER_WS_METHODS.subscribeNotes]: (input) => readerService.subscribeNotes(input),
    [READER_WS_METHODS.saveNote]: (input) => readerService.saveNote(input),
    [READER_WS_METHODS.deleteNote]: (input) => readerService.deleteNote(input),
    [READER_WS_METHODS.shareNote]: (input) => readerService.shareNote(input),
    [READER_WS_METHODS.getPath]: ({ threadId }) => readerService.getPath(threadId),
    [READER_WS_METHODS.editPath]: (input) => readerService.editPath(input),
    [READER_WS_METHODS.nodeThreads]: ({ threadId, nodeId }) =>
      readerService.nodeThreads(threadId, nodeId),
    [READER_WS_METHODS.listCodemaps]: ({ threadId, projectId }) =>
      readerService.listCodemaps(threadId, projectId),
    [READER_WS_METHODS.saveCodemap]: ({ threadId, projectId, tourId, title }) =>
      readerService.saveCodemap(threadId, tourId, title, projectId),
    [READER_WS_METHODS.getTour]: ({ threadId, projectId, tourId }) =>
      readerService.getTour(threadId, tourId, projectId),
    [READER_WS_METHODS.saveTour]: ({ threadId, tour }) =>
      readerService.saveTour(threadId, tour, "human"),
    [READER_WS_METHODS.getCodeRefs]: (input) => readerService.getCodeRefs(input),
    [READER_WS_METHODS.resolveCodeRef]: (input) => readerService.resolveCodeRef(input),
    [READER_WS_METHODS.checkAnchors]: (input) => readerService.checkAnchors(input),
    [READER_WS_METHODS.subscribeCodeRefs]: (input) =>
      Stream.unwrap(
        Effect.map(readerService.subscribeCodeRefs(input), ({ latest, changes }) =>
          Stream.concat(Stream.make(latest), changes),
        ),
      ),
  });
});

export const layerReaderRpcHandlers = Layer.effectContext(
  Effect.flatMap(handlers, (entries) => ReaderServerRpcGroup.toHandlers(entries)),
);
