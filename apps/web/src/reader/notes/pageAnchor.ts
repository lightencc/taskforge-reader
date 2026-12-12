import type { ReaderAnchorStatus, ReaderNoteSelection, ScopedThreadRef } from "@t3tools/contracts";
import {
  createAssistantTextSelector,
  findAssistantCitationText,
  readAssistantText,
  resolveAssistantCitationRange,
} from "~/lib/assistantTextSelection";

type Page = Extract<ReaderNoteSelection, { kind: "page" }>;
export const sourceSelector = "[data-reader-node-id], [data-assistant-citation-source]";

export function pageIdentity(root: HTMLElement, thread: ScopedThreadRef) {
  const data = root.dataset;
  if (data.readerNodeId) return { nodeId: data.readerNodeId };
  if (
    data.assistantCitationEnvironment !== thread.environmentId ||
    data.assistantCitationThread !== thread.threadId ||
    !data.assistantCitationSource
  )
    return null;
  return { nodeId: data.assistantCitationSource, messageThread: thread.threadId };
}

export function capturePage(range: Range, thread: ScopedThreadRef): Page | null {
  const root = range.startContainer.parentElement?.closest<HTMLElement>(sourceSelector);
  if (!root || !root.contains(range.endContainer) || range.collapsed) return null;
  const identity = pageIdentity(root, thread);
  if (!identity) return null;
  const { text, chunks } = readAssistantText(root);
  let first: number | undefined;
  let last = 0;
  for (const part of chunks) {
    if (!range.intersectsNode(part.node)) continue;
    const start = part.node === range.startContainer ? part.start + range.startOffset : part.start;
    const end = part.node === range.endContainer ? part.start + range.endOffset : part.end;
    if (start >= end) continue;
    first ??= start;
    last = end;
  }
  if (first === undefined) return null;
  const selector = createAssistantTextSelector(text, first, last);
  if (!selector) return null;
  return {
    kind: "page",
    ...identity,
    quote: selector.text,
    blockHint: selector.start,
    prefix: selector.prefix,
    suffix: selector.suffix,
  };
}

export function pageSelector(anchor: Page) {
  return {
    start: anchor.blockHint,
    end: anchor.blockHint + anchor.quote.replace(/\s+/g, " ").length,
    text: anchor.quote,
    prefix: anchor.prefix,
    suffix: anchor.suffix,
  };
}

export function locatePage(
  root: HTMLElement,
  anchor: Page,
): { status: ReaderAnchorStatus; range: Range | null } {
  const selector = pageSelector(anchor);
  const text = readAssistantText(root).text.replace(/\s+/g, " ");
  const match = findAssistantCitationText(text, selector);
  if (match) {
    const range = resolveAssistantCitationRange(root, selector);
    if (range) return { status: match.start === selector.start ? "exact" : "moved", range };
  }
  const { prefix, suffix } = anchor;
  if (!text.includes(anchor.quote.replace(/\s+/g, " ")) && prefix && suffix) {
    const from = text.indexOf(prefix);
    const to = text.indexOf(suffix, from + prefix.length);
    if (
      from >= 0 &&
      from === text.lastIndexOf(prefix) &&
      to > from + prefix.length &&
      to === text.lastIndexOf(suffix)
    ) {
      return { status: "changed", range: null };
    }
  }
  return { status: "lost", range: null };
}
