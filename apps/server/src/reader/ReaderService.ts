import type { LineRange } from "@taskforge-reader/core/relocation";
import {
  computeSnippetHash,
  extractSnippetFromContent,
  extractSymbols,
  findEnclosingSymbol,
  isPathWithinWorkspace,
  isValidRevisionRef,
  normalizeSnippet,
  relocateAnchor,
  type RelocationResult,
} from "@taskforge/reader-relocation";
import {
  MessageId,
  type ReaderCheckAnchorInput,
  type ReaderCheckAnchorResult,
  type ReaderCheckAnchorsInput,
  type ReaderCheckAnchorsResult,
  type ReaderCodeRef,
  type ReaderCodeRefRevision,
  type ReaderCodeRefsSnapshot,
  type ReaderGetCodeRefsInput,
  type ReaderGetCodeRefsResult,
  type ReaderResolveCodeRefInput,
  type ReaderResolveCodeRefResult,
  ReaderRpcError,
  type ReaderSubscribeCodeRefsInput,
  ThreadId,
} from "@t3tools/contracts";
import { isAbsolutePath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { makeCodeIntelligence } from "./intelligence/service.ts";
import { makeReaderJobs } from "./jobs/ReaderJobs.ts";
import * as ReaderNotes from "./ReaderNotes.ts";
import { makeReaderPaths } from "./ReaderPaths.ts";
import * as ReaderEvents from "./ReaderEvents.ts";
import { makeReaderModel, type ReaderModelMethods } from "./ReaderModel.ts";
import * as ReaderDatabase from "./ReaderDatabase.ts";
import {
  findRenamedPaths,
  readFileAtRevision,
  resolveHeadCommit,
  type GitRevisionFileRead,
} from "./readerGit.ts";

const MAX_READER_FILE_BYTES = 1024 * 1024;
const ADHOC_THREAD_ID = ThreadId.make("reader:adhoc");
const ADHOC_MESSAGE_ID = MessageId.make("reader:adhoc");

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ts: "typescript",
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  rs: "rust",
  py: "python",
  go: "go",
  ps1: "powershell",
  psm1: "powershell",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  md: "markdown",
  mdx: "markdown",
  sql: "sql",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  css: "css",
  scss: "scss",
  html: "html",
  htm: "html",
  toml: "toml",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  rb: "ruby",
  php: "php",
  xml: "xml",
  vue: "vue",
  svelte: "svelte",
};

function inferLanguage(filePath: string): string | null {
  const dot = filePath.lastIndexOf(".");
  if (dot === -1 || dot === filePath.length - 1) return null;
  const ext = filePath.slice(dot + 1).toLowerCase();
  return LANGUAGE_BY_EXTENSION[ext] ?? null;
}

export class ReaderService extends Context.Service<
  ReaderService,
  Effect.Success<ReturnType<typeof makeReaderPaths>> &
    ReaderNotes.Notes &
    Effect.Success<ReturnType<typeof makeReaderJobs>>["handlers"] &
    Effect.Success<ReturnType<typeof ReaderEvents.make>> &
    ReaderModelMethods &
    Effect.Success<ReturnType<typeof makeCodeIntelligence>> & {
      readonly getCodeRefs: (
        input: ReaderGetCodeRefsInput,
      ) => Effect.Effect<ReaderGetCodeRefsResult, ReaderRpcError>;
      readonly resolveCodeRef: (
        input: ReaderResolveCodeRefInput,
      ) => Effect.Effect<ReaderResolveCodeRefResult, ReaderRpcError>;
      readonly checkAnchors: (
        input: ReaderCheckAnchorsInput,
      ) => Effect.Effect<ReaderCheckAnchorsResult, ReaderRpcError>;
      readonly subscribeCodeRefs: (input: ReaderSubscribeCodeRefsInput) => Effect.Effect<
        {
          readonly latest: ReaderCodeRefsSnapshot;
          readonly changes: Stream.Stream<ReaderCodeRefsSnapshot>;
        },
        ReaderRpcError,
        Scope.Scope
      >;
      readonly publishThreadUpdate: (threadId: ThreadId) => Effect.Effect<void>;
    }
