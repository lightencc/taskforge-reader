import type { EnvironmentId } from "@t3tools/contracts";

const entries = new Map<unknown, { environmentId: EnvironmentId; cwd: string }>();
const changes = new EventTarget();

export function trackUnsavedFile(key: unknown, environmentId: EnvironmentId, cwd: string) {
  entries.set(key, { environmentId, cwd });
  changes.dispatchEvent(new Event("change"));
}

export function untrackUnsavedFile(key: unknown) {
  if (!entries.delete(key)) return;
  changes.dispatchEvent(new Event("change"));
}

export function subscribeUnsavedFiles(listener: () => void) {
  changes.addEventListener("change", listener);
  return () => changes.removeEventListener("change", listener);
}

export function hasUnsavedFiles(environmentId: EnvironmentId, cwd: string) {
  for (const entry of entries.values()) {
    if (entry.environmentId === environmentId && entry.cwd === cwd) return true;
  }
  return false;
}
