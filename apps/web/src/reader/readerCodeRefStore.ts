import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { request } from "@t3tools/client-runtime/rpc";
import {
  createEnvironmentCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  READER_WS_METHODS,
  type EnvironmentId,
  type MessageId,
  type ReaderCodeRef,
  type ReaderCodeRefsSnapshot,
  type ReaderGetCodeRefsInput,
  type ReaderGetCodeRefsResult,
  type ReaderResolveCodeRefInput,
  type ReaderResolveCodeRefResult,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { AsyncResult } from "effect/reactivity";
import { useEffect } from "react";
import { create } from "zustand";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";

export interface ThreadCodeRefsBucket {
  readonly lastSequence: number;
  readonly codeRefs: ReadonlyArray<ReaderCodeRef>;
  readonly byMessageLink: Readonly<Record<string, ReaderCodeRef>>;
  readonly byPathRange: Readonly<Record<string, ReaderCodeRef>>;
}

export interface ReaderCodeRefTransport {
  readonly getCodeRefs: (
    environmentId: EnvironmentId,
    input: ReaderGetCodeRefsInput,
  ) => Promise<ReaderGetCodeRefsResult>;
  readonly resolveCodeRef: (
    environmentId: EnvironmentId,
    input: ReaderResolveCodeRefInput,
  ) => Promise<ReaderResolveCodeRefResult>;
  readonly subscribeCodeRefs: (
    threadRef: ScopedThreadRef,
    onSnapshot: (snapshot: ReaderCodeRefsSnapshot) => void,
  ) => () => void;
}

interface ReaderCodeRefStoreState {
  readonly byThreadKey: Readonly<Record<string, ThreadCodeRefsBucket>>;
  readonly applySnapshot: (threadRef: ScopedThreadRef, snapshot: ReaderCodeRefsSnapshot) => void;
  readonly mergeCodeRefs: (
    threadRef: ScopedThreadRef,
    codeRefs: ReadonlyArray<ReaderCodeRef>,
    messageIds?: ReadonlyArray<MessageId>,
  ) => void;
  readonly clearThread: (threadRef: ScopedThreadRef) => void;
  readonly reset: () => void;
}

export function normalizeCodeRefPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
}

export function codeRefMessageLinkKey(messageId: MessageId, linkIndex: number): string {
  return `${messageId}\u0000${linkIndex}`;
}

export function codeRefPathRangeKey(path: string, startLine: number, endLine: number): string {
  return `${normalizeCodeRefPath(path)}\u0000${startLine}\u0000${endLine}`;
}

function buildBucket(
  codeRefs: ReadonlyArray<ReaderCodeRef>,
  lastSequence: number,
): ThreadCodeRefsBucket {
  const byMessageLink: Record<string, ReaderCodeRef> = {};
  const byPathRange: Record<string, ReaderCodeRef> = {};
  for (const codeRef of codeRefs) {
    byMessageLink[codeRefMessageLinkKey(codeRef.messageId, codeRef.linkIndex)] = codeRef;
    const originalKey = codeRefPathRangeKey(codeRef.path, codeRef.startLine, codeRef.endLine);
    byPathRange[originalKey] ??= codeRef;
    if (codeRef.resolvedPath !== undefined) {
      const resolvedStart = codeRef.resolvedRange?.[0] ?? codeRef.startLine;
      const resolvedEnd = codeRef.resolvedRange?.[1] ?? codeRef.endLine;
      const resolvedKey = codeRefPathRangeKey(codeRef.resolvedPath, resolvedStart, resolvedEnd);
      byPathRange[resolvedKey] ??= codeRef;
    }
  }
  return {
    lastSequence,
    codeRefs,
    byMessageLink,
    byPathRange,
  };
}

