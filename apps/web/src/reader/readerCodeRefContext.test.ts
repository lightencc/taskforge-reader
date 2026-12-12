import { deriveComposerSendState, snapshotComposerSend } from "../components/ChatView.logic";
import { UnknownContextRecord } from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { buildMessageContext } from "../lib/composerContextRecords";
import {
  attachReaderCodeRefToComposer,
  buildReaderCodeRefContextRecord,
  parseReaderCodeRefPayload,
  MAX_READER_CODE_REF_CODE_CHARS,
} from "./readerCodeRefContext";

const isUnknownRecord = Schema.is(UnknownContextRecord);

const payload = {
  path: "src/lib/reader.ts",
  startLine: 42,
  endLine: 60,
  rev: { commit: "ab12cd3456", dirtyHash: "d123" },
  symbol: "read",
  nodeId: "parse",
  code: "return read(file);",
};

it("sends the selected lines and revision through an unknown record in the active draft", () => {
  const target = DraftId.make("reader-draft");
  const record = attachReaderCodeRefToComposer(target, payload);
  try {
    const draft = useComposerDraftStore.getState().getComposerDraft(target)!;
    expect(
      deriveComposerSendState({ prompt: draft.prompt, imageCount: 0, terminalContexts: [] })
        .hasSendableContent,
    ).toBe(true);
    const snapshot = snapshotComposerSend({ ...draft, sendableTerminalContexts: [] });
    const context = buildMessageContext({ ...snapshot, attachments: [] });
    expect(isUnknownRecord(record)).toBe(true);
    expect(record.label).toBe("reader.ts:L42-60");
    const prompt = projectComposerContextForProvider({
      text: draft.prompt,
      records: context!.records,
    });
    expect(prompt).toContain(JSON.stringify(payload));
    expect(
      snapshotComposerSend({ ...draft, prompt: "deleted", sendableTerminalContexts: [] })
        .readerRecords,
    ).toEqual([]);
  } finally {
    useComposerDraftStore.getState().clearComposerContent(target);
  }
});

it("bounds code without splitting a surrogate pair and rejects invalid line ranges", () => {
  const record = buildReaderCodeRefContextRecord({
    ...payload,
    endLine: 42,
    code: "a".repeat(MAX_READER_CODE_REF_CODE_CHARS - 1) + "😀",
  });
  expect(parseReaderCodeRefPayload(record.payload)?.code).toBe("a".repeat(7999));
  expect(record.label).toBe("reader.ts:L42");
  expect(parseReaderCodeRefPayload({ ...payload, endLine: 41 })).toBeNull();
  expect(parseReaderCodeRefPayload(null)).toBeNull();
});
