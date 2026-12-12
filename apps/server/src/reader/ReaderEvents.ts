import {
  type ReaderLayout,
  type ReaderCard,
  type ReaderContentRef,
  type ReaderOpenLocation,
  type ReaderResolveCodeRefInput,
  type ReaderResolveCodeRefResult,
  type ReaderUiCommand,
  ReaderRpcError,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ReaderDatabase from "./ReaderDatabase.ts";

export const make = Effect.fn("ReaderEvents.make")(function* (
  resolveThreadWorkspaceRoot: (threadId: ThreadId) => Effect.Effect<string | undefined>,
  resolveCodeRef: (
    input: ReaderResolveCodeRefInput,
  ) => Effect.Effect<ReaderResolveCodeRefResult, ReaderRpcError>,
) {
  const db = yield* ReaderDatabase.ReaderDatabase;
  const random = yield* SecureRandom.SecureRandom;
  const cards = yield* PubSub.unbounded<{
    threadId: ThreadId;
    cards: readonly ReaderCard[];
    expand: boolean;
  }>();
  const commands = yield* PubSub.unbounded<{ threadId: ThreadId; command: ReaderUiCommand }>();
  const viewers = new Map<ThreadId, number>();

  const getLayout = Effect.fn("ReaderService.getLayout")(function* (
    threadId: ThreadId,
    clientId: string,
  ) {
    return yield* db.getLayout(threadId, clientId).pipe(
      Effect.tapError((cause) => Effect.logWarning("Reader layout storage failed", { cause })),
      Effect.mapError(
        () =>
          new ReaderRpcError({
            code: "storage_error",
            message: "Could not read the reading layout.",
          }),
      ),
    );
  });
  const saveLayout = Effect.fn("ReaderService.saveLayout")(function* (
    threadId: ThreadId,
    clientId: string,
    layout: ReaderLayout,
  ) {
    if (!(yield* resolveThreadWorkspaceRoot(threadId))) {
      return yield* new ReaderRpcError({
        code: "workspace_not_found",
        message: "No workspace found for this conversation.",
      });
    }
    yield* db.saveLayout(threadId, clientId, layout).pipe(
      Effect.tapError((cause) => Effect.logWarning("Reader layout storage failed", { cause })),
      Effect.mapError(
        () =>
          new ReaderRpcError({
            code: "storage_error",
            message: "Could not save the reading layout.",
          }),
      ),
    );
  });

  const listCards = Effect.fn("ReaderService.listCards")(function* (threadId: ThreadId) {
    return yield* db.listCards(threadId).pipe(
      Effect.tapError((cause) => Effect.logWarning("Reader card storage failed", { cause })),
      Effect.mapError(
        () =>
          new ReaderRpcError({
            code: "storage_error",
            message: "Could not read the conversation cards.",
          }),
      ),
    );
  });

  const saveCard = Effect.fn("ReaderService.saveCard")(function* (
    threadId: ThreadId,
    card: ReaderCard,
    expand = false,
  ) {
    if (!(yield* resolveThreadWorkspaceRoot(threadId))) {
      return yield* new ReaderRpcError({
        code: "workspace_not_found",
        message: "No workspace found for this conversation.",
      });
    }
    const inserted = yield* db.saveCard(threadId, card).pipe(
      Effect.tapError((cause) => Effect.logWarning("Reader card storage failed", { cause })),
      Effect.mapError(
        () =>
          new ReaderRpcError({
            code: "storage_error",
            message: "Could not save the conversation card.",
          }),
      ),
    );
    if (inserted) yield* PubSub.publish(cards, { threadId, cards: [card], expand });
  });

  const showCard = Effect.fn("ReaderService.showCard")(function* (
    threadId: ThreadId,
    content: ReaderContentRef,
    expand: boolean,
  ) {
    const cardId = yield* random.uuidV4();
    yield* saveCard(
      threadId,
      { cardId, content, createdAt: DateTime.formatIso(yield* DateTime.now) },
      expand,
    );
    return { cardId };
  });

  const subscribeCards = Effect.fn("ReaderService.subscribeCards")(function* (threadId: ThreadId) {
    const subscription = yield* PubSub.subscribe(cards);
    const initial = yield* listCards(threadId);
    return Stream.concat(
      Stream.make({ cards: initial, expand: false }),
      Stream.fromSubscription(subscription).pipe(
        Stream.filter((event) => event.threadId === threadId),
        Stream.map(({ cards, expand }) => ({ cards, expand })),
      ),
    );
  });

  const subscribeUiCommands = Effect.fn("ReaderService.subscribeUiCommands")(function* (
    threadId: ThreadId,
  ) {
    const subscription = yield* PubSub.subscribe(commands);
    // Only the short-lived, opt-in subscription counts. Chat history viewers may be idle or on mobile.
    yield* Effect.acquireRelease(
      Effect.sync(() => viewers.set(threadId, (viewers.get(threadId) ?? 0) + 1)),
      () =>
        Effect.sync(() => {
          const remaining = (viewers.get(threadId) ?? 1) - 1;
          if (remaining > 0) viewers.set(threadId, remaining);
          else viewers.delete(threadId);
        }),
    );
    return Stream.fromSubscription(subscription).pipe(
      Stream.filter((event) => event.threadId === threadId),
      Stream.map((event) => event.command),
    );
  });

  const openLocation = Effect.fn("ReaderService.openLocation")(function* (
    threadId: ThreadId,
    location: ReaderOpenLocation,
  ) {
    const { codeRef, totalLines } = yield* resolveCodeRef({ threadId, ...location });
    if (
      codeRef.status === "lost" ||
      totalLines === null ||
      codeRef.endLine < codeRef.startLine ||
      codeRef.endLine > totalLines
    ) {
      return yield* new ReaderRpcError({
        code: "invalid_path",
        message: "Select an existing file and line range in this workspace.",
      });
    }
    const requestId = yield* random.uuidV4();
    const delivered = viewers.has(threadId);
    if (delivered) {
      yield* PubSub.publish(commands, {
        threadId,
        command: {
          requestId,
          path: codeRef.path,
          startLine: codeRef.startLine,
          endLine: codeRef.endLine,
        },
      });
    }
    return { requestId, delivered };
  });

  return {
    getLayout,
    saveLayout,
    listCards,
    saveCard,
    showCard,
    subscribeCards,
    subscribeUiCommands,
    openLocation,
  };
});
