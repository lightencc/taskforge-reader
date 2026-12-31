import { useAtomValue } from "@effect/atom-react";
import { mergeReaderRecords } from "../readerCodeRefContext";
import { READER_CODEMAP_KIND } from "../readerDraftRecords";
import { randomUUID } from "~/lib/utils";
import { ComposerContextId, UnknownContextRecord, type ReaderContentRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MapIcon, ArrowRightIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import type { ReaderContentProps } from "../cards/ReaderContentView";
import { ReaderModelPicker, type ReaderModelPickerConfig } from "../readerModelPicker";
import { ReaderWorkProgressCard, type ReaderWorkProgress } from "../readerWorkProgress";
import { codemapList, saveCodemap } from "./commands";

export type GenerateMap = (question: string, request: UnknownContextRecord) => Promise<void>;

export function CodemapHome({
  workspace,
  content,
  open,
  onGenerate,
  onAsk,
  workProgress,
  modelPicker,
  onOpenProgress,
}: ReaderContentProps & {
  content: Extract<ReaderContentRef, { kind: "codemaps" }>;
  onGenerate: GenerateMap | undefined;
  onAsk: ((prompt: string) => void) | undefined;
  workProgress?: ReaderWorkProgress | undefined;
  modelPicker?: ReaderModelPickerConfig | undefined;
  onOpenProgress?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { environmentId, threadId } = workspace.threadRef;
  const [question, setQuestion] = useState(content.question ?? "");
  const [location, setLocation] = useState(content.location ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [rename, setRename] = useState<{ id: string; title: string } | null>(null);
  const list = useEnvironmentQuery(
    codemapList({ environmentId, input: { threadId, projectId: workspace.projectId } }),
  );
  const changeTitle = useAtomCommand(saveCodemap);
  const canWrite = useAtomValue(saveCodemap.permissionAtom(environmentId));
  async function submit() {
    if (!question.trim() || pending) return;
    const request = UnknownContextRecord.make({
      kind: READER_CODEMAP_KIND,
      version: 1,
      contextId: ComposerContextId.make(randomUUID()),
      label: gt`Generate code map`,
      payload: location ? { location } : {},
    });
    setPending(true);
    setError("");
    try {
      if (onGenerate) await onGenerate(question.trim(), request);
      else if (onAsk) {
        onAsk(question.trim());
        mergeReaderRecords(workspace.draftTarget, [request], true);
      }
    } catch {
      setError(gt`Could not start the map. Check your connection and try again.`);
    }
    setPending(false);
  }
  return (
    <section className="mx-auto max-w-2xl space-y-6 px-5 py-8 text-sm">
      <header className="space-y-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-codemap/30 bg-codemap-surface px-2.5 py-0.5 text-xs font-medium text-codemap-foreground">
            <MapIcon className="size-3.5" />
            {gt`Codemap`}
          </span>
        </div>
        <h2 className="text-lg font-semibold">{gt`What do you want to understand?`}</h2>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {gt`You can also switch to Codemap mode directly in chat or the floating bar on any reading page.`}
        </p>
        <p dir="auto" className="break-all font-mono text-xs text-muted-foreground">
          {workspace.workspaceRoot}
        </p>
      </header>
      <div className="space-y-3">
        <Textarea
          rows={4}
          value={question}
          aria-label={gt`Question`}
          placeholder={gt`Why doesn’t the app restart after downloading an update?`}
          onChange={(event) => setQuestion(event.target.value)}
        />
        {location && (
          <div className="flex items-center gap-2 text-xs">
            <code className="break-all">{location}</code>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Remove reference`}
              onClick={() => setLocation("")}
            >
              <XIcon />
            </Button>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">{gt`Your chat agent will trace the code and open a temporary map. Follow progress or stop in chat.`}</p>
          <div className="flex flex-wrap items-center gap-2">
            <ReaderModelPicker config={modelPicker} size="sm" disabled={pending} />
            <Button
              disabled={pending || !question.trim() || (!onGenerate && !onAsk)}
              onClick={() => void submit()}
            >
              {onGenerate ? gt`Generate code map` : gt`Prepare in chat`}
              <ArrowRightIcon />
            </Button>
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
      {workProgress?.working && onOpenProgress && (
        <ReaderWorkProgressCard progress={workProgress} onExpand={onOpenProgress} />
      )}
      <div className="space-y-2 border-t pt-5">
        <h3 className="font-medium">{gt`Code maps`}</h3>
        {list.error && <p role="alert">{list.error}</p>}
        {list.data?.length === 0 && (
          <p className="text-xs text-muted-foreground">{gt`Your first map will appear here.`}</p>
        )}
        {list.data?.map((item) => (
          <div key={item.id} className="flex items-center gap-2 border-b py-2">
            {rename?.id === item.id ? (
              <>
                <Input
                  aria-label={gt`Title`}
                  value={rename.title}
                  onChange={(event) => setRename({ ...rename, title: event.target.value })}
                />
                <Button
                  size="sm"
                  disabled={!rename.title.trim()}
                  onClick={async () => {
                    const result = await changeTitle({
                      environmentId,
                      input: {
                        threadId,
                        projectId: workspace.projectId,
                        tourId: item.id,
                        title: rename.title.trim(),
                      },
                    });
                    if (result._tag === "Success") setRename(null);
                    else setError(gt`Could not rename map.`);
                  }}
                >{gt`Save`}</Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setRename(null)}
                >{gt`Cancel`}</Button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="min-w-0 flex-1 space-y-1 text-start hover:text-primary"
                  onClick={() => open({ kind: "tour", tourId: item.id })}
                >
                  <strong className="block truncate">{item.title}</strong>
                  <span className="line-clamp-2 text-xs text-muted-foreground">
                    {item.question}
                  </span>
                </button>
                {item.temporary ? (
                  <span className="text-xs text-muted-foreground">{gt`Temporary`}</span>
                ) : (
                  canWrite && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setRename(item)}
                    >{gt`Rename`}</Button>
                  )
                )}
              </>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
