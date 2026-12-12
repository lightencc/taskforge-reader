import type { UnknownContextRecord } from "@t3tools/contracts";
import type { ComposerThreadTarget } from "../composerDraftStore";

export type CodeRefAskHandler = (
  record: UnknownContextRecord,
  target: ComposerThreadTarget,
) => void;

let handler: CodeRefAskHandler | undefined;

export function registerCodeRefAskHandler(next: CodeRefAskHandler) {
  handler = next;
  return () => {
    if (handler === next) handler = undefined;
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
