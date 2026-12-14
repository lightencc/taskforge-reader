import type { SettingsPath } from "~/components/settings/settingsSearch";

const hiddenSections = new Set<SettingsPath>([
  "/settings/browser",
  "/settings/devices",
  "/settings/labs",
  "/settings/scheduled-tasks",
  "/settings/snap-shot",
]);

const hiddenRows = new Set([
  "cli-command",
  "mobile-app",
  "update-track",
  "linked-environments",
  "navigation-entries",
  "keybinding-usage.open",
]);

export function readerSectionVisible(path: SettingsPath) {
  return !hiddenSections.has(path);
}

export function readerSettingVisible(item: { to: SettingsPath; id: string; cloudOnly?: boolean }) {
  return readerSectionVisible(item.to) && !item.cloudOnly && !hiddenRows.has(item.id);
}

export function readerPanelAction({ label }: { label: string }) {
  return label !== "Browser" && label !== "Device";
}

const hiddenActions = new Set([
  "action:pull-requests",
  "action:issues",
  "action:usage",
  "action:workflows",
  "action:triage",
  "action:use-in-another-app",
  "action:custom-frontend",
  "thread-action:continue-elsewhere",
]);

export function removeHiddenCommands(items: { value: string }[]) {
  for (let i = items.length - 1; i >= 0; i--) {
    if (hiddenActions.has(items[i]!.value)) items.splice(i, 1);
  }
}

// Keep direct connections and existing grants usable without advertising upstream services.
export const showUpstreamOffers = false;
