import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createEnvironmentRpcCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  READER_WS_METHODS,
  ReaderReading,
  type ReaderLayout,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useEffect } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { randomUUID } from "../lib/utils";
import { useRightPanelStore } from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentScope } from "../state/session";
import { restorePanel } from "./readerSurface";

const load = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:load-layout",
  tag: READER_WS_METHODS.getLayout,
});
const save = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "reader:save-layout",
  tag: READER_WS_METHODS.saveLayout,
});
const clientKey = "reader.layoutClient";
function layoutClient() {
  const existing = readLocalStorageValue(clientKey, "", Schema.String);
  if (existing) return existing;
  const id = randomUUID();
  writeLocalStorageValue(clientKey, id, "", Schema.String);
  return id;
}

export function readingKey(threadKey: string) {
  return `reader.reading.v1:${threadKey}`;
}

export function useReaderLayout(thread: ScopedThreadRef | null) {
  const environmentId = thread?.environmentId;
  const threadId = thread?.threadId;
  const enabled = useEnvironmentScope(environmentId ?? null, AuthOrchestrationOperateScope);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile the synchronous UI cache with this device's SQLite snapshot, ignoring reads overtaken by interaction.
  useEffect(() => {
    if (!threadId || !environmentId || !enabled) return;
    const key = scopedThreadKey({ environmentId, threadId });
    const input = { threadId, clientId: layoutClient() };
    const storageKey = readingKey(key);
    let cancelled = false;
    let restoring = false;
    let changed = false;
    const snapshot = (): ReaderLayout => {
      const panel = useRightPanelStore.getState().byThreadKey[key];
      const tabs =
        panel?.surfaces.filter(
          (t): t is ReaderLayout["tabs"][number] =>
            t.kind === "reader" && t.subkind !== "symbol-wiki",
        ) ?? [];
      const active = tabs.find((t) => t.id === panel?.activeSurfaceId)?.id ?? null;
      return {
        reading: readLocalStorageValue(storageKey, null, ReaderReading),
        tabs,
        active,
        open: !!active && !!panel?.isOpen,
        maximized: !!active && !!panel?.maximized,
      };
    };
    let previous = JSON.stringify(snapshot());
    let writes = Promise.resolve();
    const persist = () => {
      if (restoring) return;
      const layout = snapshot();
      const next = JSON.stringify(layout);
      if (previous === next) return;
      previous = next;
      changed = true;
      writes = writes.then(async () => {
        await runAtomCommand(
          appAtomRegistry,
          save,
          { environmentId, input: { ...input, layout } },
          { reportFailure: false },
        );
      });
    };
    const stopHistory = subscribeLocalStorageKey(storageKey, persist);
    const stopPanel = useRightPanelStore.subscribe((state, old) => {
      if (state.byThreadKey[key] !== old.byThreadKey[key]) persist();
    });
    void runAtomCommand(
      appAtomRegistry,
      load,
      { environmentId, input },
      { reportFailure: false },
    ).then((result) => {
      if (cancelled || changed || result._tag === "Failure") return;
      const saved = result.value;
      const current = snapshot();
      restoring = true;
      if (saved) {
        if (saved.reading && !current.reading)
          writeLocalStorageValue(storageKey, saved.reading, null, ReaderReading);
        if (saved.tabs.length && !useRightPanelStore.getState().byThreadKey[key]?.surfaces.length) {
          const panel = {
            isOpen: saved.open,
            activeSurfaceId: saved.active ?? saved.tabs[0]!.id,
            surfaces: [...saved.tabs],
            ...(saved.maximized ? { maximized: true as const } : {}),
          };
          restorePanel(panel);
          useRightPanelStore.setState((state) => ({
            byThreadKey: { ...state.byThreadKey, [key]: panel },
          }));
        }
      }
      restoring = false;
      if (!saved && (current.reading || current.tabs.length)) {
        previous = "";
        persist();
      } else previous = JSON.stringify(snapshot());
    });
    return () => {
      cancelled = true;
      stopHistory();
      stopPanel();
    };
  }, [environmentId, threadId, enabled]);
}
