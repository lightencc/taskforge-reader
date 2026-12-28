import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowLeftRightIcon,
  FolderGit2Icon,
  FolderPlusIcon,
  MapIcon,
  NotebookPenIcon,
  RouteIcon,
} from "lucide-react";
import type { ComponentProps } from "react";
import { openCommandPalette } from "../commandPaletteBus";
import type { DraftId } from "../composerDraftStore";
import { Button } from "../components/ui/button";
import { SidebarContent, useSidebarMobile } from "../components/ui/sidebar";
import { useProject } from "../state/entities";
import { ReaderSidebarTabs } from "./ReaderSidebarTabs";
import { openReaderContent } from "./cards";
import { ReaderGitNav } from "./git/ReaderGitNav";
import { JobProgressBadge } from "./jobs";
import { ReaderNav } from "./model";
import type { ReaderNavigationProps } from "./readerContent";
import { useReaderWorkspace } from "./useReaderWorkspace";

function ReadingPane(props: ReaderNavigationProps) {
  const gt = useGT();
  const { workspace, open, maximized } = props;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
      <div className={maximized ? "mx-2 flex max-w-md flex-col" : "mx-2 flex flex-col"}>
        <Button variant="secondary" onClick={() => open({ kind: "atlas", view: "map" })}>
          <MapIcon />
          {gt`Explore system map`}
        </Button>
        <JobProgressBadge workspace={workspace} open={open} />
      </div>
      <ReaderNav {...props} />
      <div className="flex shrink-0 flex-wrap gap-1 px-1 py-1.5">
        <Button size="compact" variant="ghost" onClick={() => open({ kind: "notes" })}>
          <NotebookPenIcon />
          {gt`Notes`}
        </Button>
        {typeof workspace.draftTarget !== "string" && (
          <Button size="compact" variant="ghost" onClick={() => open({ kind: "path" })}>
            <RouteIcon />
            {gt`Reading path`}
          </Button>
        )}
      </div>
    </div>
  );
}

export { SidebarGroup, useSidebarMobile } from "../components/ui/sidebar";
export { ReaderSidebarContent as SidebarContent };

function ReaderSidebarContent({
  reader: { threadRef, draftId },
  ...props
}: ComponentProps<typeof SidebarContent> & {
  reader: { threadRef: ScopedThreadRef | null; draftId: DraftId | null };
}) {
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const workspace = useReaderWorkspace(threadRef, draftId ?? threadRef);
  const project = useProject(
    workspace ? scopeProjectRef(workspace.threadRef.environmentId, workspace.projectId) : null,
  );
  const choose = (open: "add-project" | "new-thread-in") => {
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open });
  };
  const history = <SidebarContent {...props} />;
  const name = project?.title || workspace?.workspaceRoot.split(/[\\/]/).at(-1) || gt`Repository`;
  const actions = (
    <div className="@container flex flex-wrap items-center gap-1">
      <Button
        size="compact"
        variant={workspace ? "outline" : "default"}
        onClick={() => choose("add-project")}
      >
        <FolderPlusIcon />
        {gt`Add repository`}
      </Button>
      <Button
        size="compact"
        variant="ghost"
        aria-label={gt`Switch repository`}
        title={gt`Start a new conversation in another repository`}
        onClick={() => choose("new-thread-in")}
      >
        <ArrowLeftRightIcon className="hidden @[13rem]:block" />
        {gt`Switch`}
      </Button>
    </div>
  );
  if (!workspace) {
    return (
      <>
        <section className="space-y-2 border-b border-border px-3 py-4">
          <h2 className="text-sm font-semibold">{gt`Choose a repository`}</h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {gt`Open a Git repository to explore its system map. No Wiki required.`}
          </p>
          {actions}
        </section>
        {history}
      </>
    );
  }
  return (
    <>
      <header className="shrink-0 space-y-1.5 px-2 py-2">
        <div className="flex items-center gap-2 px-1">
          <FolderGit2Icon className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">{name}</h2>
            <p dir="rtl" className="truncate text-left text-2xs text-muted-foreground">
              <bdi>{workspace.workspaceRoot}</bdi>
            </p>
          </div>
        </div>
        {actions}
      </header>
      <ReaderSidebarTabs
        workspace={workspace}
        repositoryName={name}
        read={ReadingPane}
        git={ReaderGitNav}
        open={(content) => {
          if (isMobile) setOpenMobile(false);
          openReaderContent(workspace, content);
        }}
      >
        {history}
      </ReaderSidebarTabs>
    </>
  );
}
