import type { ReaderContentRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  BookOpenIcon,
  ChartNoAxesCombinedIcon,
  ChevronRightIcon,
  ClipboardCheckIcon,
  FileTextIcon,
  MapIcon,
  NotebookPenIcon,
  RouteIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import ChatMarkdown from "../components/ChatMarkdown";

const icons = {
  atlas: MapIcon,
  "wiki-page": FileTextIcon,
  diagram: ChartNoAxesCombinedIcon,
  "pr-report": PullRequestGlyph.pullRequest,
  notes: NotebookPenIcon,
  review: ClipboardCheckIcon,
  job: BookOpenIcon,
  tour: RouteIcon,
  path: RouteIcon,
  codemaps: RouteIcon,
};
const previewOptions = { preview: { maxLength: 180, fallback: "" } };

export function ContentCard({
  content,
  typeLabel,
  title,
  status,
  summary,
  preview,
  open,
}: {
  content: ReaderContentRef;
  typeLabel: string;
  title: string;
  status?: string | undefined;
  summary: string;
  preview: ReactNode;
  open: (content: ReaderContentRef) => void;
}) {
  const gt = useGT();
  const Icon = icons[content.kind];
  const showPreview = preview && preview !== title && preview !== summary;
  return (
    <button
      type="button"
      data-reader-card={content.kind}
      onClick={() => open(content)}
      className="group my-2 flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-xl border border-border bg-card px-4 py-3 text-start text-sm text-card-foreground outline-none hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="flex w-full items-center gap-2 text-xs text-muted-foreground">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span>{typeLabel}</span>
        {status ? <span className="ms-auto rounded bg-muted px-1.5 py-0.5">{status}</span> : null}
      </span>
      {title !== typeLabel ? (
        <span className="line-clamp-2 text-base font-semibold wrap-anywhere">{title}</span>
      ) : null}
      {summary && summary !== title && summary !== typeLabel ? (
        <span className="line-clamp-2 leading-relaxed text-muted-foreground wrap-anywhere">
          <ChatMarkdown
            inline
            text={summary}
            cwd={undefined}
            parseRawHtml={false}
            extensions={previewOptions}
          />
        </span>
      ) : null}
      {showPreview ? (
        <span
          className={
            typeof preview === "string"
              ? "line-clamp-2 w-full border-s-2 border-border ps-3 text-xs leading-5 wrap-anywhere"
              : "w-full text-xs leading-5 wrap-anywhere"
          }
        >
          {typeof preview === "string" ? (
            <ChatMarkdown
              inline
              text={preview}
              cwd={undefined}
              parseRawHtml={false}
              extensions={previewOptions}
            />
          ) : (
            preview
          )}
        </span>
      ) : null}
      <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground group-hover:text-foreground">
        {gt`Expand to read`}
        <ChevronRightIcon className="size-3.5" />
      </span>
    </button>
  );
}
