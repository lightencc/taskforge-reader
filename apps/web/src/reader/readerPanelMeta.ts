import { BookOpen, CodeXml, NotebookPen, FileDiff, Pin } from "lucide-react";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { createElement } from "react";
import type { RightPanelSurface } from "../rightPanelStore";
import type { RightPanelTabsProps } from "../components/RightPanelTabs";
import { isPreview, type ReaderSurface } from "./readerSurface";
export { isPreview };
export { readerPanelAction } from "./uiVisibility";

export function readerPanelMeta(surface: ReaderSurface) {
  const { subkind, path, startLine, endLine } = surface;
  if (subkind === "symbol-wiki") {
    const label = m(msg("Symbol Wiki"));
    const target = surface.symbolTarget;
    return {
      title: surface.title ?? label,
      Icon: BookOpen,
      tooltip: target
        ? `${label} · ${target.name} · ${target.path}:${target.line}:${target.column}`
        : (surface.title ?? label),
    };
  }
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
  const range = surface.focus
    ? `:${surface.focus.line}:${surface.focus.column}`
    : startLine === undefined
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

export function panelIcon(surface: ReaderSurface) {
  return createElement(readerPanelMeta(surface).Icon, { className: "size-3 shrink-0" });
}

export function canKeepPreview(props: RightPanelTabsProps, surface: RightPanelSurface) {
  return (
    isPreview(surface) &&
    (props.onKeepSurface !== undefined ||
      (surface.kind === "file" && props.onKeepFile !== undefined))
  );
}

export function keepPreview(
  props: { onKeepSurface?: RightPanelTabsProps["onKeepSurface"] },
  surface: RightPanelSurface,
) {
  if (!props.onKeepSurface || !isPreview(surface)) return false;
  props.onKeepSurface(surface.id);
  return true;
}
