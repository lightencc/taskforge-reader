import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2DomainEvent,
  type ThreadId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { threadWorkspaceRoot } from "../project/threadWorkspaceRoot.ts";
import { forkParked } from "../serverActivation.ts";
import * as ReaderDatabase from "./ReaderDatabase.ts";
import * as ReaderService from "./ReaderService.ts";
import { resolveMessageCodeRefs } from "./RefResolver.ts";

export class RefResolverReactor extends Context.Service<
  RefResolverReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/reader/RefResolverReactor") {}

function shouldHandleEvent(event: OrchestrationV2DomainEvent): boolean {
  switch (event.type) {
    case "thread.deleted":
    case "thread.archived":
      return true;
    case "checkpoint.captured":
      return event.payload.status === "ready" && event.payload.runId !== null;
    case "turn-item.updated":
      return (
        event.payload.type === "assistant_message" &&
        !event.payload.streaming &&
        !isOrchestrationV2WorkActive(event.payload.status) &&
        event.payload.text.length > 0
      );
    case "message.updated":
      return (
        event.payload.role === "assistant" &&
        !event.payload.streaming &&
        event.payload.text.length > 0
      );
    default:
      return false;
  }
}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const readerDb = yield* ReaderDatabase.ReaderDatabase;
  const readerService = yield* ReaderService.ReaderService;
  const resolverContext = yield* Effect.context<
    | FileSystem.FileSystem
    | Path.Path
    | ProcessRunner.ProcessRunner
    | ReaderDatabase.ReaderDatabase
    | ProjectService.ProjectService
    | ThreadManagementService.ThreadManagementService
  >();

  const handle: RefResolverReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (!shouldHandleEvent(event)) return;

      switch (event.type) {
        case "thread.deleted":
        case "thread.archived": {
          yield* readerService.detach(event.threadId);
          yield* readerDb.deleteThreadData(event.threadId, event.type);
          yield* readerService.publishThreadUpdate(event.threadId);
          return;
        }

        case "checkpoint.captured": {
          yield* readerService.refreshNotes(event.threadId);
          if (event.payload.runId === null) return;
          const cwd = yield* threadWorkspaceRoot(event.threadId).pipe(
            Effect.provide(resolverContext),
          );
          if (cwd === undefined) return;

          const { messages } = yield* projections.getThreadRecords(event.threadId, ["messages"], {
            messageRunIds: [event.payload.runId],
            messageRoles: ["assistant"],
          });
          const finalized = messages.filter(
            (message) => !message.streaming && message.text.length > 0,
          );
          if (finalized.length === 0) return;

          const results = yield* Effect.forEach(finalized, (message) =>
            resolveMessageCodeRefs({
              threadId: event.threadId,
              messageId: message.id,
              markdown: message.text,
              cwd,
              checkpointRef: event.payload.ref,
            }).pipe(Effect.provide(resolverContext)),
          );
          if (results.some((refs) => refs.length > 0)) {
            yield* readerService.publishThreadUpdate(event.threadId);
          }
          return;
        }

        case "turn-item.updated": {
          if (event.payload.type !== "assistant_message") return;
          const cwd = yield* threadWorkspaceRoot(event.threadId).pipe(
            Effect.provide(resolverContext),
          );
          if (cwd === undefined) return;

          const refs = yield* resolveMessageCodeRefs({
            threadId: event.threadId,
            messageId: event.payload.messageId,
            markdown: event.payload.text,
            cwd,
          }).pipe(Effect.provide(resolverContext));
          if (refs.length > 0) {
            yield* readerService.publishThreadUpdate(event.threadId);
          }
          return;
        }

        case "message.updated": {
          const cwd = yield* threadWorkspaceRoot(event.threadId).pipe(
            Effect.provide(resolverContext),
          );
          if (cwd === undefined) return;

          const refs = yield* resolveMessageCodeRefs({
            threadId: event.threadId,
            messageId: event.payload.id,
            markdown: event.payload.text,
            cwd,
          }).pipe(Effect.provide(resolverContext));
          if (refs.length > 0) {
            yield* readerService.publishThreadUpdate(event.threadId);
          }
          return;
        }

        default:
          return;
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Reader RefResolverReactor failed to handle domain event.", {
                threadId: event.threadId,
                eventType: event.type,
                cause,
              }),
        ),
      ),
  );

  const start: RefResolverReactor["Service"]["start"] = Effect.fn("RefResolverReactor.start")(
    function* () {
      const threadReactions = yield* KeyedLock.makeRunner<ThreadId>();
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, (event) =>
          shouldHandleEvent(event)
            ? threadReactions.run(event.threadId, handle(event))
            : Effect.void,
        ).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Reader RefResolverReactor event stream failed.", { cause }),
          ),
        ),
      );
    },
  );

  return RefResolverReactor.of({ start, handle });
});

export const layer = Layer.effect(RefResolverReactor, make);
