import { Dialog } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import type { ReaderContentRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BookMarkedIcon, BookOpenIcon, GitBranchIcon, HistoryIcon, MapIcon } from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";
import { RightPanelMaximizeControl } from "../components/chat/PanelLayoutControls";
import { usePortalContainer } from "../components/ui/portal-container";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import type { ReaderNavigationProps, ReaderWorkspace } from "./readerContent";
import type { ReaderSidebarTab } from "./readerSidebarStore";

const panelClassName =
  "flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export function ReaderSidebarTabs({
  workspace,
  repositoryName,
  open,
  read: Read,
  codemap: Codemap,
  symbolWiki: SymbolWiki,
  git: Git,
  tab: controlledTab,
  onTabChange,
  footerNav,
  children,
}: {
  workspace: ReaderWorkspace;
  repositoryName: string;
  open: (content: ReaderContentRef) => void;
  read: ComponentType<ReaderNavigationProps>;
  codemap?: ComponentType<ReaderNavigationProps>;
  symbolWiki?: ComponentType<ReaderNavigationProps>;
  git: ComponentType<ReaderNavigationProps>;
  tab?: ReaderSidebarTab;
  onTabChange?: (tab: ReaderSidebarTab) => void;
  footerNav?: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const container = usePortalContainer();
  const [internalTab, setInternalTab] = useState<ReaderSidebarTab>("read");
  const tab = controlledTab ?? internalTab;
  const setTab = (next: ReaderSidebarTab) => {
    if (onTabChange) onTabChange(next);
    else setInternalTab(next);
  };
  const [maximized, setMaximized] = useState(false);
  const readingLabel = gt`Reading`;
  const tabs: readonly {
    value: ReaderSidebarTab;
    label: string;
    shortLabel: string;
    tooltip?: string;
    group: "explore" | "workspace";
    Icon: typeof BookOpenIcon;
  }[] = [
    {
      value: "read",
      label: readingLabel,
      shortLabel: readingLabel,
      group: "explore",
      Icon: BookOpenIcon,
    },
    ...(Codemap
      ? [
          {
            value: "codemap" as const,
            label: gt`Code maps`,
            shortLabel: gt`Maps`,
            group: "explore" as const,
            Icon: MapIcon,
          },
        ]
      : []),
    ...(SymbolWiki
      ? [
          {
            value: "symbol-wiki" as const,
            label: gt`Symbol Wiki`,
            shortLabel: gt`Wiki`,
            group: "explore" as const,
            Icon: BookMarkedIcon,
          },
        ]
      : []),
    {
      value: "git",
      label: gt`Git`,
      shortLabel: gt`Git`,
      group: "workspace",
      Icon: GitBranchIcon,
    },
    {
      value: "history",
      label: gt`Threads`,
      shortLabel: gt`Threads`,
      tooltip: gt`Conversation history`,
      group: "workspace",
      Icon: HistoryIcon,
    },
  ];
  const visibleTabs = tabs.filter((item) => !(maximized && item.value === "history"));
  const exploreTabs = visibleTabs.filter((item) => item.group === "explore");
  const workspaceTabs = visibleTabs.filter((item) => item.group === "workspace");
  const paneProps: ReaderNavigationProps = {
    workspace,
    maximized,
    open(ref) {
      setMaximized(false);
      open(ref);
    },
  };
  const maximize = (
    <RightPanelMaximizeControl
      maximized={maximized}
      onToggle={() => setMaximized(!maximized)}
      shortcutLabel={null}
    />
  );
  const renderTab = ({ value, label, shortLabel, tooltip, Icon }: (typeof tabs)[number]) => (
    <SharedTooltipTrigger
      key={value}
      label={tooltip ?? label}
      side="right"
      render={
        <Tabs.Tab
          value={value}
          aria-label={label}
          className="flex min-h-9 w-full flex-col items-center justify-center gap-1 rounded-lg px-0.5 py-1.5 text-3xs leading-tight font-medium text-sidebar-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-info/12 data-active:text-info-foreground data-active:ring-1 data-active:ring-inset data-active:ring-info/25 @[15rem]:min-h-11"
        />
      }
    >
      <Icon className="size-4 shrink-0" />
      <span className="hidden max-w-full truncate @[15rem]:block">{shortLabel}</span>
    </SharedTooltipTrigger>
  );
  const views = (
    <>
      <div className="flex w-11 shrink-0 flex-col items-center justify-between gap-2 overflow-y-auto border-r border-sidebar-border bg-sidebar-control-surface/60 px-1.5 py-2 [scrollbar-width:none] @[15rem]:w-15">
        <Tabs.List
          aria-label={gt`Repository navigation`}
          activateOnFocus
          className="flex w-full flex-col gap-1"
        >
          {exploreTabs.map(renderTab)}
          {exploreTabs.length > 0 && workspaceTabs.length > 0 && (
            <div aria-hidden="true" className="mx-auto my-1 h-px w-6 bg-sidebar-border/80" />
          )}
          {workspaceTabs.map(renderTab)}
        </Tabs.List>
        {!maximized && tab !== "history" && (
          <div className="flex w-full shrink-0 justify-center border-t border-sidebar-border/60 pt-2">
            {maximize}
          </div>
        )}
      </div>
      <Tabs.Panel value="read" keepMounted className={panelClassName}>
        <Read {...paneProps} />
        {!maximized && (
          <nav
            aria-label={gt`Reader views`}
            className="flex shrink-0 flex-wrap items-center gap-1 border-t border-sidebar-border p-1"
          >
            {footerNav}
          </nav>
        )}
      </Tabs.Panel>
      {Codemap && (
        <Tabs.Panel value="codemap" className={panelClassName}>
          <Codemap {...paneProps} />
        </Tabs.Panel>
      )}
      {SymbolWiki && (
        <Tabs.Panel value="symbol-wiki" className={panelClassName}>
          <SymbolWiki {...paneProps} />
        </Tabs.Panel>
      )}
      <Tabs.Panel value="git" className={panelClassName}>
        <Git {...paneProps} />
      </Tabs.Panel>
    </>
  );
  const dialogLabel =
    tab === "read"
      ? gt`Reading`
      : tab === "codemap"
        ? gt`Code maps`
        : tab === "symbol-wiki"
          ? gt`Symbol Wiki`
          : gt`Git`;
  return (
    <Tabs.Root
      orientation="vertical"
      value={tab}
      onValueChange={(value) => {
        if (
          value === "read" ||
          value === "codemap" ||
          value === "symbol-wiki" ||
          value === "git" ||
          value === "history"
        ) {
          setTab(value);
        }
      }}
      className="@container flex min-h-0 flex-1"
    >
      {!maximized && views}
      <Tabs.Panel value="history" keepMounted className={panelClassName}>
        {children}
      </Tabs.Panel>
      <Dialog.Root open={maximized} onOpenChange={setMaximized}>
        <Dialog.Portal container={container}>
          <Dialog.Popup
            data-slot="dialog-popup"
            aria-label={dialogLabel}
            className="fixed inset-0 z-[55] flex flex-col overflow-hidden bg-background px-2 py-3 text-foreground sm:p-6 outline-none [-webkit-app-region:no-drag]"
          >
            <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col">
              <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
                <div className="min-w-0 flex-1 px-2">
                  <Dialog.Title className="truncate text-lg font-semibold">
                    {repositoryName}
                  </Dialog.Title>
                  <p className="truncate text-xs text-muted-foreground">
                    {workspace.workspaceRoot}
                  </p>
                </div>
                {maximize}
              </div>
              <div className="@container flex min-h-0 flex-1">{maximized && views}</div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </Tabs.Root>
  );
}
