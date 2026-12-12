import type { SymbolSpan } from "@taskforge-reader/core/relocation";
import {
  computeSnippetHash,
  extractSnippetFromContent,
  extractSymbols,
  findEnclosingSymbol,
  isPathWithinWorkspace,
  isValidRevisionRef,
  normalizeSnippet,
} from "@taskforge/reader-relocation";
import type { MessageId, ThreadId } from "@t3tools/contracts";
import {
  inlineCodeFilePathCandidate,
  markdownLinkDestinationScanner,
  parseMarkdownFileLink,
  resolveMarkdownFileLink,
} from "@t3tools/shared/markdownLinks";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import * as ReaderDatabase from "./ReaderDatabase.ts";
import {
  isFileDirtyInGit,
  readFileAtRevision,
  resolveHeadCommit,
  resolveRevisionCommit,
} from "./readerGit.ts";

const MAX_READER_FILE_BYTES = 1024 * 1024;
const FENCE_OPENER_PATTERN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSER_PATTERN = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

interface ExtractedCodeRefLink {
  readonly linkIndex: number;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
}

function maskFencedCodeBlocks(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  let fenceChar = "";
  let fenceLength = 0;
  return lines
    .map((line) => {
      if (fenceChar) {
        const closer = FENCE_CLOSER_PATTERN.exec(line)?.[1];
        if (closer && closer[0] === fenceChar && closer.length >= fenceLength) {
          fenceChar = "";
          fenceLength = 0;
        }
        return " ".repeat(line.length);
      }
      const opener = FENCE_OPENER_PATTERN.exec(line)?.[1];
      if (
        opener &&
        !(opener[0] === "`" && line.slice(line.indexOf(opener) + opener.length).includes("`"))
      ) {
        fenceChar = opener[0]!;
        fenceLength = opener.length;
        return " ".repeat(line.length);
      }
      return line;
    })
    .join("\n");
}

