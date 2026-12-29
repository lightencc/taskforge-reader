import {
  deriveNodeStatus,
  generateMapMarkdown,
  extractLines,
  hashNormalizedSnippet,
  parseReaderYaml,
  resolveCodeAnchor,
  validateRepoRelativePath,
  type Anchor,
  type ReaderNode,
} from "@taskforge-reader/core";
import type { ReaderSqliteStore } from "@taskforge-reader/mcp";
import { computeSnippetHash, extractSymbols } from "@taskforge/reader-relocation";
import {
  type ReaderModel,
  type ReaderModelEvidence,
  type ReaderModelInput,
  ReaderModelNode,
  type ReaderModelNodeInput,
  type ReaderModelReviewInput,
  type ReaderModelRow,
  ReaderRpcError,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { stringify } from "yaml";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { findRenamedPaths, resolveHeadCommit, resolveRevisionCommit, runGit } from "./readerGit.ts";
import {
  type Entry,
  flowSteps,
  groupRows,
  makeModelFiles,
  modelError,
  record,
} from "./readerModelFiles.ts";

import { makeAtlas, type AtlasMethods } from "./ReaderAtlas.ts";

export interface ReaderModelMethods extends AtlasMethods {
  getModel: (input: ReaderModelInput) => Effect.Effect<ReaderModel, ReaderRpcError>;
  getModelNode: (input: ReaderModelNodeInput) => Effect.Effect<ReaderModelNode, ReaderRpcError>;
  reviewModelNode: (input: ReaderModelReviewInput) => Effect.Effect<void, ReaderRpcError>;
}

const unavailable = () =>
  new ReaderRpcError({
    code: "workspace_not_found",
    message: "The thread does not belong to this project.",
  });
const stale = () => modelError("The model or its evidence has changed. Reload before reviewing.");
const isReaderError = Schema.is(ReaderRpcError);
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const mapFailure = (cause: unknown) =>
  isReaderError(cause) ? cause : modelError("Unable to access the Reader model.");
const isAnchor = Schema.is(ReaderModelNode.fields.evidence.value.fields.anchor);

function rowFor({ node, source }: Entry, evidence: readonly ReaderModelEvidence[]): ReaderModelRow {
  const preview =
    typeof node.body === "string"
      ? node.body
      : record(node.body)
        ? Object.values(node.body)
            .filter((v) => typeof v === "string")
            .join(" · ")
        : "";
  return {
    id: node.id,
    aliases: node.aliases,
    kind: node.kind,
    title: node.title,
    summary: node.summary.slice(0, 500),
    ...(node.wikiOrder !== undefined && { wikiOrder: node.wikiOrder }),
    ...(node.parentId ? { parentId: node.parentId } : {}),
    preview: preview.slice(0, 180),
    ...(node.status === "draft" &&
      node.audit && { auditStatus: node.audit.issues.length ? "blocked" : "ready" }),
    steps:
      node.kind === "flow" && node.call
        ? [node.call.action]
        : flowSteps(node).map((step) => String(step.action ?? "").slice(0, 120)),
    status: source
      ? "source"
      : deriveNodeStatus(
          node.status,
          evidence.map((e) => e.status),
        ),
  };
}

export const makeReaderModel = Effect.fn("ReaderService.makeModel")(function* (
  drafts: ReaderSqliteStore | undefined,
) {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const files = yield* makeModelFiles;
  const load = Effect.fnUntraced(function* (root: string) {
    const pages = yield* Effect.try({
      try: () => drafts?.listDrafts(root) ?? [],
      catch: mapFailure,
    });
    return yield* files.load(root, pages, drafts);
  });
  const snapshots = new Map<
    string,
    { root: string; head: string | null; entries: Map<string, Entry> }
  >();

  const workspace = Effect.fnUntraced(function* (input: ReaderModelInput) {
    const shell = input.threadId
      ? yield* threads.getThreadShell(input.threadId).pipe(Effect.mapError(unavailable))
      : null;
    if (
      input.threadId &&
      (!shell || shell.deletedAt != null || shell.projectId !== input.projectId)
    )
      return yield* unavailable();
    const project = yield* projects.getById(input.projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) return yield* unavailable();
    const root = yield* fs
      .realPath(shell?.worktreePath ?? project.value.workspaceRoot)
      .pipe(Effect.mapError(unavailable));
    return { root, project: project.value.title };
  });

  // Share source reads and revision probes only within one request, never across a review boundary.
  function assess(root: string, head: string | null) {
    const revisions = new Map<string, boolean>();
    const sources = new Map<string, string | null>();
    const source = Effect.fnUntraced(function* (name: string) {
      if (!sources.has(name))
        sources.set(name, yield* files.read(root, name).pipe(Effect.orElseSucceed(() => null)));
      return sources.get(name) ?? null;
    });
    const check = Effect.fnUntraced(function* (
      anchor: Anchor,
    ): Effect.fn.Return<ReaderModelEvidence> {
      if (anchor.type === "external")
        return { anchor, status: /^https?:\/\/[^/]+/.test(anchor.url) ? "exact" : "lost" };
      let name = anchor.path;
      let content = yield* source(name);
      if (anchor.type === "doc") {
        const found =
          content !== null &&
          (!anchor.section ||
            content
              .split(/\r?\n/)
              .some(
                (line) =>
                  /^#{1,6}\s/.test(line) &&
                  line.replace(/^#{1,6}\s+|\s+#+$/g, "").trim() === anchor.section,
              ));
        return { anchor, status: found ? "exact" : "lost" };
      }
      const { commit } = anchor.rev;
      if (!revisions.has(commit))
        revisions.set(
          commit,
          commit === head || (yield* resolveRevisionCommit(runner, root, commit)) !== null,
        );
      const reachable = revisions.get(commit) === true;
      if (content === null && reachable) {
        const paths = yield* findRenamedPaths(runner, root, commit, name);
        if (paths.length === 1) {
          name = paths[0]!;
          content = yield* source(name);
        }
      }
      const result = resolveCodeAnchor(anchor, {
        content,
        resolvedPath: name,
        revisionReachable: reachable,
        symbols: content && anchor.sym ? extractSymbols(content, name) : [],
      });
      const range = result.resolvedRange;
      return {
        anchor,
        status: result.status,
        ...(!reachable ? { unreachable: true } : {}),
        ...(range && content !== null
          ? {
              resolvedPath: name,
              resolvedRange: range,
              current: extractLines(content, ...range) ?? "",
            }
          : {}),
      };
    });
    return Effect.fnUntraced(function* (node: ReaderNode) {
      const evidence = yield* Effect.forEach(node.anchors, check);
      for (const [step, item] of flowSteps(node).entries()) {
        if (!Array.isArray(item.anchors)) continue;
        for (const anchor of item.anchors) {
          if (
            !isAnchor(anchor) ||
            (anchor.type !== "external" && !validateRepoRelativePath(anchor.path).ok)
          )
            return yield* modelError("Invalid flow evidence.");
          evidence.push({ ...(yield* check(anchor)), step });
        }
      }
      return evidence;
    });
  }

  const describe = Effect.fnUntraced(function* (root: string, entry: Entry, head: string | null) {
    const evidence = yield* assess(root, head)(entry.node);
    const version = computeSnippetHash(yield* encode([entry, head, evidence]));
    const { node } = entry;
    const issues =
      node.status === "draft" && drafts
        ? yield* Effect.try({ try: () => drafts.draftViolations(root, node.id), catch: mapFailure })
        : [];
    const currentIssues = issues.filter((issue) => {
      if (issue.rule !== "Q3" || issue.pageId !== node.id) return true;
      const match = /^Unresolved citation (\d+)$/.exec(issue.message);
      if (!match) return true;
      const item = evidence[Number(match[1]) - 1];
      return (
        !item || item.step !== undefined || (item.status !== "exact" && item.status !== "moved")
      );
    });
    const qualityIssues = Array.from(
      new Set(
        currentIssues.map(
          (v) =>
            (
              {
                "Missing overview": "目录缺少仓库总览",
                "Missing layer L1": "目录缺少项目目标或约束说明",
                "Missing layer L2": "目录缺少架构说明",
                "Missing layer L3": "目录缺少有调用证据的流程",
                "Missing layer L4": "目录缺少有源码依据的数据结构或状态说明",
                "Missing section intent": "目录缺少项目目标或约束说明",
                "Missing section architecture": "目录缺少架构说明",
                "Missing section flow": "目录缺少有调用证据的流程",
                "Missing section tour": "目录缺少阅读导览",
              } as Record<string, string>
            )[v.message] ??
            {
              Q1: "页面标题、来源或层级信息需要核对",
              Q2: "部分说明缺少出处",
              Q3: "部分引用无法核实",
              Q5: "页面间的链接不完整",
              Q6_auto: "图表标注不完整",
              Q7: "正文重复或缺少内容",
              Q8: "正文篇幅未达到建议范围",
              Q10_auto: "语言或标识符需核对",
            }[v.rule],
        ),
      ),
    );
    for (const issue of node.audit?.issues ?? []) {
      qualityIssues.push(
        (issue.scope === "book" ? "全书一致性 · " : "分组证据 · ") +
          issue.key +
          " · " +
          issue.reason,
      );
    }
    const detail: ReaderModelNode = {
      ...(node.kind === "flow" && node.call ? { call: node.call } : {}),
      ...(node.provenance.author === "ai" ||
      node.provenance.author === "analyzer" ||
      node.provenance.author === "human"
        ? { generator: node.provenance.author }
        : {}),
      ...(qualityIssues.length ? { qualityIssues } : {}),
      ...rowFor(entry, evidence),
      summary: node.summary,
      version,
      body: node.body,
      refs: [...new Set(Object.values(node.refs).flat())],
      relevantFiles: node.relevantFiles?.filter((f) => validateRepoRelativePath(f).ok) ?? [],
      ...(node.provenance.confirmedBy ? { confirmedBy: node.provenance.confirmedBy } : {}),
      ...(node.provenance.confirmedAt ? { confirmedAt: node.provenance.confirmedAt } : {}),
      ...(entry.source ? {} : { revision: node.provenance.atRevision }),
      evidence,
    };
    return { detail, head };
  });

  const getModel = Effect.fn("ReaderService.getModel")(function* (input: ReaderModelInput) {
    const { root, project } = yield* workspace(input);
    const { entries, corrections: _, ...graph } = yield* load(root);
    const head = yield* resolveHeadCommit(runner, root);
    const branch = yield* runGit(runner, root, ["symbolic-ref", "--short", "-q", "HEAD"]);
    const evaluate = assess(root, head);
    const nodes = yield* Effect.forEach(
      entries.values(),
      Effect.fnUntraced(function* (entry) {
        return rowFor(
          entry,
          entry.source || entry.node.status === "draft" ? [] : yield* evaluate(entry.node),
        );
      }),
    );
    nodes.sort((a, b) => (a.wikiOrder ?? Infinity) - (b.wikiOrder ?? Infinity));
    const snapshot = yield* random.uuidV4();
    if (snapshots.size >= 8) snapshots.delete(snapshots.keys().next().value!);
    snapshots.set(snapshot, { root, head, entries });
    return {
      project,
      branch: branch.stdout.trim() || head?.slice(0, 8) || "",
      snapshot,
      nodes,
      ...graph,
    };
  }, Effect.mapError(mapFailure));

  const getModelNode = Effect.fn("ReaderService.getModelNode")(function* (
    input: ReaderModelNodeInput,
  ) {
    const { root } = yield* workspace(input);
    const cache = snapshots.get(input.snapshot);
    const { entries, head } =
      cache?.root === root
        ? cache
        : {
            entries: (yield* load(root)).entries,
            head: yield* resolveHeadCommit(runner, root),
          };
    const entry = entries.get(input.nodeId);
    if (!entry) return yield* stale();
    return (yield* describe(root, entry, head)).detail;
  }, Effect.mapError(mapFailure));

  const reviewModelNode = Effect.fn("ReaderService.reviewModelNode")(
    function* (input: ReaderModelReviewInput) {
      const { root } = yield* workspace(input);
      yield* files.lock(root);
      const { entries, corrections } = yield* load(root);
      const entry = entries.get(input.nodeId);
      if (!entry || entry.source) return yield* stale();
      const { node } = entry;
      const { detail, head } = yield* describe(root, entry, yield* resolveHeadCommit(runner, root));
      if (input.version !== detail.version) return yield* stale();
      const { action } = input;
      if (node.audit?.issues.length && action !== "reject")
        return yield* modelError("这份草稿仍有审校问题。请先在生成结果中申请定向重审。");
      const draft = detail.status === "draft";
      const needsReview = detail.status === "needs-review" || detail.status === "stale";
      const editing = action === "edit";
      const amending = action === "amend";
      const rejecting = action === "reject";
      const disputing = action === "dispute";
      if (!(
        (amending && (draft || needsReview || detail.status === "confirmed")) ||
        (draft && (action === "confirm" || rejecting || editing)) ||
        (needsReview && (action === "refresh" || editing || disputing)) ||
        (detail.status === "confirmed" && disputing)
      ))
        return yield* stale();
      const confirming = action === "confirm" || action === "refresh" || (editing && needsReview);
      if (
        editing &&
        (!input.summary?.trim() || (input.body !== undefined && typeof node.body !== "string"))
      )
        return yield* modelError("Enter a valid claim.");
      if (
        confirming &&
        (!head ||
          !detail.evidence.length ||
          detail.evidence.some((e) => e.status === "lost" || (draft && e.status === "changed")))
      ) {
        return yield* modelError("Confirmation requires current, resolvable evidence.");
      }
      const name = yield* runGit(runner, root, ["config", "user.name"]);
      const email = yield* runGit(runner, root, ["config", "user.email"]);
      if (!name.ok || !email.ok)
        return yield* modelError("Configure a Git identity before reviewing.");
      const author = name.stdout.trim() + " <" + email.stdout.trim() + ">";
      const createdAt = DateTime.formatIso(yield* DateTime.now);
      const next: ReaderNode = {
        ...node,
        body: structuredClone(node.body),
        status: amending
          ? node.status
          : disputing
            ? "disputed"
            : confirming
              ? "confirmed"
              : "draft",
        ...(editing
          ? {
              summary: input.summary!.trim(),
              ...(input.body !== undefined ? { body: input.body } : {}),
            }
          : {}),
      };
      delete next.audit;
      if (amending) {
        const selected = input.evidence;
        if (!selected) {
          if (!input.summary?.trim()) return yield* modelError("Enter a valid claim.");
          next.summary = input.summary.trim();
        } else {
          if (
            !head ||
            selected.kind !== "code" ||
            !validateRepoRelativePath(selected.path).ok ||
            selected.diff ||
            input.summary !== undefined
          )
            return yield* stale();
          const { path, range, snippet } = selected;
          const content = yield* files.read(root, path);
          if (!content || range[1] < range[0] || snippet !== extractLines(content, ...range))
            return yield* stale();
          const dirty = yield* runGit(runner, root, [
            "--literal-pathspecs",
            "status",
            "--porcelain",
            "--",
            path,
          ]);
          if (!dirty.ok) return yield* stale();
          const anchor: Anchor = {
            type: "code",
            path,
            range,
            snippet: snippet.slice(0, 4096),
            rev: {
              commit: head,
              dirtyHash: dirty.stdout ? computeSnippetHash(content).slice(7) : null,
            },
            snippetHash: hashNormalizedSnippet(snippet, path.split(".").at(-1)),
          };
          if (
            node.anchors.some(
              (a) =>
                a.type === "code" &&
                a.path === path &&
                a.range[0] === range[0] &&
                a.range[1] === range[1] &&
                a.snippetHash === anchor.snippetHash,
            )
          )
            return yield* modelError("This evidence is already attached.");
          next.anchors = [...node.anchors, anchor];
        }
      }
      if (confirming && head) {
        const refreshed: Anchor[] = [];
        for (const e of detail.evidence) {
          if (e.anchor.type !== "code") {
            refreshed.push(e.anchor);
            continue;
          }
          const path = e.resolvedPath!;
          const content = yield* files.read(root, path);
          if (content === null || extractLines(content, ...e.resolvedRange!) !== e.current)
            return yield* stale();
          const dirty = yield* runGit(runner, root, [
            "--literal-pathspecs",
            "status",
            "--porcelain",
            "--",
            path,
          ]);
          if (!dirty.ok) return yield* stale();
          const rev = {
            commit: head,
            dirtyHash: dirty.stdout ? computeSnippetHash(content).slice(7) : null,
          };
          refreshed.push({
            ...e.anchor,
            range: e.resolvedRange!,
            path,
            rev,
            snippet: e.current!.slice(0, 4096),
            snippetHash: hashNormalizedSnippet(e.current!, path.split(".").at(-1)),
          });
        }
        next.anchors = refreshed.slice(0, node.anchors.length);
        for (const [index, step] of flowSteps(next).entries()) {
          if (Array.isArray(step.anchors))
            step.anchors = refreshed.filter((_, i) => detail.evidence[i]!.step === index);
        }
        next.provenance = {
          ...node.provenance,
          confirmedBy: author,
          confirmedAt: createdAt,
          atRevision: { commit: head, dirtyHash: null },
        };
      }
      const id = yield* random.uuidV4();
      const audit = {
        id,
        nodeId: node.id,
        author,
        createdAt,
        action,
        editCount: Number(editing || amending),
        patch: [rejecting ? { op: "remove", path: "" } : { op: "replace", path: "", value: next }],
      };
      const auditLine = yield* encode(audit);
      const log = (corrections ?? "").trimEnd();
      const fromCache = entry.file === ".cache/facts.json";
      const file = fromCache
        ? node.kind === "invariant"
          ? "intent/invariants.yaml"
          : "pages/" + node.id + ".yaml"
        : entry.file;
      if (fromCache && !/^[\w.-]+$/.test(node.id)) return yield* stale();
      const original = yield* files.readModelFile(root, file);
      const data = yield* Effect.try({
        try: () => (original === null ? null : parseReaderYaml(original)),
        catch: mapFailure,
      });
      const group = groupRows(data);
      if (fromCache && original !== null && file !== "intent/invariants.yaml")
        return yield* stale();
      if (!fromCache && !group.some((r) => JSON.stringify(r) === JSON.stringify(node)))
        return yield* stale();
      if (
        rejecting &&
        Array.from(entries.values()).some(
          (e) =>
            e.node.id !== node.id &&
            [e.node.parentId, ...Object.values(e.node.refs).flat()].includes(node.id),
        )
      )
        return yield* modelError("Remove references to this draft before rejecting it.");
      const rows = group.flatMap((r) => {
        if (r === null) return [];
        if (record(r) && r.id === node.id) return rejecting ? [] : [next];
        return [r];
      });
      if (fromCache && !rejecting) rows.push(next);
      const output =
        Array.isArray(data) || file === "intent/invariants.yaml"
          ? rows
          : record(data) && Array.isArray(data.nodes)
            ? { ...data, nodes: rows }
            : rows[0];
      const writePage = !(rejecting && fromCache);
      const updated = yield* Effect.try({
        try: () =>
          output === undefined ? null : stringify(output, { aliasDuplicateObjects: false }),
        catch: mapFailure,
      });
      if (
        (yield* files.readModelFile(root, "corrections.jsonl")) !== corrections ||
        (yield* files.readModelFile(root, file)) !== original
      )
        return yield* stale();
      yield* Effect.uninterruptible(
        Effect.gen(function* () {
          if (writePage) yield* files.replace(root, file, updated);
          yield* files
            .replace(root, "corrections.jsonl", log + (log ? "\n" : "") + auditLine + "\n")
            .pipe(
              Effect.onError(() =>
                writePage ? files.replace(root, file, original).pipe(Effect.orDie) : Effect.void,
              ),
            );
        }),
      );
      if (fromCache && drafts) {
        yield* Effect.try({ try: () => drafts.deleteDraft(root, node.id), catch: mapFailure });
      }
      if (confirming || disputing || amending) {
        const nodes = Array.from(entries.values(), (item) =>
          item.node.id === node.id ? next : item.node,
        );
        const map = generateMapMarkdown({
          nodes,
          maxTokens: 4000,
          anchorStatuses: { [node.id]: detail.evidence.map((e) => e.status) },
        });
        yield* Effect.gen(function* () {
          if ((yield* files.readModelFile(root, ".cache/.gitignore")) === null) {
            yield* files.replace(root, ".cache/.gitignore", "*\n");
          }
          yield* files.replace(root, ".cache/MAP.md", map);
        }).pipe(Effect.ignore);
      }
      for (const [key, snapshot] of snapshots) if (snapshot.root === root) snapshots.delete(key);
    },
    Effect.scoped,
    Effect.mapError(mapFailure),
  );

  return {
    getModel,
    getModelNode,
    reviewModelNode,
    ...(yield* makeAtlas(workspace)),
  } satisfies ReaderModelMethods;
}, Effect.provide(SecureRandom.layerWebCrypto));
