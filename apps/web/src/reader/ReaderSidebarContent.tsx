import type { ComponentProps } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { DraftId } from "../composerDraftStore";
import { SidebarContent } from "../components/ui/sidebar";
import { ReaderSidebarTabs } from "./ReaderSidebarTabs";
import { ReaderGitNav } from "./git/ReaderGitNav";
import { openReaderContent } from "./cards";
import { ReaderNav } from "./model";
import { JobProgressBadge } from "./jobs";
import { Button } from "../components/ui/button";
import { useGT } from "gt-react";
import { useReaderWorkspace } from "./useReaderWorkspace";

import type { ReaderNavigationProps } from "./readerContent";

function ReadingPane(props: ReaderNavigationProps) {
  const gt = useGT();
  const { workspace, open, maximized } = props;
  return (
    <div
      className={
        maximized
          ? "flex min-h-0 flex-1 flex-col"
          : "flex min-h-0 h-[52%] flex-col border-b border-border"
      }
    >
      <div className="mx-2 flex flex-col">
        <JobProgressBadge workspace={workspace} open={open} />
      </div>
      <div className="min-h-0 flex-1">
        <ReaderNav {...props} />
      </div>
      <div className="flex shrink-0 gap-1 p-1">
        <Button
          size="compact"
          variant="ghost"
          onClick={() => open({ kind: "notes" })}
        >{gt`Notes`}</Button>
        {typeof workspace.draftTarget !== "string" && (
          <Button
            size="compact"
            variant="ghost"
            onClick={() => open({ kind: "path" })}
          >{gt`Reading path`}</Button>
        )}
      </div>
    </div>
  );
}

export function ReaderSidebarContent({
  threadRef,
  draftId,
  ...props
}: ComponentProps<typeof SidebarContent> & {
  threadRef: ScopedThreadRef | null;
  draftId: DraftId | null;
}) {
  const workspace = useReaderWorkspace(threadRef, draftId ?? threadRef);
  const history = <SidebarContent {...props} />;
  if (!workspace) return history;
  return (
    <ReaderSidebarTabs
      workspace={workspace}
      read={ReadingPane}
      git={ReaderGitNav}
      open={(content) => openReaderContent(workspace, content)}
    >
      {history}
    </ReaderSidebarTabs>
  );
}
