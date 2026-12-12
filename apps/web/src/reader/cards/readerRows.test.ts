import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import type { MessagesTimelineRow } from "~/components/chat/MessagesTimeline.logic";
import { mergeReaderRows } from "./readerRows";

const threadRef = { environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("chat") };
const workspace = {
  threadRef,
  draftTarget: threadRef,
  projectId: ProjectId.make("project"),
  workspaceRoot: "/fixture",
};

function message(
  id: string,
  time: number,
  assistant = true,
  streaming = false,
): MessagesTimelineRow {
  const createdAt = new Date(time).toISOString();
  return {
    kind: "message",
    id,
    createdAt,
    showAssistantMeta: false,
    showAssistantCopyButton: false,
    assistantCopyStreaming: false,
    message: {
      id: MessageId.make(id),
      role: assistant ? "assistant" : "user",
      text: "[[flow.build]] [[flow.build]] [[INV-7]]",
      streaming,
      runId: null,
      createdAt,
      updatedAt: createdAt,
    },
  };
}

it("keeps message order and scopes synthetic references to the completed reply that cited them", () => {
  const rows = [
    message("question", 0, false),
    message("answer", 20),
    message("live", 40, true, true),
  ];
  const reader = {
    workspace,
    cards: [
      {
        cardId: "review",
        content: { kind: "review" },
        createdAt: new Date(60).toISOString(),
        afterMessageId: "answer",
      },
      {
        cardId: "history",
        content: { kind: "path" },
        createdAt: new Date(10).toISOString(),
        afterMessageId: "unloaded",
      },
      {
        cardId: "wiki",
        content: { kind: "wiki-page", nodeId: "flow.build" },
        createdAt: new Date(25).toISOString(),
        afterMessageId: "answer",
      },
    ],
  } as const;
  expect(mergeReaderRows(rows, reader, "other:chat")).toBe(rows);
  const merged = mergeReaderRows(rows, reader, "test:chat");
  expect(merged.map((row) => (row.kind === "reader-card" ? row.card.content : row.id))).toEqual([
    "question",
    { kind: "path" },
    "answer",
    { kind: "wiki-page", nodeId: "INV-7" },
    { kind: "wiki-page", nodeId: "flow.build" },
    { kind: "review" },
    "live",
  ]);
  expect(merged.filter((row) => row.kind === "message")).toEqual(rows);
});