export const useReaderCodeRefStore = create<ReaderCodeRefStoreState>()((set) => ({
  byThreadKey: {},
  applySnapshot(threadRef, snapshot) {
    const threadKey = scopedThreadKey(threadRef);
    set((state) => {
      const existing = state.byThreadKey[threadKey];
      if (existing !== undefined && snapshot.sequence <= existing.lastSequence) {
        return state;
      }
      return {
        byThreadKey: {
          ...state.byThreadKey,
          [threadKey]: buildBucket(snapshot.codeRefs, snapshot.sequence),
        },
      };
    });
  },
  mergeCodeRefs(threadRef, codeRefs, messageIds) {
    const threadKey = scopedThreadKey(threadRef);
    set((state) => {
      const existing = state.byThreadKey[threadKey];
      const lastSequence = existing?.lastSequence ?? -1;
      if (!messageIds || existing === undefined) {
        return {
          byThreadKey: {
            ...state.byThreadKey,
            [threadKey]: buildBucket(codeRefs, lastSequence),
          },
        };
      }
      const replacedMessageIds = new Set<MessageId>(messageIds);
      const retained = existing.codeRefs.filter(
        (entry) => !replacedMessageIds.has(entry.messageId),
      );
      return {
        byThreadKey: {
          ...state.byThreadKey,
          [threadKey]: buildBucket([...retained, ...codeRefs], lastSequence),
        },
      };
    });
  },
  clearThread(threadRef) {
    const threadKey = scopedThreadKey(threadRef);
    set((state) => {
      if (!(threadKey in state.byThreadKey)) return state;
      const { [threadKey]: _removed, ...rest } = state.byThreadKey;
      return { byThreadKey: rest };
    });
  },
  reset() {
    set({ byThreadKey: {} });
  },
}));

const getCodeRefsCommand = createEnvironmentCommand(connectionAtomRuntime, {
  label: "reader:get-code-refs",
  execute: (input: ReaderGetCodeRefsInput) => request(READER_WS_METHODS.getCodeRefs, input),
});

const resolveCodeRefCommand = createEnvironmentCommand(connectionAtomRuntime, {
  label: "reader:resolve-code-ref",
  execute: (input: ReaderResolveCodeRefInput) => request(READER_WS_METHODS.resolveCodeRef, input),
});

const readerCodeRefsSubscriptionAtom = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "reader:subscribe-code-refs",
    tag: READER_WS_METHODS.subscribeCodeRefs,
    idleTtlMs: 30_000,
    transform: (stream) => stream.pipe(Stream.rechunk(1)),
  },
);

const defaultTransport: ReaderCodeRefTransport = {
  async getCodeRefs(environmentId, input) {
    const result = await runAtomCommand(
      appAtomRegistry,
      getCodeRefsCommand,
      { environmentId, input },
      { reportFailure: false },
    );
    if (result._tag === "Failure") {
      throw squashAtomCommandFailure(result);
    }
    return result.value;
  },
  async resolveCodeRef(environmentId, input) {
    const result = await runAtomCommand(
      appAtomRegistry,
      resolveCodeRefCommand,
      { environmentId, input },
      { reportFailure: false },
    );
    if (result._tag === "Failure") {
      throw squashAtomCommandFailure(result);
    }
    return result.value;
  },
  subscribeCodeRefs(threadRef, onSnapshot) {
    return appAtomRegistry.subscribe(
      readerCodeRefsSubscriptionAtom({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      }),
      (result) => {
        if (AsyncResult.isSuccess(result)) {
          onSnapshot(result.value);
        }
      },
      { immediate: true },
    );
  },
};

let activeTransport: ReaderCodeRefTransport = defaultTransport;

interface ActiveThreadSubscription {
  count: number;
  readonly unsubscribe: () => void;
}

const activeSubscriptions = new Map<string, ActiveThreadSubscription>();

export function setReaderCodeRefTransportForTests(transport?: ReaderCodeRefTransport): void {
  for (const entry of activeSubscriptions.values()) {
    entry.unsubscribe();
  }
  activeSubscriptions.clear();
  activeTransport = transport ?? defaultTransport;
}

export function consumeCodeRefsSnapshotStream<E, R>(
  threadRef: ScopedThreadRef,
  stream: Stream.Stream<ReaderCodeRefsSnapshot, E, R>,
): Effect.Effect<void, E, R> {
  return stream.pipe(
    Stream.rechunk(1),
    Stream.runForEach((snapshot) =>
      Effect.sync(() => {
        useReaderCodeRefStore.getState().applySnapshot(threadRef, snapshot);
      }),
    ),
  );
}

