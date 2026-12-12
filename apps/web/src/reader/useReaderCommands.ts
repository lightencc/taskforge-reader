import { createEnvironmentRpcSubscriptionAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { READER_WS_METHODS, type ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { useEffect } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useRightPanelStore } from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";

const commands = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "reader:ui-commands",
  tag: READER_WS_METHODS.subscribeUiCommands,
  idleTtlMs: 0,
  transform: (stream) => stream.pipe(Stream.rechunk(1)),
});

export function useAllowReaderCommands() {
  return useLocalStorage("reader.allowOpenLocation", true, Schema.Boolean);
}

export function useReaderCommands(threadRef: ScopedThreadRef | null) {
  const [enabled] = useAllowReaderCommands();
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only a visible conversation can receive ephemeral code reveals
  useEffect(() => {
    if (!enabled || environmentId === undefined || threadId === undefined) return;
    let disconnect: (() => void) | undefined;
    let lastRequestId: string | undefined;
    const update = () => {
      disconnect?.();
      if (document.visibilityState !== "visible") return;
      disconnect = appAtomRegistry.subscribe(
        commands({ environmentId, input: { threadId } }),
        (result) => {
          if (!AsyncResult.isSuccess(result) || result.waiting || document.hidden) return;
          const { requestId, path, startLine, endLine } = result.value;
          if (requestId === lastRequestId) return;
          lastRequestId = requestId;
          useRightPanelStore
            .getState()
            .openReaderCodeRef(
              { environmentId, threadId },
              { path, startLine, endLine: endLine ?? startLine },
            );
        },
        { immediate: false },
      );
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      disconnect?.();
    };
  }, [enabled, environmentId, threadId]);
}
