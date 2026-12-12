import { Dialog } from "@base-ui/react/dialog";
import type { ReaderContentRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BookOpenIcon, GitBranchIcon } from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";
import { RightPanelMaximizeControl } from "../components/chat/PanelLayoutControls";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { usePortalContainer } from "../components/ui/portal-container";
import type { ReaderNavigationProps, ReaderWorkspace } from "./readerContent";

export function ReaderSidebarTabs({
  workspace,
  open,
  read: Read,
  git: Git,
  children,
}: {
  workspace: ReaderWorkspace;
  open: (content: ReaderContentRef) => void;
  read: ComponentType<ReaderNavigationProps>;
  git: ComponentType<ReaderNavigationProps>;
  children: ReactNode;
}) {
  const gt = useGT();
  const container = usePortalContainer();
  const [tab, setTab] = useState<"read" | "git">("read");
  const [maximized, setMaximized] = useState(false);
  const Pane = tab === "read" ? Read : Git;
  const label = gt`Repository reading`;
  const header = (
    <div className="flex shrink-0 items-center justify-between gap-1 px-2 py-1">
      <ToggleGroup
        aria-label={gt`Repository navigation`}
        value={[tab]}
        onValueChange={([value]) => {
          if (value === "read" || value === "git") setTab(value);
        }}
      >
        <Toggle value="read">
          <BookOpenIcon />
          {label}
        </Toggle>
        <Toggle value="git">
          <GitBranchIcon />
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
      <div className={tab === "read" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>{children}</div>
      <Dialog.Root open={maximized} onOpenChange={setMaximized}>
        <Dialog.Portal container={container}>
          <Dialog.Popup
            data-slot="dialog-popup"
            aria-label={tab === "read" ? label : gt`Git`}
            className="fixed inset-0 z-[55] flex flex-col overflow-hidden bg-background p-4 text-foreground outline-none [-webkit-app-region:no-drag]"
          >
            {header}
            {pane}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
