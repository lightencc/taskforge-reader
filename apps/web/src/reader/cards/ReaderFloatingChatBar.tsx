import { useGT } from "gt-react";
import { ArrowUpIcon, MessageSquareTextIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { ReaderModeSelector, useReaderChatMode, type ReaderChatMode } from "../readerComposerMode";
import { ReaderModelPicker, type ReaderModelPickerConfig } from "../readerModelPicker";
import { ReaderWorkProgressStrip, type ReaderWorkProgress } from "../readerWorkProgress";
import type { ComposerThreadTarget } from "~/composerDraftStore";

export interface ReaderFloatingChatBarProps {
  draftTarget: ComposerThreadTarget;
  repoName: string;
  isCodemapView: boolean;
  isWorking?: boolean | undefined;
  workProgress?: ReaderWorkProgress | undefined;
  modelPicker?: ReaderModelPickerConfig | undefined;
  canSend: boolean;
  onSubmit: (prompt: string, mode: ReaderChatMode) => Promise<void> | void;
  onOpenConversation: () => void;
}

export function ReaderFloatingChatBar({
  draftTarget,
  repoName,
  isCodemapView,
  isWorking = false,
  workProgress,
  modelPicker,
  canSend,
  onSubmit,
  onOpenConversation,
}: ReaderFloatingChatBarProps) {
  const gt = useGT();
  const [mode, setMode] = useReaderChatMode(draftTarget);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const isCodemap = mode === "codemap";
  const placeholder = isCodemap
    ? gt`Ask a question to trace as a code map…`
    : isCodemapView
      ? gt`Ask a follow-up question`
      : gt`Ask about ${{ name: repoName }}…`;

  const resizeTextarea = (node: HTMLTextAreaElement) => {
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 112)}px`;
  };

  async function submit() {
    const trimmed = text.trim();
    if (!trimmed || pending || !canSend) return;
    setPending(true);
    setError("");
    const activeMode = mode;
    try {
      await onSubmit(trimmed, activeMode);
      setText("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";
      if (activeMode === "codemap") setMode("ask");
    } catch {
      setError(gt`Could not send your question. Check your connection and try again.`);
    }
    setPending(false);
  }

  return (
    <div
      data-reader-floating-chat=""
      className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-4"
    >
      <div className="pointer-events-auto flex w-full max-w-xl flex-col gap-2">
        {workProgress?.working && (
          <ReaderWorkProgressStrip
            progress={workProgress}
            onExpand={onOpenConversation}
            className="shadow-lg backdrop-blur-md"
          />
        )}
        <div
          className={cn(
            "w-full rounded-2xl border bg-popover/92 px-3.5 pt-2.5 pb-2 shadow-xl backdrop-blur-md transition-all",
            isCodemap
              ? "border-codemap/35 ring-1 ring-codemap/15 focus-within:border-codemap/55 focus-within:ring-codemap/25"
              : "border-border/80 ring-1 ring-foreground/5 focus-within:border-border focus-within:ring-ring/25",
          )}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            disabled={pending}
            aria-label={placeholder}
            placeholder={placeholder}
            onChange={(event) => {
              setText(event.target.value);
              if (error) setError("");
              resizeTextarea(event.target);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                event.currentTarget.blur();
                return;
              }
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                void submit();
              }
            }}
            className="block max-h-28 w-full resize-none bg-transparent text-sm leading-relaxed text-foreground placeholder:text-muted-foreground/80 focus:outline-none"
          />
          {error && (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {error}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <ReaderModeSelector mode={mode} onChange={setMode} size="sm" disabled={pending} />
            <div className="flex items-center gap-1.5">
              <ReaderModelPicker config={modelPicker} size="xs" disabled={pending} />
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                aria-label={gt`Ask about this content`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={onOpenConversation}
              >
                {isWorking ? (
                  <span className="size-1.5 rounded-full bg-codemap" aria-hidden="true" />
                ) : (
                  <MessageSquareTextIcon />
                )}
                <span>{isWorking ? gt`Working…` : gt`Conversation`}</span>
              </Button>
              <button
                type="button"
                aria-label={isCodemap ? gt`Generate code map` : gt`Send question`}
                disabled={pending || !text.trim() || !canSend}
                onClick={() => void submit()}
                className={cn(
                  "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40",
                  isCodemap
                    ? "bg-codemap text-primary-foreground hover:bg-codemap/90"
                    : "bg-foreground text-background hover:bg-foreground/90",
                )}
              >
                <ArrowUpIcon className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
