import { ComposerContextId, UnknownContextRecord } from "@t3tools/contracts";
import { sanitizeComposerContextLabel } from "@t3tools/shared/composerContextReferences";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";
import { invokeCodeRefAsk } from "../codeRefAskHandler";
import { READER_PROJECTION_KIND } from "../readerDraftRecords";

export function askAboutProjection(
  target: ComposerThreadTarget,
  label: string,
  payload: UnknownContextRecord["payload"],
) {
  invokeCodeRefAsk(
    UnknownContextRecord.make({
      version: 1,
      kind: READER_PROJECTION_KIND,
      contextId: ComposerContextId.make(randomUUID()),
      label: sanitizeComposerContextLabel(label, READER_PROJECTION_KIND),
      payload,
    }),
    target,
  );
}
