import {
  MessageId,
  OrchestratorMcpFailure,
  type ReaderCheckAnchorInput,
  type ReaderRpcError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ReaderService from "../../../reader/ReaderService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ReaderToolkit } from "./tools.ts";
export { ReaderToolkit };

const MCP_REGISTERED_MESSAGE_ID = MessageId.make("reader:mcp");

const toFailure = (error: ReaderRpcError) =>
  new OrchestratorMcpFailure({
    code:
      error.code === "invalid_path" ||
      error.code === "invalid_revision" ||
      error.code === "workspace_not_found"
        ? "invalid_request"
        : "orchestration_error",
    message: error.message,
  });

const handlers = {
  reader_start_tour: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        scope,
        "Start a reading tour",
      );
      const reader = yield* ReaderService.ReaderService;
      const tour = yield* reader
        .saveTour(thread.threadId, input, "ai")
        .pipe(Effect.mapError(toFailure));
      yield* reader
        .showCard(thread.threadId, { kind: "tour", tourId: tour.tourId }, true)
        .pipe(Effect.mapError(toFailure));
      return tour;
    }),
  ),
  reader_show_card: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "reader_show_card");
      const events = yield* ReaderService.ReaderService;
      return yield* events
        .showCard(thread.threadId, input.content, input.expand === true)
        .pipe(Effect.mapError(toFailure));
    }),
  ),
  reader_open_location: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        scope,
        "reader_open_location",
      );
      const events = yield* ReaderService.ReaderService;
      return yield* events.openLocation(thread.threadId, input).pipe(Effect.mapError(toFailure));
    }),
  ),
  reader_list_notes: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { thread } = yield* McpInvocationContext.McpInvocationContext;
      if (!thread)
        return yield* new OrchestratorMcpFailure({
          code: "thread_credential_required",
          message: "Listing notes requires an active TaskForge Reader thread.",
        });
      const reader = yield* ReaderService.ReaderService;
      return yield* reader
        .listNotesForAI(thread.threadId, input.offset ?? 0)
        .pipe(Effect.mapError(toFailure));
    }),
  ),
  reader_check_anchors: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const readerService = yield* ReaderService.ReaderService;
      const threadId = scope.thread?.threadId;
      if (input.register === true && threadId === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "thread_credential_required",
          message: "register requires an active TaskForge Reader thread.",
        });
      }
      const anchors: ReadonlyArray<ReaderCheckAnchorInput> = input.anchors.map((anchor) => ({
        path: anchor.path,
        startLine: anchor.startLine,
        ...(anchor.endLine === undefined ? {} : { endLine: anchor.endLine }),
        ...(anchor.commit === undefined ? {} : { rev: { commit: anchor.commit, dirtyHash: null } }),
        ...(anchor.snippetHash === undefined ? {} : { snippetHash: anchor.snippetHash }),
        ...(anchor.snippet === undefined ? {} : { snippet: anchor.snippet }),
        ...(anchor.sym === undefined ? {} : { sym: anchor.sym }),
        ...(anchor.nodeId === undefined ? {} : { nodeId: anchor.nodeId }),
        ...(anchor.linkIndex === undefined ? {} : { linkIndex: anchor.linkIndex }),
      }));
      const checked = yield* readerService
        .checkAnchors({
          ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
          ...(threadId === undefined ? {} : { threadId }),
          ...(input.register === true && threadId !== undefined
            ? { messageId: MCP_REGISTERED_MESSAGE_ID, register: true }
            : {}),
          anchors,
        })
        .pipe(Effect.mapError(toFailure));
      return {
        results: checked.results.map((result) => ({
          path: result.path,
          status: result.status,
          resolvedPath: result.resolvedPath,
          resolvedRange: result.resolvedRange,
          reason: result.reason,
          sym: result.sym,
          nodeId: result.nodeId,
          ...(result.commitUnreachable === true ? { commitUnreachable: true } : {}),
        })),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof ReaderToolkit.tools>;

export const layer = McpToolAccess.toLayer(ReaderToolkit, handlers);
