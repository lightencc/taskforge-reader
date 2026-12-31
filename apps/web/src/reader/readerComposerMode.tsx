import { ComposerContextId, UnknownContextRecord } from "@t3tools/contracts";
import { sanitizeComposerContextLabel } from "@t3tools/shared/composerContextReferences";
import { useGT } from "gt-react";
import { ChevronDownIcon, HelpCircleIcon, MapIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import {
  resolveComposerDraftKey,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../composerDraftStore";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../components/ui/menu";
import { ensureInlineContextReferences } from "../lib/composerContextReferences";
import { cn, randomUUID } from "../lib/utils";
import { READER_CODEMAP_KIND } from "./readerDraftRecords";

export type ReaderChatMode = "ask" | "codemap";

const modesByKey = new Map<string, ReaderChatMode>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function keyForTarget(target: ComposerThreadTarget | null | undefined): string | null {
  if (!target) return null;
  return resolveComposerDraftKey(useComposerDraftStore.getState(), target) ?? null;
}

function getReaderChatMode(target: ComposerThreadTarget | null | undefined): ReaderChatMode {
  const key = keyForTarget(target);
  return (key ? modesByKey.get(key) : undefined) ?? "ask";
}

export function setReaderChatMode(
  target: ComposerThreadTarget | null | undefined,
  mode: ReaderChatMode,
) {
  const key = keyForTarget(target);
  if (!key) return;
  if (mode === "ask") modesByKey.delete(key);
  else modesByKey.set(key, mode);
  emit();
}

export function useReaderChatMode(
  target: ComposerThreadTarget | null | undefined,
): [ReaderChatMode, (mode: ReaderChatMode) => void] {
  const key = useComposerDraftStore((state) =>
    target ? (resolveComposerDraftKey(state, target) ?? null) : null,
  );
  const mode = useSyncExternalStore<ReaderChatMode>(
    subscribe,
    () => (key ? modesByKey.get(key) : undefined) ?? "ask",
    () => "ask",
  );
  const setMode = (next: ReaderChatMode) => {
    if (!key) return;
    if (next === "ask") modesByKey.delete(key);
    else modesByKey.set(key, next);
    emit();
  };
  return [mode, setMode];
}

export function createCodemapContextRecord(label: string, location?: string) {
  return UnknownContextRecord.make({
    kind: READER_CODEMAP_KIND,
    version: 1,
    contextId: ComposerContextId.make(randomUUID()),
    label: sanitizeComposerContextLabel(label, READER_CODEMAP_KIND),
    payload: location?.trim() ? { location: location.trim() } : {},
  });
}

export function applyReaderCodemapModeToSend(
  target: ComposerThreadTarget,
  prompt: string,
  records: UnknownContextRecord[] | undefined,
  label: string,
): {
  prompt: string;
  records: UnknownContextRecord[] | undefined;
  consumed: boolean;
} {
  if (getReaderChatMode(target) !== "codemap") {
    return { prompt, records, consumed: false };
  }
  setReaderChatMode(target, "ask");
  if (records?.some((record) => record.kind === READER_CODEMAP_KIND)) {
    return { prompt, records, consumed: true };
  }
  const request = createCodemapContextRecord(label);
  return {
    prompt: ensureInlineContextReferences(prompt, [request]),
    records: [...(records ?? []), request],
    consumed: true,
  };
}

export function ReaderModeSelector({
  mode,
  onChange,
  size = "sm",
  disabled = false,
}: {
  mode: ReaderChatMode;
  onChange: (mode: ReaderChatMode) => void;
  size?: "xs" | "sm";
  disabled?: boolean;
}) {
  const gt = useGT();
  const isCodemap = mode === "codemap";
  return (
    <Menu>
      <MenuTrigger
        disabled={disabled}
        render={
          <button
            type="button"
            aria-label={isCodemap ? gt`Chat mode: Codemap` : gt`Chat mode: Ask`}
            className={cn(
              "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border font-medium transition-colors select-none disabled:pointer-events-none disabled:opacity-50",
              size === "xs" ? "h-6 px-2 text-xs" : "h-7 px-2.5 text-xs",
              isCodemap
                ? "border-codemap/30 bg-codemap-surface text-codemap-foreground hover:bg-codemap/18"
                : "border-border/70 bg-muted/50 text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          />
        }
      >
        {isCodemap ? (
          <MapIcon className="size-3.5 shrink-0" />
        ) : (
          <HelpCircleIcon className="size-3.5 shrink-0" />
        )}
        <span>{isCodemap ? gt`Codemap` : gt`Ask`}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
      </MenuTrigger>
      <MenuPopup align="start" side="top" className="w-64">
        <MenuItem onClick={() => onChange("ask")}>
          <HelpCircleIcon className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{gt`Ask`}</div>
            <div className="text-xs text-muted-foreground">
              {gt`Open-ended questions about this codebase`}
            </div>
          </div>
        </MenuItem>
        <MenuItem onClick={() => onChange("codemap")}>
          <MapIcon className="size-4 shrink-0 text-codemap-foreground" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{gt`Codemap`}</div>
            <div className="text-xs text-muted-foreground">
              {gt`Trace your question as an interactive code map`}
            </div>
          </div>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

export function ReaderComposerModeControl({
  target,
  disabled = false,
}: {
  target: ComposerThreadTarget;
  disabled?: boolean;
}) {
  const [mode, setMode] = useReaderChatMode(target);
  return <ReaderModeSelector mode={mode} onChange={setMode} size="xs" disabled={disabled} />;
}
