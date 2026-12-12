import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type ReaderCodeRef,
  type ReaderCodeRefsSnapshot,
  type ReaderResolveCodeRefResult,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { resolveReaderCodeRef } from "./CodeRefPanel";
import {
  codeRefMessageLinkKey,
  consumeCodeRefsSnapshotStream,
  fetchThreadCodeRefs,
  findThreadCodeRef,
  resolveCodeRefViaRpc,
  setReaderCodeRefTransportForTests,
  subscribeThreadCodeRefs,
  useReaderCodeRefStore,
  type ReaderCodeRefTransport,
} from "./readerCodeRefStore";

const threadRef = {
  environmentId: EnvironmentId.make("env-reader"),
  threadId: ThreadId.make("thread-reader"),
};

function makeCodeRef(overrides: Partial<ReaderCodeRef> = {}): ReaderCodeRef {
  return {
    threadId: threadRef.threadId,
    messageId: MessageId.make("msg-1"),
    linkIndex: 0,
    path: "src/create.ts",
    startLine: 42,
    endLine: 60,
    rev: { commit: "abcdef1234567890", dirtyHash: "dirty123" },
    snippetHash: "hash-1",
    snippet: "export function create() {\n  return 42;\n}",
    sym: "create",
    status: "exact",
    resolvedPath: "src/create.ts",
    resolvedRange: [42, 60],
    reason: "exact-match",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTransport(overrides: Partial<ReaderCodeRefTransport> = {}): ReaderCodeRefTransport {
  return {
    getCodeRefs: vi.fn(async () => ({ threadId: threadRef.threadId, codeRefs: [] })),
    resolveCodeRef: vi.fn(async () => ({
      codeRef: makeCodeRef(),
      fileContent: "export function create() {\n  return 42;\n}",
      totalLines: 3,
      oldSnippet: null,
      language: "typescript",
    })),
    subscribeCodeRefs: vi.fn(() => () => {}),
    ...overrides,
  };
}

afterEach(() => {
  setReaderCodeRefTransportForTests();
  useReaderCodeRefStore.getState().reset();
});

describe("readerCodeRefStore", () => {
  it("fetches CodeRefs via reader.getCodeRefs and indexes by message/linkIndex and path/range fallback", async () => {
    const first = makeCodeRef({
      messageId: MessageId.make("msg-1"),
      linkIndex: 0,
      path: "src/create.ts",
      startLine: 42,
      endLine: 60,
    });
    const second = makeCodeRef({
      messageId: MessageId.make("msg-2"),
      linkIndex: 1,
      path: "src/update.ts",
      startLine: 10,
      endLine: 15,
      status: "moved",
      resolvedPath: "src/renamed.ts",
      resolvedRange: [20, 25],
    });
    const transport = makeTransport({
      getCodeRefs: vi.fn(async () => ({
        threadId: threadRef.threadId,
        codeRefs: [first, second],
      })),
    });
    setReaderCodeRefTransportForTests(transport);

    const result = await fetchThreadCodeRefs(threadRef);
    expect(result.codeRefs).toHaveLength(2);
    expect(transport.getCodeRefs).toHaveBeenCalledWith(threadRef.environmentId, {
      threadId: threadRef.threadId,
    });

    const bucket = useReaderCodeRefStore.getState().byThreadKey[scopedThreadKey(threadRef)] ?? null;
    expect(bucket).not.toBeNull();
    expect(bucket?.byMessageLink[codeRefMessageLinkKey(first.messageId, 0)]).toEqual(first);
    expect(
      findThreadCodeRef(bucket, {
        messageId: second.messageId,
        linkIndex: 1,
      }),
    ).toEqual(second);
    // Fallback lookup when messageId is omitted matches by normalized path + startLine + endLine.
    expect(
      findThreadCodeRef(bucket, {
        paths: ["./src/create.ts"],
        startLine: 42,
        endLine: 60,
      }),
    ).toEqual(first);
    expect(
      findThreadCodeRef(bucket, {
        paths: ["src/renamed.ts"],
        startLine: 20,
        endLine: 25,
      }),
    ).toEqual(second);
  });

  it("subscribes with ref-counting and monotonically ignores stale or duplicate sequences", () => {
    let emit: ((snapshot: ReaderCodeRefsSnapshot) => void) | undefined;
    const unsubscribeSpy = vi.fn();
    const transport = makeTransport({
      subscribeCodeRefs: vi.fn((_ref, onSnapshot) => {
        emit = onSnapshot;
        return unsubscribeSpy;
      }),
    });
    setReaderCodeRefTransportForTests(transport);

    const unsub1 = subscribeThreadCodeRefs(threadRef);
    const unsub2 = subscribeThreadCodeRefs(threadRef);
    expect(transport.subscribeCodeRefs).toHaveBeenCalledTimes(1);

    const initialRef = makeCodeRef({ status: "exact" });
    const movedRef = makeCodeRef({ status: "moved", resolvedRange: [50, 68] });
    const staleRef = makeCodeRef({ status: "lost" });
    const changedRef = makeCodeRef({ status: "changed" });

    emit!({ threadId: threadRef.threadId, sequence: 0, codeRefs: [initialRef] });
    expect(
      useReaderCodeRefStore.getState().byThreadKey[scopedThreadKey(threadRef)]?.lastSequence,
    ).toBe(0);
    expect(
      useReaderCodeRefStore.getState().byThreadKey[scopedThreadKey(threadRef)]?.codeRefs[0]?.status,
    ).toBe("exact");

    emit!({ threadId: threadRef.threadId, sequence: 2, codeRefs: [movedRef] });
    expect(
      useReaderCodeRefStore.getState().byThreadKey[scopedThreadKey(threadRef)]?.codeRefs[0]?.status,
    ).toBe("moved");

    // Stale (1 < 2) and duplicate (2 <= 2) snapshots are ignored.
    emit!({ threadId: threadRef.threadId, sequence: 1, codeRefs: [staleRef] });
    emit!({ threadId: threadRef.threadId, sequence: 2, codeRefs: [staleRef] });
    const afterStale = useReaderCodeRefStore.getState().byThreadKey[scopedThreadKey(threadRef)];
    expect(afterStale?.lastSequence).toBe(2);
    expect(afterStale?.codeRefs[0]?.status).toBe("moved");

    emit!({ threadId: threadRef.threadId, sequence: 3, codeRefs: [changedRef] });
    expect(
      useReaderCodeRefStore.getState().byThreadKey[scopedThreadKey(threadRef)]?.codeRefs[0]?.status,
    ).toBe("changed");

    unsub1();
    expect(unsubscribeSpy).not.toHaveBeenCalled();
    unsub2();
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1);
  });

  effectIt.effect(
    "consumes snapshot streams with Stream.rechunk(1) and monotonic sequence filtering",
    () => {
      const seq1 = makeCodeRef({ status: "exact" });
      const seq3 = makeCodeRef({ status: "moved", resolvedRange: [44, 62] });
      const seq2Stale = makeCodeRef({ status: "lost" });
      const snapshots = Stream.fromIterable<ReaderCodeRefsSnapshot>([
        { threadId: threadRef.threadId, sequence: 1, codeRefs: [seq1] },
        { threadId: threadRef.threadId, sequence: 3, codeRefs: [seq3] },
        { threadId: threadRef.threadId, sequence: 2, codeRefs: [seq2Stale] },
      ]);

      return consumeCodeRefsSnapshotStream(threadRef, snapshots).pipe(
        Effect.andThen(
          Effect.sync(() => {
            const bucket = useReaderCodeRefStore.getState().byThreadKey[scopedThreadKey(threadRef)];
            expect(bucket?.lastSequence).toBe(3);
            expect(bucket?.codeRefs).toEqual([seq3]);
          }),
        ),
      );
    },
  );

  it("resolves a single CodeRef via reader.resolveCodeRef RPC and maps into CodeRefResolution", async () => {
    const rpcResponse: ReaderResolveCodeRefResult = {
      codeRef: makeCodeRef({
        status: "changed",
        resolvedPath: "src/create.ts",
        resolvedRange: [45, 63],
        reason: "snippet-modified",
        sym: "createHandler",
      }),
      fileContent: "line1\nline2\nline3",
      totalLines: 3,
      oldSnippet: "const prev = true;",
      language: "typescript",
    };
    const transport = makeTransport({
      resolveCodeRef: vi.fn(async () => rpcResponse),
    });
    setReaderCodeRefTransportForTests(transport);

    const direct = await resolveCodeRefViaRpc(threadRef.environmentId, {
      threadId: threadRef.threadId,
      path: "src/create.ts",
      startLine: 42,
      endLine: 60,
    });
    expect(direct).toEqual(rpcResponse);

    const resolved = await resolveReaderCodeRef(
      {
        kind: "reader",
        subkind: "coderef",
        id: "reader:test",
        path: "src/create.ts",
        startLine: 42,
        endLine: 60,
        rev: { commit: "abcdef1234567890", dirtyHash: null },
      },
      threadRef,
      "/tmp/repo",
    );
    expect(resolved).toEqual({
      path: "src/create.ts",
      startLine: 45,
      endLine: 63,
      status: "changed",
      relocationReason: "snippet-modified",
      sym: "createHandler",
      snippet: "const prev = true;",
      contents: "line1\nline2\nline3",
    });
  });
});
