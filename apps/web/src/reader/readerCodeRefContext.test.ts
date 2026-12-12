import { parsePatchFiles } from "@pierre/diffs/utils/parsePatchFiles";
import { diffSelection } from "./notes/diffSelection";
import { noteRecord } from "./notes/noteContext";
import { deriveComposerSendState, snapshotComposerSend } from "../components/ChatView.logic";
import { UnknownContextRecord } from "@t3tools/contracts";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { buildMessageContext } from "../lib/composerContextRecords";
import {
  attachReaderCodeRefToComposer,
  mergeReaderRecords,
  buildReaderCodeRefContextRecord,
  parseReaderCodeRefPayload,
  MAX_READER_CODE_REF_CODE_CHARS,
} from "./readerCodeRefContext";

import { askAboutProjection } from "./projection/projectionContext";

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

it("sends the selected PR diff with both pinned commits only while its draft chip remains", () => {
  const target = DraftId.make("projection-draft");
  const selection = {
    base: "a".repeat(40),
    head: "b".repeat(40),
    path: "src/lib.ts",
    range: "L1",
    diff: "-old\n+new",
  };
  try {
    askAboutProjection(target, selection.path, selection);
    const draft = useComposerDraftStore.getState().getComposerDraft(target)!;
    const snapshot = snapshotComposerSend({ ...draft, sendableTerminalContexts: [] });
    const context = buildMessageContext({ ...snapshot, attachments: [] });
    expect(
      projectComposerContextForProvider({ text: draft.prompt, records: context!.records }),
    ).toContain(JSON.stringify(selection));
    expect(
      snapshotComposerSend({ ...draft, prompt: "deleted", sendableTerminalContexts: [] })
        .readerRecords,
    ).toEqual([]);
  } finally {
    useComposerDraftStore.getState().clearComposerContent(target);
  }
});

it("sends selected note text with the original diff, excludes adjacent prose and drops removed chips", () => {
  const [file] = parsePatchFiles(
    [
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,3 +1,3 @@",
      " one",
      "-before",
      "+after",
      " three",
    ].join("\n"),
  )[0]!.files;
  const selection = diffSelection(file!, {
    start: 2,
    end: 2,
    side: "deletions",
    endSide: "additions",
  })!;
  expect(selection).toMatchObject({
    kind: "code",
    path: "src/app.ts",
    range: [2, 2],
    snippet: "after",
    diff: "@@ -2,1 +2,1 @@\n-before\n+after",
  });
  const anchor = {
    kind: "page",
    nodeId: "flow",
    quote: "the quote",
    prefix: "private prefix",
    suffix: "private suffix",
    blockHint: 3,
    quoteHash: "hash",
  } as const;
  const record = noteRecord(anchor, {
    anchor,
    id: "page",
    schemaVersion: 1,
    body: "Review this",
    status: "exact",
    editable: true,
    visibility: "personal",
    sharedWithAI: false,
    author: "A",
    createdAt: "now",
    updatedAt: "now",
  });
  const target = DraftId.make("reader-notes");
  try {
    mergeReaderRecords(target, [record, noteRecord(selection)], true);
    const draft = useComposerDraftStore.getState().getComposerDraft(target)!;
    const snapshot = snapshotComposerSend({ ...draft, sendableTerminalContexts: [] });
    const context = buildMessageContext({ ...snapshot, attachments: [] });
    const prompt = projectComposerContextForProvider({
      text: draft.prompt,
      records: context!.records,
    });
    expect(prompt).toContain("reader-note");
    expect(prompt).toContain("Review this");
    expect(prompt).toContain("the quote");
    expect(prompt).toContain("src/app.ts:L2");
    expect(prompt).toContain("-before");
    expect(prompt).not.toContain("private");
    expect(
      snapshotComposerSend({ ...draft, prompt: "", sendableTerminalContexts: [] }).readerRecords,
    ).toEqual([]);
  } finally {
    useComposerDraftStore.getState().clearComposerContent(target);
  }
});