export async function fetchThreadCodeRefs(
  threadRef: ScopedThreadRef,
  messageIds?: ReadonlyArray<MessageId>,
): Promise<ReaderGetCodeRefsResult> {
  const input: ReaderGetCodeRefsInput =
    messageIds !== undefined
      ? { threadId: threadRef.threadId, messageIds }
      : { threadId: threadRef.threadId };
  const result = await activeTransport.getCodeRefs(threadRef.environmentId, input);
  useReaderCodeRefStore.getState().mergeCodeRefs(threadRef, result.codeRefs, messageIds);
  return result;
}

export function subscribeThreadCodeRefs(threadRef: ScopedThreadRef): () => void {
  const threadKey = scopedThreadKey(threadRef);
  const existing = activeSubscriptions.get(threadKey);
  if (existing) {
    existing.count += 1;
  } else {
    const unsubscribe = activeTransport.subscribeCodeRefs(threadRef, (snapshot) => {
      useReaderCodeRefStore.getState().applySnapshot(threadRef, snapshot);
    });
    activeSubscriptions.set(threadKey, { count: 1, unsubscribe });
  }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = activeSubscriptions.get(threadKey);
    if (!current) return;
    current.count -= 1;
    if (current.count <= 0) {
      activeSubscriptions.delete(threadKey);
      current.unsubscribe();
    }
  };
}

export function resolveCodeRefViaRpc(
  environmentId: EnvironmentId,
  input: ReaderResolveCodeRefInput,
): Promise<ReaderResolveCodeRefResult> {
  return activeTransport.resolveCodeRef(environmentId, input);
}

export function findThreadCodeRef(
  bucket: ThreadCodeRefsBucket | null,
  query: {
    readonly messageId?: MessageId | undefined;
    readonly linkIndex?: number | undefined;
    readonly paths?: ReadonlyArray<string | null | undefined>;
    readonly startLine?: number | undefined;
    readonly endLine?: number | undefined;
  },
): ReaderCodeRef | null {
  if (!bucket) return null;
  if (query.messageId !== undefined && query.linkIndex !== undefined) {
    const direct = bucket.byMessageLink[codeRefMessageLinkKey(query.messageId, query.linkIndex)];
    if (direct) return direct;
  }
  if (query.startLine === undefined || !query.paths?.length) return null;
  const startLine = query.startLine;
  const endLine = query.endLine ?? startLine;
  const normalizedPaths = query.paths
    .filter(
      (candidate): candidate is string => typeof candidate === "string" && candidate.length > 0,
    )
    .map(normalizeCodeRefPath);
  if (normalizedPaths.length === 0) return null;
  if (query.messageId !== undefined) {
    for (const candidate of normalizedPaths) {
      const sameMessage = bucket.codeRefs.find((entry) => {
        if (entry.messageId !== query.messageId) return false;
        const entryPath = normalizeCodeRefPath(entry.path);
        const resolvedPath =
          entry.resolvedPath !== undefined ? normalizeCodeRefPath(entry.resolvedPath) : null;
        if (entryPath === candidate && entry.startLine === startLine && entry.endLine === endLine) {
          return true;
        }
        if (resolvedPath === candidate) {
          const resolvedStart = entry.resolvedRange?.[0] ?? entry.startLine;
          const resolvedEnd = entry.resolvedRange?.[1] ?? entry.endLine;
          return resolvedStart === startLine && resolvedEnd === endLine;
        }
        return false;
      });
      if (sameMessage) return sameMessage;
    }
  }
  for (const candidate of normalizedPaths) {
    const fallback = bucket.byPathRange[codeRefPathRangeKey(candidate, startLine, endLine)];
    if (fallback) return fallback;
  }
  return null;
}

export function useThreadCodeRefs(
  threadRef: ScopedThreadRef | undefined,
): ThreadCodeRefsBucket | null {
  const environmentId = threadRef?.environmentId;
  const threadId = threadRef?.threadId;
  const threadKey =
    environmentId !== undefined && threadId !== undefined
      ? scopedThreadKey({ environmentId, threadId })
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the thread's live reader CodeRefs stream while mounted
  useEffect(() => {
    if (environmentId === undefined || threadId === undefined) return;
    return subscribeThreadCodeRefs({ environmentId, threadId });
  }, [environmentId, threadId]);

  return useReaderCodeRefStore((state) =>
    threadKey !== null ? (state.byThreadKey[threadKey] ?? null) : null,
  );
}
