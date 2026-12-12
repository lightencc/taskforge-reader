import { lazy, Suspense } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import type { ReaderSurface } from "./readerSurface";

export const loadReaderPanel = () => import("./ReaderPanelRouter");
const ReaderPanelRouter = lazy(loadReaderPanel);

export function readerPanelContent(
  surface: ReaderSurface,
  host: {
    threadRef: ScopedThreadRef;
    composerDraftTarget: ComposerThreadTarget;
    files: { workspaceRoot: string | undefined };
  },
) {
  return (
    <Suspense fallback={null}>
      <ReaderPanelRouter
        key={surface.id}
        surface={surface}
        threadRef={host.threadRef}
        draftTarget={host.composerDraftTarget}
        workspaceRoot={host.files.workspaceRoot}
      />
    </Suspense>
  );
}
