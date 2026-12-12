import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ReaderContentRef, type ProjectId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { randomUUID } from "~/lib/utils";
import type { ReaderWorkspace } from "../readerContent";

const Card = Schema.Struct({
  cardId: Schema.String,
  content: ReaderContentRef,
  createdAt: Schema.String,
  afterMessageId: Schema.optionalKey(Schema.String),
});
export type ReaderCard = typeof Card.Type;
const Cards = Schema.Array(Card);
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

export function insertReaderCard(threadRef: ScopedThreadRef, card: ReaderCard, expand: boolean) {
  writeLocalStorageValue(
    cardsKey(scopedThreadKey(threadRef)),
    (cards) => {
      const index = cards.findIndex((item) => item.cardId === card.cardId);
      return index < 0 ? [...cards, card] : cards.with(index, card);
    },
    empty,
    Cards,
  );
  if (expand) expandReaderCard(threadRef, card);
}

export function openReaderContent(workspace: ReaderWorkspace, content: ReaderContentRef) {
  insertReaderCard(
    workspace.threadRef,
    {
      cardId: randomUUID(),
      content,
      createdAt: new Date().toISOString(),
    },
    true,
  );
}
