import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { MessagesTimelineRow } from "~/components/chat/MessagesTimeline.logic";
import type { ChatMessage } from "~/types";
import type { ReaderWorkspace } from "../readerContent";
import type { ReaderCard, ReaderChat } from "./readerCards";

export interface ReaderCardRow {
  kind: "reader-card";
  id: string;
  createdAt: string;
  workspace: ReaderWorkspace;
  card: ReaderCard;
}

export function readerRowId(threadKey: string, cardId: string) {
  return `reader-card:${threadKey}:${cardId}`;
}

const references = new WeakMap<ChatMessage, ReaderCard[]>();

function assistantCards(message: ChatMessage) {
  const cached = references.get(message);
  if (cached) return cached;
  const cards: ReaderCard[] = [];
  const seen = new Set<string>();
  for (const match of message.text.matchAll(/\[\[([\p{L}\p{N}_][\p{L}\p{N}_.:/-]*)\]\]/gu)) {
    const nodeId = match[1]!;
    if (seen.has(nodeId)) continue;
    seen.add(nodeId);
    cards.push({
      cardId: `wiki:${JSON.stringify([message.id, nodeId])}`,
      content: { kind: "wiki-page", nodeId },
      afterMessageId: message.id,
      createdAt: message.createdAt,
    });
  }
  references.set(message, cards);
  return cards;
}

export function mergeReaderRows(
  rows: MessagesTimelineRow[],
  reader: ReaderChat | null | undefined,
  threadKey: string,
): MessagesTimelineRow[] {
  if (!reader || scopedThreadKey(reader.workspace.threadRef) !== threadKey) return rows;
  const { cards, workspace } = reader;
  const after = new Map<string, ReaderCard[]>();
  const timed: ReaderCard[] = [];
  for (const card of cards) {
    if (card.afterMessageId) {
      const group = after.get(card.afterMessageId) ?? [];
      group.push(card);
      after.set(card.afterMessageId, group);
    } else timed.push(card);
  }

  const slots = new Map<number, ReaderCard[]>();
  for (const [index, row] of rows.entries()) {
    if (row.kind !== "message") continue;
    const { message } = row;
    const group = after.get(message.id) ?? [];
    after.delete(message.id);
    if (message.role === "assistant" && !message.streaming && message.text.includes("[[")) {
      for (const card of assistantCards(message)) {
        const nodeId = card.content.kind === "wiki-page" && card.content.nodeId;
        if (
          !group.some(({ content }) => content.kind === "wiki-page" && content.nodeId === nodeId)
        ) {
          group.push(card);
        }
      }
    }
    if (group.length) slots.set(index + 1, group);
  }
  for (const group of after.values()) timed.push(...group);
  if (!timed.length && !slots.size) return rows;

  const byTime = (a: ReaderCard, b: ReaderCard) =>
    Date.parse(a.createdAt) - Date.parse(b.createdAt);
  let cursor = 0;
  for (const card of timed.sort(byTime)) {
    const time = Date.parse(card.createdAt);
    while (cursor < rows.length) {
      const date = rows[cursor]!.createdAt;
      if (date && Date.parse(date) > time) break;
      cursor++;
    }
    const slot = slots.get(cursor) ?? [];
    slot.push(card);
    slots.set(cursor, slot);
  }

  const result: MessagesTimelineRow[] = [];
  for (let index = 0; index <= rows.length; index++) {
    const slot = slots.get(index);
    if (slot) {
      for (const card of slot.sort(byTime)) {
        result.push({
          kind: "reader-card",
          id: readerRowId(threadKey, card.cardId),
          createdAt: card.createdAt,
          workspace,
          card,
        });
      }
    }
    const row = rows[index];
    if (row) result.push(row);
  }
  return result;
}
