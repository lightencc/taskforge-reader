import type { MessageId, ReaderCodeRef, ScopedThreadRef } from "@t3tools/contracts";
import type { ReactNode } from "react";

import {
  normalizeMarkdownLinkHrefKey,
  resolveInlineCodeFileLinkMeta,
  resolveMarkdownFileLinkMeta,
  type MarkdownFileLinkMeta,
} from "../markdown-links";
import { useRightPanelStore } from "../rightPanelStore";
import { CodeRefChip, openCodeRefInRightPanel } from "./CodeRefChip";
import {
  findThreadCodeRef,
  useThreadCodeRefs,
  type ThreadCodeRefsBucket,
} from "./readerCodeRefStore";

export interface ChatMarkdownCodeRefLookup {
  readonly threadRef: ScopedThreadRef | undefined;
  readonly messageId: MessageId | undefined;
  readonly cwd: string | undefined;
  readonly bucket: ThreadCodeRefsBucket | null;
  readonly linkIndexByOffset: ReadonlyMap<number, number>;
  readonly resolve: (
    fileLinkMeta: MarkdownFileLinkMeta,
    nodeOffset?: number,
  ) => ReaderCodeRef | null;
}

export interface MatchedReaderCodeRef {
  readonly threadRef: ScopedThreadRef | undefined;
  readonly codeRef: ReaderCodeRef | null;
  readonly fileLinkMeta: MarkdownFileLinkMeta;
  readonly panelPath: string | null;
}

const TOKEN_PATTERN =
  /(^```[\s\S]*?^```|^~~~[\s\S]*?^~~~)|(!?\[(?:[^\]\\]|\\.)*\]\(([^)\s]+(?:\s+"[^"]*")?)\))|(`([^`\n]+)`)/gm;

function extractFileLinkIndexByOffset(
  text: string | undefined,
  cwd: string | undefined,
): Map<number, number> {
  const map = new Map<number, number>();
  if (!text) return map;
  let linkIndex = 0;
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const [, fenced, markdownLink, rawHref, inlineSpan, inlineCode] = match;
    if (fenced !== undefined) continue;
    const offset = match.index;
    if (offset === undefined) continue;
    if (markdownLink !== undefined && rawHref !== undefined) {
      if (markdownLink.startsWith("!")) continue;
      const href = rawHref.split(/\s+/, 1)[0] ?? rawHref;
      const normalized = normalizeMarkdownLinkHrefKey(href);
      if (resolveMarkdownFileLinkMeta(normalized, cwd, cwd) !== null) {
        map.set(offset, linkIndex);
        linkIndex += 1;
      }
      continue;
    }
    if (inlineSpan !== undefined && inlineCode !== undefined) {
      if (resolveInlineCodeFileLinkMeta(inlineCode, cwd, cwd) !== null) {
        map.set(offset, linkIndex);
        linkIndex += 1;
      }
    }
  }
  return map;
}

const EMPTY_OFFSET_MAP: ReadonlyMap<number, number> = new Map();

export function useChatMarkdownCodeRefLookup(
  threadRef: ScopedThreadRef | undefined,
  messageId: MessageId | undefined,
  text?: string,
  cwd?: string,
): ChatMarkdownCodeRefLookup {
  const bucket = useThreadCodeRefs(threadRef);
  const linkIndexByOffset =
    bucket !== null ? extractFileLinkIndexByOffset(text, cwd) : EMPTY_OFFSET_MAP;

  const resolve = (
    fileLinkMeta: MarkdownFileLinkMeta,
    nodeOffset?: number,
  ): ReaderCodeRef | null => {
    if (!bucket) return null;
    const linkIndex = nodeOffset !== undefined ? linkIndexByOffset.get(nodeOffset) : undefined;
    return findThreadCodeRef(bucket, {
      messageId,
      linkIndex,
      paths: [fileLinkMeta.workspaceRelativePath, fileLinkMeta.filePath],
      startLine: fileLinkMeta.line,
      endLine: fileLinkMeta.endLine,
    });
  };

  return {
    threadRef,
    messageId,
    cwd,
    bucket,
    linkIndexByOffset,
    resolve,
  };
}

export const useCodeRefs = useChatMarkdownCodeRefLookup;

export function openChatFileOrCodeRef(
  threadRef: ScopedThreadRef,
  fileLinkMeta: MarkdownFileLinkMeta,
  panelPath: string | null,
  codeRef: ReaderCodeRef | null,
  options?: { readonly keepTab?: boolean },
): void {
  const keepTab = options?.keepTab ?? false;
  if (codeRef !== null || fileLinkMeta.endLine !== undefined) {
    const startLine = fileLinkMeta.line ?? codeRef?.startLine ?? 1;
    const endLine = fileLinkMeta.endLine ?? codeRef?.endLine ?? startLine;
    openCodeRefInRightPanel(threadRef, {
      codeRef,
      path: panelPath ?? fileLinkMeta.workspaceRelativePath ?? fileLinkMeta.filePath,
      startLine,
      endLine,
      keepTab,
    });
    return;
  }
  const targetPath = panelPath ?? fileLinkMeta.workspaceRelativePath ?? fileLinkMeta.filePath;
  useRightPanelStore
    .getState()
    .openFile(threadRef, targetPath, fileLinkMeta.line, keepTab ? "kept" : undefined);
}

export function match(
  lookup: ChatMarkdownCodeRefLookup,
  fileLinkMeta: MarkdownFileLinkMeta,
  panelPath: string | null,
  nodeOffset?: number,
): MatchedReaderCodeRef | null {
  const codeRef = lookup.resolve(fileLinkMeta, nodeOffset);
  const hasLineRange = fileLinkMeta.line !== undefined && fileLinkMeta.endLine !== undefined;
  if (codeRef === null && !hasLineRange) return null;
  if (codeRef === null && (!lookup.threadRef || !panelPath)) return null;
  return {
    threadRef: lookup.threadRef,
    codeRef,
    fileLinkMeta,
    panelPath,
  };
}

export function chip(
  matched: MatchedReaderCodeRef,
  copyMarkdown: string,
  spoken: boolean,
  linkLabel?: ReactNode,
): ReactNode {
  const { threadRef, codeRef, fileLinkMeta, panelPath } = matched;
  const startLine = fileLinkMeta.line ?? codeRef?.startLine ?? 1;
  const endLine = fileLinkMeta.endLine ?? codeRef?.endLine ?? startLine;
  const path = fileLinkMeta.workspaceRelativePath ?? fileLinkMeta.filePath;
  return (
    <CodeRefChip
      threadRef={threadRef}
      codeRef={codeRef}
      path={path}
      panelPath={panelPath}
      href={fileLinkMeta.targetPath}
      startLine={startLine}
      endLine={endLine}
      copyMarkdown={copyMarkdown}
      spoken={spoken}
      onOpenCodeRef={
        threadRef
          ? (keepTab) =>
              openChatFileOrCodeRef(threadRef, fileLinkMeta, panelPath, codeRef, { keepTab })
          : undefined
      }
    >
      {linkLabel}
    </CodeRefChip>
  );
}
