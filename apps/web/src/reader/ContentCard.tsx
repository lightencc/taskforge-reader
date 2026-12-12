import type { ReaderContentRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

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
  return (
    <button
      type="button"
      data-reader-card={content.kind}
      onClick={() => open(content)}
      className="group my-2 flex w-full min-w-0 cursor-pointer flex-col gap-2 rounded-xl border border-border bg-card p-4 text-start text-sm text-card-foreground outline-none hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="flex w-full items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{typeLabel}</span>
        {status ? <span>{status}</span> : null}
      </span>
      <span className="line-clamp-2 font-semibold wrap-anywhere">{title}</span>
      <span className="line-clamp-2 text-muted-foreground wrap-anywhere">{summary}</span>
      <span className="line-clamp-3 w-full border-s-2 border-border ps-3 text-xs leading-5 whitespace-pre-line wrap-anywhere">
        {preview}
      </span>
      <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground group-hover:text-foreground">
        {gt`Expand to read`}
        <ChevronRightIcon className="size-3.5" />
      </span>
    </button>
  );
}
