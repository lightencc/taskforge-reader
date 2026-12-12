import { READER_WS_METHODS, ReaderRpcGroup, RpcScopeAuthorization } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { RpcInstrumentation } from "../observability/RpcInstrumentation.ts";
import * as ReaderService from "./ReaderService.ts";

export type ReaderWsRpc = {
  readonly _tag: (typeof READER_WS_METHODS)[keyof typeof READER_WS_METHODS];
};

export const isReaderWsRpc = (rpc: { readonly _tag: string }): boolean =>
  rpc._tag.startsWith("reader.");

export const ReaderServerRpcGroup =
  ReaderRpcGroup.middleware(RpcScopeAuthorization).middleware(RpcInstrumentation);

export const makeHandlers = Effect.gen(function* () {
  const readerService = yield* ReaderService.ReaderService;
  return yield* ReaderServerRpcGroup.toHandlers({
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

export const layerReaderRpcHandlers = Layer.effectContext(makeHandlers);
