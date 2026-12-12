import { Dialog } from "@base-ui/react/dialog";
import type { ReaderContentRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BookOpenIcon, ChevronDownIcon, GitBranchIcon, HistoryIcon } from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";
import { RightPanelMaximizeControl } from "../components/chat/PanelLayoutControls";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { usePortalContainer } from "../components/ui/portal-container";
import type { ReaderNavigationProps, ReaderWorkspace } from "./readerContent";

export function ReaderSidebarTabs({
  workspace,
  repositoryName,
  open,
  read: Read,
  git: Git,
  children,
}: {
  workspace: ReaderWorkspace;
  repositoryName: string;
  open: (content: ReaderContentRef) => void;
  read: ComponentType<ReaderNavigationProps>;
  git: ComponentType<ReaderNavigationProps>;
  children: ReactNode;
}) {
  const gt = useGT();
  const container = usePortalContainer();
  const [tab, setTab] = useState<"read" | "git">("read");
  const [maximized, setMaximized] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const Pane = tab === "read" ? Read : Git;
  const label = gt`Repository reading`;
  const header = (
    <div className="@container flex shrink-0 items-center justify-between gap-1 px-2 py-2">
      <ToggleGroup
        size="compact"
        aria-label={gt`Repository navigation`}
        value={[tab]}
        onValueChange={([value]) => {
          if (value === "read" || value === "git") setTab(value);
        }}
      >
        <Toggle value="read">
          <BookOpenIcon className="hidden @[15rem]:block" />
          {label}
        </Toggle>
        <Toggle value="git">
          <GitBranchIcon className="hidden @[15rem]:block" />
          {gt`Git`}
        </Toggle>
      </ToggleGroup>
      <RightPanelMaximizeControl
        maximized={maximized}
        onToggle={() => setMaximized(!maximized)}
        shortcutLabel={null}
      />
    </div>
  );
  const pane = (
    <Pane
      workspace={workspace}
      maximized={maximized}
      open={(ref) => {
        setMaximized(false);
        open(ref);
      }}
    />
  );
  return (
    <>
      {maximized ? null : header}
      {maximized ? null : pane}
      <div
        className={
          tab === "read" ? "flex min-h-0 shrink-0 flex-col border-t border-border" : "hidden"
        }
      >
        <button
          type="button"
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen(!historyOpen)}
          className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium hover:bg-accent"
        >
          <HistoryIcon className="size-3.5 text-muted-foreground" />
          {gt`Conversation history`}
          <ChevronDownIcon
            className={historyOpen ? "ml-auto size-3.5" : "ml-auto size-3.5 -rotate-90"}
          />
        </button>
        <div className={historyOpen ? "flex h-[clamp(8rem,28dvh,20rem)] flex-col" : "hidden"}>
          {children}
        </div>
      </div>
      <Dialog.Root open={maximized} onOpenChange={setMaximized}>
        <Dialog.Portal container={container}>
          <Dialog.Popup
            data-slot="dialog-popup"
            aria-label={tab === "read" ? label : gt`Git`}
            className="fixed inset-0 z-[55] flex flex-col overflow-hidden bg-background px-2 py-3 text-foreground sm:p-6 outline-none [-webkit-app-region:no-drag]"
          >
            <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 border-b border-border pb-2">
                <div className="min-w-0 flex-1 basis-56 px-2">
                  <Dialog.Title className="truncate text-lg font-semibold">
                    {repositoryName}
                  </Dialog.Title>
                  <p className="truncate text-xs text-muted-foreground">
                    {workspace.workspaceRoot}
                  </p>
                </div>
                <div className="w-full sm:w-72">{header}</div>
              </div>
              {pane}
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
