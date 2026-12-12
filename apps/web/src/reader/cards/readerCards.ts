import { use } from "react";
import { BackgroundThreadContext } from "~/components/chat/backgroundThread";
import { useReaderCommands } from "../useReaderCommands";
import { saveReaderCard, useReaderCards } from "../cardEvents";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  ReaderContentRef,
  ReaderCard,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { randomUUID } from "~/lib/utils";
import type { ReaderWorkspace } from "../readerContent";

export type { ReaderCard } from "@t3tools/contracts";
const Cards = Schema.Array(ReaderCard);
const empty: readonly ReaderCard[] = [];

const Reading = Schema.NullOr(
  Schema.Struct({
    cardId: Schema.String,
    stack: Schema.NonEmptyArray(ReaderContentRef),
    index: Schema.Number,
    offsetWithinRow: Schema.optionalKey(Schema.Number),
  }),
);
export type Reading = NonNullable<typeof Reading.Type>;

function cardsKey(threadKey: string) {
  return `reader.cards.v1:${threadKey}`;
}

function readingKey(threadKey: string) {
  return `reader.reading.v1:${threadKey}`;
}

export function useReaderChat(
  threadRef: ScopedThreadRef | null,
  projectId: ProjectId | undefined,
  workspaceRoot: string | undefined,
  draftTarget: ComposerThreadTarget,
) {
  const background = use(BackgroundThreadContext);
  const live = background || typeof draftTarget === "string" ? null : threadRef;
  useReaderCommands(live);
  useReaderCards(live, restoreCards);
  const [cards] = useLocalStorage(
    cardsKey(threadRef ? scopedThreadKey(threadRef) : ""),
    empty,
    Cards,
  );
  if (!threadRef || !projectId || !workspaceRoot) return null;
  return { workspace: { threadRef, projectId, workspaceRoot, draftTarget }, cards };
}

export type ReaderChat = NonNullable<ReturnType<typeof useReaderChat>>;

export function useReading(threadKey: string) {
  return useLocalStorage(readingKey(threadKey), null, Reading);
}

export function expandReaderCard(
  threadRef: ScopedThreadRef,
  card: ReaderCard,
  offsetWithinRow?: number,
) {
  writeLocalStorageValue(
    readingKey(scopedThreadKey(threadRef)),
    {
      cardId: card.cardId,
      stack: [card.content],
      index: 0,
      ...(offsetWithinRow === undefined ? {} : { offsetWithinRow }),
    },
    null,
    Reading,
  );
}

function restoreCards(
  threadRef: ScopedThreadRef,
  incoming: readonly ReaderCard[],
  expand: boolean,
) {
  if (!incoming.length) return;
  writeLocalStorageValue(
    cardsKey(scopedThreadKey(threadRef)),
    (cards) => {
      const byId = new Map(cards.map((c) => [c.cardId, c]));
      for (const card of incoming) byId.set(card.cardId, card);
      return byId.size === cards.length ? cards : Array.from(byId.values());
    },
    empty,
    Cards,
  );
  const latest = incoming.at(-1);
  if (expand && latest) expandReaderCard(threadRef, latest);
}

export function insertReaderCard(threadRef: ScopedThreadRef, card: ReaderCard, expand: boolean) {
  restoreCards(threadRef, [card], expand);
}

export function openReaderContent(workspace: ReaderWorkspace, content: ReaderContentRef) {
  const card = { cardId: randomUUID(), content, createdAt: new Date().toISOString() };
  insertReaderCard(workspace.threadRef, card, true);
  if (typeof workspace.draftTarget !== "string") void saveReaderCard(workspace.threadRef, card);
}