function findMatchingClosingBracket(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "\n" && text[i + 1] === "\n") return -1;
    if (ch === "`") {
      let ticks = 1;
      while (text[i + ticks] === "`") ticks += 1;
      const closer = text.indexOf("`".repeat(ticks), i + ticks);
      if (closer !== -1) {
        i = closer + ticks - 1;
        continue;
      }
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function normalizeRelativeWorkspacePath(
  resolvedPath: string,
  cwd: string,
  realCwd: string,
): string | null {
  const rel =
    workspaceRelativeFilePath(resolvedPath, cwd) ??
    (realCwd !== cwd ? workspaceRelativeFilePath(resolvedPath, realCwd) : null);
  if (rel === null || rel === "." || rel.length === 0) return null;
  const normalized = rel.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  if (normalized.length === 0 || normalized.endsWith("/")) return null;
  return isPathWithinWorkspace(cwd, normalized) ? normalized : null;
}

const LABEL_LINE_RANGE_PATTERN = /^L?(\d+)(?:\s*[-–—]\s*L?(\d+))?$/i;

function extractLineRangeFromLabel(
  label: string,
  relPath: string,
): { readonly startLine: number; readonly endLine: number } | null {
  const trimmed = label
    .trim()
    .replace(/^`+([\s\S]*?)`+$/, "$1")
    .trim();
  if (trimmed.length === 0 || trimmed.includes("\n")) return null;
  const direct = LABEL_LINE_RANGE_PATTERN.exec(trimmed);
  if (direct) {
    const startLine = Number(direct[1]);
    const endLine = direct[2] !== undefined ? Number(direct[2]) : startLine;
    if (Number.isSafeInteger(startLine) && startLine >= 1 && endLine >= startLine) {
      return { startLine, endLine };
    }
    return null;
  }
  const normalizedLabel = trimmed.replace(/(?<=[:#L]\d+)\s*[–—]\s*(?=L?\d+)/gi, "-");
  const parsed = parseMarkdownFileLink(normalizedLabel);
  if (!parsed || parsed.line === undefined) return null;
  const parsedPath = parsed.path.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  const relBase = relPath.split("/").at(-1);
  const parsedBase = parsedPath.split("/").at(-1);
  const pathCompatible =
    relPath === parsedPath ||
    relPath.endsWith(`/${parsedPath}`) ||
    (relBase !== undefined && relBase === parsedBase);
  if (!pathCompatible) return null;
  const startLine = parsed.line;
  const endLine = parsed.endLine ?? startLine;
  return endLine >= startLine ? { startLine, endLine } : null;
}

export function extractMarkdownCodeRefLinks(
  markdown: string,
  cwd: string,
  realCwd: string = cwd,
): ReadonlyArray<ExtractedCodeRefLink> {
  const source = maskFencedCodeBlocks(markdown);
  const scanDestination = markdownLinkDestinationScanner(source);
  const links: ExtractedCodeRefLink[] = [];

  const pushCandidate = (href: string, label?: string) => {
    const resolved = resolveMarkdownFileLink(href, cwd, cwd);
    if (!resolved) return;
    const relPath = normalizeRelativeWorkspacePath(resolved.position.path, cwd, realCwd);
    if (relPath === null) return;
    const labelRange =
      resolved.position.line === undefined && label !== undefined
        ? extractLineRangeFromLabel(label, relPath)
        : null;
    const startLine = resolved.position.line ?? labelRange?.startLine ?? 1;
    const endLine = resolved.position.endLine ?? labelRange?.endLine ?? startLine;
    links.push({
      linkIndex: links.length,
      path: relPath,
      startLine,
      endLine,
    });
  };

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "`") {
      let ticks = 1;
      while (source[i + ticks] === "`") ticks += 1;
      const delim = "`".repeat(ticks);
      let closer = source.indexOf(delim, i + ticks);
      while (closer !== -1 && (source[closer - 1] === "`" || source[closer + ticks] === "`")) {
        closer = source.indexOf(delim, closer + 1);
      }
      if (closer === -1) {
        i += ticks - 1;
        continue;
      }
      const span = source.slice(i + ticks, closer).trim();
      if (span.length > 0 && !span.includes("\n")) {
        const candidate = inlineCodeFilePathCandidate(span);
        if (candidate !== null) pushCandidate(candidate);
      }
      i = closer + ticks - 1;
      continue;
    }
    if (ch === "!" && source[i + 1] === "[") {
      const closeBracket = findMatchingClosingBracket(source, i + 1);
      if (closeBracket !== -1 && source[closeBracket + 1] === "(") {
        const dest = scanDestination(closeBracket + 1);
        if (dest !== null) {
          i = dest.end - 1;
          continue;
        }
      }
      continue;
    }
    if (ch === "[") {
      const closeBracket = findMatchingClosingBracket(source, i);
      if (closeBracket !== -1 && source[closeBracket + 1] === "(") {
        const dest = scanDestination(closeBracket + 1);
        if (dest !== null) {
          const href = source.slice(dest.hrefStart, dest.hrefEnd);
          const label = source.slice(i + 1, closeBracket);
          pushCandidate(href, label);
          i = dest.end - 1;
          continue;
        }
      }
    }
  }

  return links;
}

interface ResolveMessageCodeRefsInput {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly markdown: string;
  readonly cwd: string;
  readonly checkpointRef?: string | null;
}

export const resolveMessageCodeRefs = Effect.fn("RefResolver.resolveMessageCodeRefs")(function* (
  input: ResolveMessageCodeRefsInput,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const readerDb = yield* ReaderDatabase.ReaderDatabase;

  const realCwd = yield* fs.realPath(input.cwd).pipe(Effect.orElseSucceed(() => input.cwd));
  const links = extractMarkdownCodeRefLinks(input.markdown, input.cwd, realCwd);
  if (links.length === 0) return [] as ReadonlyArray<ReaderDatabase.ReaderStoredCodeRef>;

  const validCheckpointRef =
    input.checkpointRef && isValidRevisionRef(input.checkpointRef) ? input.checkpointRef : null;
  const [headCommit, checkpointCommit] = yield* Effect.all(
    [
      resolveHeadCommit(processRunner, input.cwd),
      validCheckpointRef === null
        ? Effect.succeed(null)
        : resolveRevisionCommit(processRunner, input.cwd, validCheckpointRef),
    ],
    { concurrency: 2 },
  );

  const fileCache = new Map<
    string,
    {
      readonly content: string;
      readonly commitSha: string | null;
      readonly dirtyHash: string | null;
    } | null
  >();

  const loadSnapshotFile = Effect.fnUntraced(function* (relPath: string) {
    const cached = fileCache.get(relPath);
    if (cached !== undefined) return cached;

    if (!isPathWithinWorkspace(input.cwd, relPath)) {
      fileCache.set(relPath, null);
      return null;
    }

    if (validCheckpointRef !== null && checkpointCommit !== null) {
      const fromCheckpoint = yield* readFileAtRevision(
        processRunner,
        input.cwd,
        validCheckpointRef,
        relPath,
      );
      if (
        fromCheckpoint.content !== null &&
        fromCheckpoint.content.length <= MAX_READER_FILE_BYTES
      ) {
        const dirty =
          headCommit === null ? true : yield* isFileDirtyInGit(processRunner, input.cwd, relPath);
        const entry = {
          content: fromCheckpoint.content,
          commitSha: dirty ? validCheckpointRef : headCommit,
          dirtyHash: dirty ? computeSnippetHash(fromCheckpoint.content) : null,
        };
        fileCache.set(relPath, entry);
        return entry;
      }
    }

    const absolutePath = path.join(input.cwd, relPath);
    const realTarget = yield* fs.realPath(absolutePath).pipe(Effect.orElseSucceed(() => null));
    if (realTarget === null || !isPathWithinWorkspace(realCwd, realTarget)) {
      fileCache.set(relPath, null);
      return null;
    }

    const stat = yield* fs.stat(realTarget).pipe(Effect.orElseSucceed(() => null));
    if (stat === null || stat.type !== "File" || Number(stat.size) > MAX_READER_FILE_BYTES) {
      fileCache.set(relPath, null);
      return null;
    }

    const content = yield* fs.readFileString(realTarget).pipe(Effect.orElseSucceed(() => null));
    if (content === null) {
      fileCache.set(relPath, null);
      return null;
    }

    const dirty =
      headCommit === null ? false : yield* isFileDirtyInGit(processRunner, input.cwd, relPath);
    const entry = {
      content,
      commitSha: headCommit,
      dirtyHash: dirty ? computeSnippetHash(content) : null,
    };
    fileCache.set(relPath, entry);
    return entry;
  });

  const symbolCache = new Map<string, ReadonlyArray<SymbolSpan>>();
  const updatedAt = DateTime.formatIso(yield* DateTime.now);

  const resolveSingleLink = Effect.fnUntraced(function* (link: ExtractedCodeRefLink) {
    const file = yield* loadSnapshotFile(link.path);
    if (file === null) return null;

    const extracted = extractSnippetFromContent(file.content, link.startLine, link.endLine);
    const snippet = extracted?.snippet ?? "";
    const fullSnippet =
      extracted === null
        ? ""
        : file.content
            .split(/\r\n?|\n/)
            .slice(link.startLine - 1, link.endLine)
            .join("\n");
    const snippetHash = computeSnippetHash(normalizeSnippet(fullSnippet, link.path));
    let symbols = symbolCache.get(link.path);
    if (symbols === undefined) {
      symbols = extractSymbols(file.content, link.path);
      symbolCache.set(link.path, symbols);
    }
    const enclosing =
      extracted === null ? null : findEnclosingSymbol(symbols, link.startLine, link.endLine);

    return {
      threadId: input.threadId,
      messageId: input.messageId,
      linkIndex: link.linkIndex,
      path: link.path,
      startLine: link.startLine,
      endLine: link.endLine,
      commitSha: file.commitSha,
      dirtyHash: file.dirtyHash,
      snippetHash,
      snippet,
      contextBefore:
        extracted && extracted.contextBefore.length > 0 ? extracted.contextBefore : null,
      contextAfter: extracted && extracted.contextAfter.length > 0 ? extracted.contextAfter : null,
      sym: enclosing?.qualifiedName ?? null,
      nodeId: null as string | null,
      updatedAt,
    } satisfies ReaderDatabase.ReaderStoredCodeRef;
  });

  const resolved = yield* Effect.forEach(links, resolveSingleLink);

  const storedRefs = resolved.filter(
    (entry): entry is ReaderDatabase.ReaderStoredCodeRef => entry !== null,
  );
  if (storedRefs.length > 0) {
    yield* readerDb.upsertCodeRefs(storedRefs);
  }
  return storedRefs;
});
