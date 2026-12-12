import type { UnknownContextRecord } from "@t3tools/contracts";
import type { ComposerThreadTarget } from "../composerDraftStore";
import { requestWorkspaceFocus } from "../lib/workspaceFocus";
import {
  attachReaderCodeRefToComposer,
  mergeReaderRecords,
  parseReaderCodeRefPayload,
} from "./readerCodeRefContext";

export type CodeRefAskHandler = (
  record: UnknownContextRecord,
  target: ComposerThreadTarget,
) => void;

export function defaultCodeRefAskHandler(
  record: UnknownContextRecord,
  target: ComposerThreadTarget,
) {
  const payload = parseReaderCodeRefPayload(record.payload);
  if (payload) {
    attachReaderCodeRefToComposer(target, payload);
  } else {
    mergeReaderRecords(target, [record], true);
  }
  requestWorkspaceFocus({ area: "composer", selector: '[contenteditable="true"]' });
  if (typeof document !== "undefined") {
    const editor =
      document.querySelector<HTMLElement>(
        '[data-workspace-area="composer"] [contenteditable="true"]',
      ) ?? document.querySelector<HTMLElement>('[contenteditable="true"]');
    editor?.focus({ preventScroll: true });
  }
}

let handler: CodeRefAskHandler | undefined = defaultCodeRefAskHandler;

export function registerCodeRefAskHandler(next: CodeRefAskHandler) {
  const previous = handler;
  handler = next;
  return () => {
    if (handler === next) handler = previous;
  };
}

export function invokeCodeRefAsk(
  record: UnknownContextRecord,
  target: ComposerThreadTarget,
  onAskSelection = handler,
) {
  if (!onAskSelection) return false;
  onAskSelection(record, target);
  return true;
}