>()("t3/reader/ReaderService") {}

const make = Effect.gen(function* () {
  const readerDb = yield* ReaderDatabase.ReaderDatabase;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projectService = yield* ProjectService.ProjectService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;

  const changes = yield* PubSub.unbounded<ReaderCodeRefsSnapshot>();
  const threadSequences = new Map<ThreadId, number>();

  const nextSequence = (threadId: ThreadId): number => {
    const next = (threadSequences.get(threadId) ?? 0) + 1;
    threadSequences.set(threadId, next);
    return next;
  };

  const resolveThreadWorkspaceRoot = Effect.fnUntraced(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<string | undefined> {
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt != null) return undefined;
    if (shell.worktreePath) return shell.worktreePath;
    const project = yield* projectService
      .getById(shell.projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.getOrUndefined(project)?.workspaceRoot;
  });

  const resolveWorkspaceRoot = Effect.fnUntraced(function* (input: {
    readonly cwd?: string;
    readonly projectId?: ReaderResolveCodeRefInput["projectId"];
    readonly threadId?: ThreadId;
  }): Effect.fn.Return<string, ReaderRpcError> {
    if (input.cwd !== undefined && input.cwd.trim().length > 0) {
      return input.cwd;
    }
    if (input.projectId !== undefined) {
      const project = yield* projectService
        .getById(input.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(project)) return project.value.workspaceRoot;
    }
    if (input.threadId !== undefined) {
      const root = yield* resolveThreadWorkspaceRoot(input.threadId);
      if (root !== undefined) return root;
    }
    return yield* new ReaderRpcError({
      code: "workspace_not_found",
      message: "Workspace root could not be resolved for this reader request.",
    });
  });

  const validateRevision = Effect.fnUntraced(function* (
    rev: ReaderCodeRefRevision | undefined,
  ): Effect.fn.Return<void, ReaderRpcError> {
    const commit = rev?.commit;
    if (
      commit !== null &&
      commit !== undefined &&
      commit.length > 0 &&
      !isValidRevisionRef(commit)
    ) {
      return yield* new ReaderRpcError({
        code: "invalid_revision",
        message: "Revision reference is not allowed.",
      });
    }
  });

  const normalizeWorkspacePath = Effect.fnUntraced(function* (
    workspaceRoot: string,
    rawPath: string,
  ): Effect.fn.Return<{ readonly relPath: string; readonly absolutePath: string }, ReaderRpcError> {
    if (
      rawPath.length === 0 ||
      rawPath.includes("\0") ||
      !isPathWithinWorkspace(workspaceRoot, rawPath)
    ) {
      return yield* new ReaderRpcError({
        code: "invalid_path",
        message: "Target path must stay within the workspace root.",
      });
    }
    const realRoot = yield* fs
      .realPath(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => workspaceRoot));
    let relPath: string | null;
    if (isAbsolutePath(rawPath)) {
      relPath =
        workspaceRelativeFilePath(rawPath, workspaceRoot) ??
        (realRoot !== workspaceRoot ? workspaceRelativeFilePath(rawPath, realRoot) : null);
    } else {
      relPath = rawPath.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
    }
    if (
      relPath === null ||
      relPath.length === 0 ||
      relPath === "." ||
      !isPathWithinWorkspace(workspaceRoot, relPath)
    ) {
      return yield* new ReaderRpcError({
        code: "invalid_path",
        message: "Target path must stay within the workspace root.",
      });
    }
    const absolutePath = path.join(workspaceRoot, relPath);
    const realTarget = yield* fs.realPath(absolutePath).pipe(Effect.orElseSucceed(() => null));
    if (realTarget !== null && !isPathWithinWorkspace(realRoot, realTarget)) {
      return yield* new ReaderRpcError({
        code: "invalid_path",
        message: "Target path resolves outside the workspace root.",
      });
    }
    return { relPath, absolutePath };
  });

  const readWorkspaceFile = Effect.fnUntraced(function* (
    workspaceRoot: string,
    relPath: string,
    fileCache: Map<string, string | null>,
  ): Effect.fn.Return<string | null> {
    const cached = fileCache.get(relPath);
    if (cached !== undefined) return cached;
    if (!isPathWithinWorkspace(workspaceRoot, relPath)) {
      fileCache.set(relPath, null);
      return null;
    }
    const realRoot = yield* fs
      .realPath(workspaceRoot)
      .pipe(Effect.orElseSucceed(() => workspaceRoot));
    const absolutePath = path.join(workspaceRoot, relPath);
    const realTarget = yield* fs.realPath(absolutePath).pipe(Effect.orElseSucceed(() => null));
    if (realTarget === null || !isPathWithinWorkspace(realRoot, realTarget)) {
      fileCache.set(relPath, null);
      return null;
    }
    const stat = yield* fs.stat(realTarget).pipe(Effect.orElseSucceed(() => null));
    if (stat === null || stat.type !== "File" || Number(stat.size) > MAX_READER_FILE_BYTES) {
      fileCache.set(relPath, null);
      return null;
    }
    const content = yield* fs.readFileString(realTarget).pipe(Effect.orElseSucceed(() => null));
    fileCache.set(relPath, content);
    return content;
  });

  const evaluateAnchor = Effect.fnUntraced(function* (params: {
    readonly workspaceRoot: string;
    readonly relPath: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly rev: ReaderCodeRefRevision;
    readonly snippetHash?: string | undefined;
    readonly snippet?: string | undefined;
    readonly contextBefore?: string | null | undefined;
    readonly contextAfter?: string | null | undefined;
    readonly sym?: string | null | undefined;
    readonly includeOldSnippet: boolean;
    readonly fileCache: Map<string, string | null>;
  }) {
    const currentContent = yield* readWorkspaceFile(
      params.workspaceRoot,
      params.relPath,
      params.fileCache,
    );

    const renamedCandidates: Array<{ readonly path: string; readonly content: string }> = [];
    if (currentContent === null && params.rev.commit !== null && params.rev.commit.length > 0) {
      const candidatePaths = yield* findRenamedPaths(
        processRunner,
        params.workspaceRoot,
        params.rev.commit,
        params.relPath,
      );
      const loadedCandidates = yield* Effect.forEach(candidatePaths, (candidatePath) =>
        readWorkspaceFile(params.workspaceRoot, candidatePath, params.fileCache).pipe(
          Effect.map((content) => (content === null ? null : { path: candidatePath, content })),
        ),
      );
      for (const candidate of loadedCandidates) {
        if (candidate !== null) renamedCandidates.push(candidate);
      }
    }

    let effectiveSnippet = params.snippet ?? "";
    let effectiveSnippetHash = params.snippetHash ?? "";
    let effectiveContextBefore = params.contextBefore ?? null;
    let effectiveContextAfter = params.contextAfter ?? null;
    let effectiveSym = params.sym ?? null;
    let outOfBoundsFailure = false;

    const totalCurrentLines =
      currentContent === null ? null : currentContent.split(/\r\n?|\n/).length;

    if (params.snippetHash === undefined) {
      if (currentContent !== null) {
        const extracted = extractSnippetFromContent(
          currentContent,
          params.startLine,
          params.endLine,
        );
        if (extracted === null) {
          outOfBoundsFailure = true;
          effectiveSnippetHash = computeSnippetHash(
            normalizeSnippet(effectiveSnippet, params.relPath),
          );
        } else {
          effectiveSnippet = extracted.snippet;
          const fullSnippet = currentContent
            .split(/\r\n?|\n/)
            .slice(params.startLine - 1, params.endLine)
            .join("\n");
          effectiveSnippetHash = computeSnippetHash(normalizeSnippet(fullSnippet, params.relPath));
          if (effectiveContextBefore === null && extracted.contextBefore.length > 0) {
            effectiveContextBefore = extracted.contextBefore;
          }
          if (effectiveContextAfter === null && extracted.contextAfter.length > 0) {
            effectiveContextAfter = extracted.contextAfter;
          }
          if (effectiveSym === null) {
            const symbols = extractSymbols(currentContent, params.relPath);
            effectiveSym =
              findEnclosingSymbol(symbols, params.startLine, params.endLine)?.qualifiedName ?? null;
          }
        }
      } else {
        effectiveSnippetHash = computeSnippetHash(
          normalizeSnippet(effectiveSnippet, params.relPath),
        );
      }
    } else if (
      effectiveSnippet.length === 0 &&
      totalCurrentLines !== null &&
      (params.startLine < 1 ||
        params.endLine < params.startLine ||
        params.endLine > totalCurrentLines)
    ) {
      outOfBoundsFailure = true;
    }

    let gitRead: GitRevisionFileRead | undefined;
    const ensureGitRead = Effect.fnUntraced(function* () {
      if (gitRead !== undefined) return gitRead;
      if (params.rev.commit === null || params.rev.commit.length === 0) return undefined;
      gitRead = yield* readFileAtRevision(
        processRunner,
        params.workspaceRoot,
        params.rev.commit,
        params.relPath,
      );
      return gitRead;
    });

    if (currentContent === null && renamedCandidates.length === 0 && params.rev.commit) {
      yield* ensureGitRead();
    }

    const relocation: RelocationResult = outOfBoundsFailure
      ? {
          status: "lost",
          path: params.relPath,
          range: null,
          reason: "out-of-bounds",
          ...(gitRead?.reachable === false ? { commitUnreachable: true } : {}),
        }
      : relocateAnchor(
          {
            path: params.relPath,
            range: [params.startLine, params.endLine],
            snippetHash: effectiveSnippetHash,
            snippet: effectiveSnippet,
            ...(effectiveSym !== null ? { sym: effectiveSym } : {}),
            ...(effectiveContextBefore !== null ? { contextBefore: effectiveContextBefore } : {}),
            ...(effectiveContextAfter !== null ? { contextAfter: effectiveContextAfter } : {}),
          },
          {
            currentContent,
            ...(renamedCandidates.length > 0 ? { renamedCandidates } : {}),
            ...(gitRead !== undefined ? { commitReachable: gitRead.reachable } : {}),
          },
        );

    let commitUnreachable = relocation.commitUnreachable === true;
    let oldSnippet: string | null = null;

    if (relocation.status === "changed" || relocation.status === "lost") {
      const revisionRead = yield* ensureGitRead();
      if (revisionRead !== undefined && !revisionRead.reachable) {
        commitUnreachable = true;
      }
      if (params.includeOldSnippet) {
        if (revisionRead !== undefined && revisionRead.reachable && revisionRead.content !== null) {
          const fromCommit = extractSnippetFromContent(
            revisionRead.content,
            params.startLine,
            params.endLine,
          );
          oldSnippet =
            fromCommit?.snippet ?? (effectiveSnippet.length > 0 ? effectiveSnippet : null);
        } else {
          oldSnippet = effectiveSnippet.length > 0 ? effectiveSnippet : null;
        }
      }
    }

    const resolvedContent =
      relocation.status === "moved" && relocation.path !== params.relPath
        ? (renamedCandidates.find((candidate) => candidate.path === relocation.path)?.content ??
          currentContent)
        : currentContent;

    return {
      relocation,
      commitUnreachable,
      oldSnippet,
      fileContent: resolvedContent,
      totalLines: resolvedContent === null ? null : resolvedContent.split(/\r\n?|\n/).length,
      language: inferLanguage(relocation.path),
      effectiveSnippet,
      effectiveSnippetHash,
      effectiveContextBefore,
      effectiveContextAfter,
      effectiveSym: relocation.matchedSym ?? effectiveSym,
    };
  });

  const toCodeRefFromStored = Effect.fnUntraced(function* (
    row: ReaderDatabase.ReaderStoredCodeRef,
    workspaceRoot: string | undefined,
    fileCache: Map<string, string | null>,
  ): Effect.fn.Return<ReaderCodeRef> {
    const rev: ReaderCodeRefRevision = {
      commit: row.commitSha,
      dirtyHash: row.dirtyHash,
    };
    if (workspaceRoot === undefined) {
      return {
        threadId: row.threadId,
        messageId: row.messageId,
        linkIndex: row.linkIndex,
        path: row.path,
        startLine: row.startLine,
        endLine: row.endLine,
        rev,
        snippetHash: row.snippetHash,
        snippet: row.snippet,
        ...(row.contextBefore !== null ? { contextBefore: row.contextBefore } : {}),
        ...(row.contextAfter !== null ? { contextAfter: row.contextAfter } : {}),
        ...(row.sym !== null ? { sym: row.sym } : {}),
        ...(row.nodeId !== null ? { nodeId: row.nodeId } : {}),
        status: "exact",
        updatedAt: row.updatedAt,
      };
    }

    const evaluated = yield* evaluateAnchor({
      workspaceRoot,
      relPath: row.path,
      startLine: row.startLine,
      endLine: row.endLine,
      rev,
      snippetHash: row.snippetHash,
      snippet: row.snippet,
      contextBefore: row.contextBefore,
      contextAfter: row.contextAfter,
      sym: row.sym,
      includeOldSnippet: false,
      fileCache,
    });

    return {
      threadId: row.threadId,
      messageId: row.messageId,
      linkIndex: row.linkIndex,
      path: row.path,
      startLine: row.startLine,
      endLine: row.endLine,
      rev,
      snippetHash: row.snippetHash,
      snippet: row.snippet,
      ...(row.contextBefore !== null ? { contextBefore: row.contextBefore } : {}),
      ...(row.contextAfter !== null ? { contextAfter: row.contextAfter } : {}),
      ...(evaluated.effectiveSym !== null ? { sym: evaluated.effectiveSym } : {}),
      ...(row.nodeId !== null ? { nodeId: row.nodeId } : {}),
      status: evaluated.relocation.status,
      resolvedPath: evaluated.relocation.path,
      resolvedRange:
        evaluated.relocation.range === null
          ? null
          : [evaluated.relocation.range[0], evaluated.relocation.range[1]],
      reason: evaluated.relocation.reason,
      ...(evaluated.commitUnreachable ? { commitUnreachable: true } : {}),
      updatedAt: row.updatedAt,
    };
  });

  const getCodeRefs: ReaderService["Service"]["getCodeRefs"] = Effect.fn(
    "ReaderService.getCodeRefs",
  )(function* (input) {
    const rows = yield* readerDb.listCodeRefs(input.threadId, input.messageIds).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("ReaderService.getCodeRefs failed to read reader storage", { cause }),
      ),
      Effect.mapError(
        () =>
          new ReaderRpcError({
            code: "storage_error",
            message: "Failed to read code references from reader storage.",
          }),
      ),
    );
    if (rows.length === 0) {
      return { threadId: input.threadId, codeRefs: [] };
    }
    const workspaceRoot = yield* resolveThreadWorkspaceRoot(input.threadId);
    const fileCache = new Map<string, string | null>();
    const codeRefs = yield* Effect.forEach(rows, (row) =>
      toCodeRefFromStored(row, workspaceRoot, fileCache),
    );
    return {
      threadId: input.threadId,
      codeRefs,
    };
  });

  const resolveCodeRef: ReaderService["Service"]["resolveCodeRef"] = Effect.fn(
    "ReaderService.resolveCodeRef",
  )(function* (input) {
    yield* validateRevision(input.rev);
    const workspaceRoot = yield* resolveWorkspaceRoot(input);
    const { relPath } = yield* normalizeWorkspacePath(workspaceRoot, input.path);
    const startLine = input.startLine;
    const endLine = input.endLine ?? startLine;
    const rev: ReaderCodeRefRevision = input.rev ?? { commit: null, dirtyHash: null };
    const fileCache = new Map<string, string | null>();

    const evaluated = yield* evaluateAnchor({
      workspaceRoot,
      relPath,
      startLine,
      endLine,
      rev,
      snippetHash: input.snippetHash,
      snippet: input.snippet,
      contextBefore: input.contextBefore,
      contextAfter: input.contextAfter,
      sym: input.sym,
      includeOldSnippet: true,
      fileCache,
    });

    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const codeRef: ReaderCodeRef = {
      threadId: input.threadId ?? ADHOC_THREAD_ID,
      messageId: ADHOC_MESSAGE_ID,
      linkIndex: 0,
      path: relPath,
      startLine,
      endLine,
      rev,
      snippetHash: evaluated.effectiveSnippetHash,
      snippet: evaluated.effectiveSnippet,
      ...(evaluated.effectiveContextBefore !== null
        ? { contextBefore: evaluated.effectiveContextBefore }
        : {}),
      ...(evaluated.effectiveContextAfter !== null
        ? { contextAfter: evaluated.effectiveContextAfter }
        : {}),
      ...(evaluated.effectiveSym !== null ? { sym: evaluated.effectiveSym } : {}),
      status: evaluated.relocation.status,
      resolvedPath: evaluated.relocation.path,
      resolvedRange:
        evaluated.relocation.range === null
          ? null
          : [evaluated.relocation.range[0], evaluated.relocation.range[1]],
      reason: evaluated.relocation.reason,
      ...(evaluated.commitUnreachable ? { commitUnreachable: true } : {}),
      updatedAt,
    };

    return {
      codeRef,
      fileContent: evaluated.fileContent,
      totalLines: evaluated.totalLines,
      oldSnippet: evaluated.oldSnippet,
      language: evaluated.language,
    };
  });

  const publishThreadUpdate: ReaderService["Service"]["publishThreadUpdate"] = Effect.fn(
    "ReaderService.publishThreadUpdate",
  )(function* (threadId) {
    const result = yield* getCodeRefs({ threadId }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Failed to build reader codeRefs snapshot for broadcast.", {
          threadId,
          code: error.code,
        }).pipe(Effect.as(null)),
      ),
    );
    if (result === null) return;
    const sequence = nextSequence(threadId);
    yield* PubSub.publish(changes, {
      threadId,
      sequence,
      codeRefs: result.codeRefs,
    });
  });

  const checkAnchors: ReaderService["Service"]["checkAnchors"] = Effect.fn(
    "ReaderService.checkAnchors",
  )(function* (input) {
    const workspaceRoot = yield* resolveWorkspaceRoot(input);
    const normalizeAnchor = Effect.fnUntraced(function* (anchor: ReaderCheckAnchorInput) {
      yield* validateRevision(anchor.rev);
      const { relPath } = yield* normalizeWorkspacePath(workspaceRoot, anchor.path);
      return { anchor, relPath };
    });
    const normalizedAnchors = yield* Effect.forEach(input.anchors, normalizeAnchor);

    const fileCache = new Map<string, string | null>();
    const defaultCommit =
      input.register === true ? yield* resolveHeadCommit(processRunner, workspaceRoot) : null;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const toPersist: ReaderDatabase.ReaderStoredCodeRef[] = [];

    const checkSingleAnchor = Effect.fnUntraced(function* (
      { anchor, relPath }: { readonly anchor: ReaderCheckAnchorInput; readonly relPath: string },
      index: number,
    ): Effect.fn.Return<ReaderCheckAnchorResult> {
      const startLine = anchor.startLine;
      const endLine = anchor.endLine ?? startLine;
      const rev: ReaderCodeRefRevision = anchor.rev ?? {
        commit: defaultCommit,
        dirtyHash: null,
      };
      const evaluated = yield* evaluateAnchor({
        workspaceRoot,
        relPath,
        startLine,
        endLine,
        rev,
        snippetHash: anchor.snippetHash,
        snippet: anchor.snippet,
        contextBefore: anchor.contextBefore,
        contextAfter: anchor.contextAfter,
        sym: anchor.sym,
        includeOldSnippet: false,
        fileCache,
      });

      if (
        input.register === true &&
        input.threadId !== undefined &&
        input.messageId !== undefined
      ) {
        toPersist.push({
          threadId: input.threadId,
          messageId: input.messageId,
          linkIndex: anchor.linkIndex ?? index,
          path: relPath,
          startLine,
          endLine,
          commitSha: rev.commit,
          dirtyHash: rev.dirtyHash,
          snippetHash: evaluated.effectiveSnippetHash,
          snippet: evaluated.effectiveSnippet,
          contextBefore: evaluated.effectiveContextBefore,
          contextAfter: evaluated.effectiveContextAfter,
          sym: evaluated.effectiveSym,
          nodeId: anchor.nodeId ?? null,
          updatedAt,
        });
      }

      const resolvedRange: LineRange | null =
        evaluated.relocation.range === null
          ? null
          : [evaluated.relocation.range[0], evaluated.relocation.range[1]];

      return {
        path: relPath,
        startLine,
        endLine,
        status: evaluated.relocation.status,
        resolvedPath: evaluated.relocation.path,
        resolvedRange,
        reason: evaluated.relocation.reason,
        sym: evaluated.effectiveSym,
        nodeId: anchor.nodeId ?? null,
        snippetHash: evaluated.effectiveSnippetHash,
        snippet: evaluated.effectiveSnippet,
        ...(evaluated.commitUnreachable ? { commitUnreachable: true } : {}),
      };
    });

    const results = yield* Effect.forEach(normalizedAnchors, checkSingleAnchor);

    if (toPersist.length > 0 && input.threadId !== undefined) {
      yield* readerDb.upsertCodeRefs(toPersist).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("ReaderService.checkAnchors failed to persist anchors", { cause }),
        ),
        Effect.mapError(
          () =>
            new ReaderRpcError({
              code: "storage_error",
              message: "Failed to register anchors in reader storage.",
            }),
        ),
      );
      yield* publishThreadUpdate(input.threadId);
    }

    return { results };
  });

  const subscribeCodeRefs: ReaderService["Service"]["subscribeCodeRefs"] = Effect.fn(
    "ReaderService.subscribeCodeRefs",
  )(function* (input) {
    const subscription = yield* PubSub.subscribe(changes);
    const initial = yield* getCodeRefs({ threadId: input.threadId });
    const initialSequence = threadSequences.get(input.threadId) ?? 0;
    const latest: ReaderCodeRefsSnapshot = {
      threadId: input.threadId,
      sequence: initialSequence,
      codeRefs: initial.codeRefs,
    };
    return {
      latest,
      changes: Stream.fromSubscription(subscription).pipe(
        Stream.filter(
          (snapshot) => snapshot.threadId === input.threadId && snapshot.sequence > initialSequence,
        ),
      ),
    };
  });

  const events = yield* ReaderEvents.make(resolveThreadWorkspaceRoot, resolveCodeRef);
  const notes = yield* ReaderNotes.make({ checkAnchors, resolveCodeRef });
  const jobs = yield* makeReaderJobs(readerDb.stateDir, notes.listNotes);
  const model = yield* makeReaderModel(jobs.store);
  return ReaderService.of({
    ...jobs.handlers,
    ...notes,
    ...(yield* makeReaderPaths(resolveCodeRef)),
    ...events,
    ...model,
    ...(yield* makeCodeIntelligence(readerDb.stateDir)),
    getCodeRefs,
    resolveCodeRef,
    checkAnchors,
    subscribeCodeRefs,
    publishThreadUpdate,
  });
});

export const layer = Layer.effect(ReaderService, make).pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);
