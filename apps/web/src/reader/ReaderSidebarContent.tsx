import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  ArrowLeftRightIcon,
  ChevronsUpDownIcon,
  FolderGit2Icon,
  FolderPlusIcon,
  MapIcon,
  NotebookPenIcon,
  RouteIcon,
  WaypointsIcon,
} from "lucide-react";
import { useEffect, useRef, type ComponentProps } from "react";
import { openCommandPalette } from "../commandPaletteBus";
import type { DraftId } from "../composerDraftStore";
import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarContent, useSidebar } from "../components/ui/sidebar";
import { useProject } from "../state/entities";
import { ReaderSidebarTabs } from "./ReaderSidebarTabs";
import { SymbolWikiSidebarPanel } from "./SymbolWikiSidebarPanel";
import { openReaderContent } from "./cards";
import { ReaderGitNav } from "./git/ReaderGitNav";
import { JobProgressBadge } from "./jobs";
import { ReaderNav } from "./model";
import { CodemapSidebarPanel } from "./paths/CodemapSidebarPanel";
import type { ReaderNavigationProps } from "./readerContent";
import { useReaderSidebarStore } from "./readerSidebarStore";
import { useReaderWorkspace } from "./useReaderWorkspace";

function ReadingPane(props: ReaderNavigationProps) {
  const gt = useGT();
  const { workspace, open } = props;
  return (
    <>
      <div className="shrink-0 border-b border-sidebar-border p-2">
        <div className="@container flex max-w-md flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs"
              variant="secondary"
              className="grow"
              onClick={() => open({ kind: "atlas", view: "map" })}
            >
              <MapIcon className="hidden @[14rem]:block" />
              {gt`System map`}
            </Button>
            <Button
              size="xs"
              variant="secondary"
              className="grow"
              onClick={() => open({ kind: "codemaps" })}
            >
              <WaypointsIcon className="hidden @[14rem]:block" />
              {gt`Code maps`}
            </Button>
          </div>
          <JobProgressBadge workspace={workspace} open={open} />
        </div>
      </div>
      <ReaderNav {...props} />
    </>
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
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const activeTab = useReaderSidebarStore((state) => state.activeTab);
  const setActiveTab = useReaderSidebarStore((state) => state.setActiveTab);
  const revealCount = useReaderSidebarStore((state) => state.revealCount);
  const lastReveal = useRef(revealCount);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expand the sidebar container when a symbol Wiki or tab reveal is explicitly requested from code views.
  useEffect(() => {
    if (revealCount === lastReveal.current) return;
    lastReveal.current = revealCount;
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
  }, [revealCount, isMobile, setOpen, setOpenMobile]);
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
  if (!workspace) {
    return (
      <>
        <section className="space-y-2 border-b border-border px-3 py-4">
          <h2 className="text-sm font-semibold">{gt`Choose a repository`}</h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {gt`Open a Git repository to explore its system map. No Wiki required.`}
          </p>
          <div className="@container flex flex-wrap items-center gap-1">
            <Button size="compact" variant="default" onClick={() => choose("add-project")}>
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
        </section>
        {history}
      </>
    );
  }
  const openContent = (content: Parameters<typeof openReaderContent>[1]) => {
    if (isMobile) setOpenMobile(false);
    openReaderContent(workspace, content);
  };
  const footerNav = (
    <>
      <Button size="xs" variant="ghost-muted" onClick={() => openContent({ kind: "notes" })}>
        <NotebookPenIcon />
        {gt`Notes`}
      </Button>
      {typeof workspace.draftTarget !== "string" && (
        <Button size="xs" variant="ghost-muted" onClick={() => openContent({ kind: "path" })}>
          <RouteIcon />
          {gt`Reading path`}
        </Button>
      )}
    </>
  );
  return (
    <>
      <header className="shrink-0 border-b border-border/60 px-2 py-1.5">
        <Menu>
          <SharedTooltipTrigger
            label={workspace.workspaceRoot}
            side="right"
            render={
              <MenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Repository options for ${{ name }}`}
                    className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
              />
            }
          >
            <FolderGit2Icon className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm leading-tight font-semibold text-foreground">
                {name}
              </span>
              <span dir="rtl" className="block truncate text-left text-2xs text-muted-foreground">
                <bdi>{workspace.workspaceRoot}</bdi>
              </span>
            </span>
            <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </SharedTooltipTrigger>
          <MenuPopup align="start">
            <MenuItem onClick={() => choose("new-thread-in")}>
              <ArrowLeftRightIcon />
              {gt`Switch repository`}
            </MenuItem>
            <MenuItem onClick={() => choose("add-project")}>
              <FolderPlusIcon />
              {gt`Add repository`}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </header>
      <ReaderSidebarTabs
        workspace={workspace}
        repositoryName={name}
        read={ReadingPane}
        codemap={CodemapSidebarPanel}
        symbolWiki={SymbolWikiSidebarPanel}
        git={ReaderGitNav}
        tab={activeTab}
        onTabChange={(next) => setActiveTab(next)}
        footerNav={footerNav}
        open={openContent}
      >
        {history}
      </ReaderSidebarTabs>
    </>
  );
}
