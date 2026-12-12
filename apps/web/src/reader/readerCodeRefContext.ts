import { ComposerContextId, UnknownContextRecord } from "@t3tools/contracts";
import { sanitizeComposerContextLabel } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import {
  type ComposerThreadTarget,
  createEmptyThreadDraft,
  draftInsertionHandler,
  resolveComposerDraftKey,
  useComposerDraftStore,
} from "../composerDraftStore";
import { ensureInlineContextReferences } from "../lib/composerContextReferences";
import { randomUUID } from "../lib/utils";

import { READER_CODE_REF_KIND } from "./readerDraftRecords";

export { READER_CODE_REF_KIND };
export const MAX_READER_CODE_REF_CODE_CHARS = 8_000;

const line = Schema.Int.check(Schema.isGreaterThan(0));
const nullableText = Schema.NullOr(Schema.String);
const payloadSchema = Schema.Struct({
  path: Schema.NonEmptyString,
  startLine: line,
  endLine: line,
  rev: Schema.Struct({ commit: nullableText, dirtyHash: nullableText }),
  symbol: Schema.optionalKey(nullableText),
  nodeId: Schema.optionalKey(nullableText),
  code: Schema.String.check(Schema.isMaxLength(MAX_READER_CODE_REF_CODE_CHARS)),
});
export type ReaderCodeRefPayload = typeof payloadSchema.Type;
const isPayload = Schema.is(payloadSchema);

export function parseReaderCodeRefPayload(payload: unknown): ReaderCodeRefPayload | null {
  return isPayload(payload) && payload.path.trim() && payload.endLine >= payload.startLine
    ? payload
    : null;
}

export function formatReaderCodeRefLabel(payload: ReaderCodeRefPayload): string {
  const basename = payload.path.split(/[/\\]/).at(-1);
  const end = payload.endLine === payload.startLine ? "" : `-${payload.endLine}`;
  return `${basename}:L${payload.startLine}${end}`;
}

export function buildReaderCodeRefContextRecord(payload: ReaderCodeRefPayload) {
  const code = payload.code
    .slice(0, MAX_READER_CODE_REF_CODE_CHARS)
    .replace(/[\uD800-\uDBFF]$/u, "");
  const bounded = parseReaderCodeRefPayload({ ...payload, code });
  if (!bounded) throw new TypeError("Invalid reader code reference");
  return UnknownContextRecord.make({
    version: 1,
    kind: READER_CODE_REF_KIND,
    contextId: ComposerContextId.make(randomUUID()),
    label: sanitizeComposerContextLabel(formatReaderCodeRefLabel(bounded), READER_CODE_REF_KIND),
    payload: bounded,
  });
}

export const readerQuestions = new EventTarget();

export function mergeReaderRecords(
  target: ComposerThreadTarget,
  records?: readonly UnknownContextRecord[],
  insertAtCaret = false,
) {
  if (!records?.length) return;
  const key = resolveComposerDraftKey(useComposerDraftStore.getState(), target);
  if (!key) return;
  if (insertAtCaret) readerQuestions.dispatchEvent(new CustomEvent("ask", { detail: key }));
  const inserted = insertAtCaret && draftInsertionHandler(key)?.(records);
  useComposerDraftStore.setState((state) => {
    const draft = state.draftsByThreadKey[key] ?? createEmptyThreadDraft();
    const byId = new Map(draft.readerRecords?.map((record) => [record.contextId, record]));
    for (const record of records) byId.set(record.contextId, record);
    const prompt =
      insertAtCaret && !inserted
        ? ensureInlineContextReferences(draft.prompt, records)
        : draft.prompt;
    return {
      draftsByThreadKey: {
        ...state.draftsByThreadKey,
        [key]: { ...draft, prompt, readerRecords: [...byId.values()] },
      },
    };
  });
}

export function attachReaderCodeRefToComposer(
  target: ComposerThreadTarget,
  payload: ReaderCodeRefPayload,
) {
  const record = buildReaderCodeRefContextRecord(payload);
  mergeReaderRecords(target, [record], true);
  return record;
}
