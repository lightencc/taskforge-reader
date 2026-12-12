import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  READER_WS_METHODS,
  type ReaderCard,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { useEffect } from "react";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { connectionAtomRuntime } from "../connection/runtime";
import { readEnvironmentScope } from "../state/session";

const save = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:save-card",
  tag: READER_WS_METHODS.saveCard,
});
const cards = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "reader:cards",
  tag: READER_WS_METHODS.subscribeCards,
  idleTtlMs: 0,
  transform: (stream) => stream.pipe(Stream.rechunk(1)),
});

export async function saveReaderCard(
  { environmentId, threadId }: ScopedThreadRef,
  card: ReaderCard,
) {
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
  await runAtomCommand(appAtomRegistry, save, { environmentId, input: { threadId, card } });
}

export function useReaderCards(
  threadRef: ScopedThreadRef | null,
  restore: (thread: ScopedThreadRef, cards: readonly ReaderCard[], expand: boolean) => void,
) {
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the persisted cards and subscribes to this conversation's new cards
  useEffect(() => {
    if (environmentId === undefined || threadId === undefined) return;
    return appAtomRegistry.subscribe(
      cards({ environmentId, input: { threadId } }),
      (result) => {
        if (!AsyncResult.isSuccess(result) || result.waiting) return;
        restore(
          { environmentId, threadId },
          result.value.cards,
          result.value.expand && !document.hidden,
        );
      },
      { immediate: true },
    );
  }, [environmentId, threadId, restore]);
}
