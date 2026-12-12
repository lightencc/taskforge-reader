import { BookOpen, CodeXml, NotebookPen, FileDiff, Pin } from "lucide-react";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import type { ReaderSurface } from "./readerSurface";

export function readerPanelMeta(surface: ReaderSurface) {
  const { subkind, path, startLine, endLine } = surface;
  if (subkind === "projection-diff") {
    return {
      title: surface.title ?? m(msg("Diff")),
      Icon: FileDiff,
      tooltip: path ?? m(msg("Diff")),
    };
  }
  const label =
    subkind === "page"
      ? m(msg("Related page"))
      : subkind === "note"
        ? m(msg("Note"))
        : m(msg("Code reference"));
  const range =
    startLine === undefined
      ? ""
      : `:${startLine}${endLine !== undefined && endLine !== startLine ? `-${endLine}` : ""}`;
  return {
    title: surface.title ?? (path ? `${path.split(/[\\/]/).at(-1)}${range}` : label),
    Icon:
      surface.tabMode === "kept"
        ? Pin
        : subkind === "page"
          ? BookOpen
          : subkind === "note"
            ? NotebookPen
            : CodeXml,
    tooltip: path ? `${label} · ${path}${range}` : (surface.title ?? label),
  };
}
