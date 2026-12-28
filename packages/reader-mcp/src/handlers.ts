/* oxlint-disable effecttsgo/global-date, effecttsgo/crypto-random-uuid -- standalone Node MCP server without Effect runtime */
import {
  assertNodeMutationAllowed,
  checkWikiQuality,
  generateMapMarkdown,
  validateJsonPatch,
  wrapUntrustedReaderData,
  type Anchor,
  type AnchorStatus,
  type WikiPageDraft,
} from "@taskforge-reader/core";
import { ReaderWorkspace, record, revision, string } from "./workspace.ts";
import { ReaderSqliteStore } from "./sqliteStore.ts";
import type { PermissionMode } from "./tools.ts";

const size = (value: unknown) =>
  Buffer.byteLength(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(value) }] }));
const array = (input: unknown): unknown[] => {
  if (!Array.isArray(input)) throw new TypeError("Expected an array");
  return input;
};
function integer(input: unknown, min: number, max: number) {
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input < min || input > max)
    throw new TypeError("Invalid numeric limit");
  return input;
}
function flag(input: unknown) {
  if (input !== undefined && typeof input !== "boolean") throw new TypeError("Expected a boolean");
  return input === true;
}
function compact<T>(rows: T[], summary: object = {}) {
  const result = { ...summary, items: [] as T[], omitted: rows.length };
  for (const row of rows) {
    result.items.push(row);
    if (size(result) > 8000) {
      result.items.pop();
      break;
    }
    result.omitted--;
  }
  return result;
}
export interface ReaderContext {
  workspace: ReaderWorkspace;
  store: ReaderSqliteStore;
  permissionMode: PermissionMode;
  trustedRepo: boolean;
}

function model(ctx: ReaderContext, args: Record<string, unknown>) {
  const { workspace, store } = ctx;
  const includeDrafts = flag(args.includeDrafts);
  if (!ctx.trustedRepo)
    return {
      repoRoot: workspace.repoRoot,
      confirmationRequired: true,
      prompt: "Confirm repository trust before reading model content.",
    };
  const all = workspace.readNodes();
  const drafts = includeDrafts
    ? store
        .listDrafts(workspace.repoRoot)
        .filter((d) => !all.some((n) => n.id === d.id && n.status !== "draft"))
    : [];
  const nodes = [...all.filter((n) => !drafts.some((d) => d.id === n.id)), ...drafts]
    .filter(
      (n) =>
        (n.status === "confirmed" || (includeDrafts && n.status === "draft")) &&
        (!args.layer || n.layer === args.layer) &&
        (!args.nodeId || n.id === args.nodeId || n.aliases?.includes(String(args.nodeId))) &&
        (!args.query ||
          [n.title, n.summary, n.id]
            .join(" ")
            .toLowerCase()
            .includes(String(args.query).toLowerCase())),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const limit = integer(args.limit ?? 50, 1, 1000);
  const maxBytes = integer(args.maxBytes ?? 8000, 512, 8000);
  const cursor = String(args.cursor ?? "0:0");
  if (!/^\d+:\d+$/.test(cursor)) throw new Error("Invalid model cursor");
  let [index, offset] = cursor.split(":").map(Number) as [number, number];
  if (!Number.isSafeInteger(index) || index > nodes.length || !Number.isSafeInteger(offset))
    throw new Error("Invalid model cursor");
  const result = {
    items: [] as { id: string; status: string; content: string }[],
    nextCursor: null as string | null,
    map: undefined as string | undefined,
  };
  while (index < nodes.length && result.items.length < limit) {
    const n = nodes[index]!;
    const prose = JSON.stringify({
      title: n.title,
      summary: n.summary,
      layer: n.layer,
      ...(Boolean(args.nodeId) && { body: n.body, anchors: n.anchors }),
    });
    if (offset > prose.length) throw new Error("Invalid model cursor");
    const item = { id: n.id, status: n.status, content: "" };
    result.items.push(item);
    let low = 0,
      high = Math.min(maxBytes, prose.length - offset);
    while (low < high) {
      const length = Math.ceil((low + high) / 2);
      item.content = wrapUntrustedReaderData("model", prose.slice(offset, offset + length));
      result.nextCursor =
        offset + length === prose.length
          ? index + 1 === nodes.length
            ? null
            : index + 1 + ":0"
          : index + ":" + String(offset + length);
      if (size(result) <= maxBytes) low = length;
      else high = length - 1;
    }
    if (!low) {
      result.items.pop();
      if (!result.items.length) throw new Error("Model metadata exceeds byte budget");
      break;
    }
    item.content = wrapUntrustedReaderData("model", prose.slice(offset, offset + low));
    offset += low;
    if (offset !== prose.length) break;
    index++;
    offset = 0;
  }
  result.nextCursor = index < nodes.length ? index + ":" + offset : null;
  if (!args.nodeId && !args.query && !args.layer && cursor === "0:0") {
    result.map = generateMapMarkdown({
      nodes: nodes
        .filter((n) => n.status === "confirmed")
        .map((n) => ({ ...n, anchors: n.anchors ?? [] })),
      maxTokens: Math.min(2000, maxBytes - size(result)),
    });
    if (!result.map || size(result) > maxBytes) result.map = undefined;
  }
  return result;
}

export function callReaderTool(
  ctx: ReaderContext,
  name: string,
  args: Record<string, unknown> = {},
): unknown {
  const { workspace, store } = ctx,
    root = workspace.repoRoot;
  function requireWrite() {
    if (ctx.permissionMode !== "workspace-write" && ctx.permissionMode !== "full-access")
      throw new Error("Write permission required");
  }
  function anchor(input: unknown): { anchor: Anchor; status: AnchorStatus } {
    if (!record(input)) throw new TypeError("Invalid anchor");
    if (input.rev !== undefined) revision(record(input.rev) ? input.rev.commit : input.rev);
    if (input.path !== undefined) workspace.checkedPath(input.path);
    if (input.type === "doc") {
      const content = workspace.readFile(input.path);
      const section = string(input.section);
      return {
        anchor: { type: "doc", path: string(input.path), section },
        status: content
          ?.split(/\r?\n/)
          .some(
            (line) => /^#{1,6}\s+/.test(line) && line.replace(/^#{1,6}\s+/, "").trim() === section,
          )
          ? "exact"
          : "lost",
      };
    }
    if (input.type === "external")
      return { anchor: { type: "external", url: string(input.url) }, status: "lost" };
    if (input.type !== undefined && input.type !== "code")
      throw new TypeError("Unknown anchor type");
    const checked = workspace.resolve(input);
    return {
      anchor: { ...checked.anchor, status: checked.resolution.status },
      status: checked.resolution.status,
    };
  }
  switch (name) {
    case "reader_get_model":
      return model(ctx, args);
    case "reader_check_anchors": {
      const register = flag(args.register);
      if (register) requireWrite();
      const checked = array(args.anchors).map((a) => workspace.resolve(a));
      if (register)
        store.transaction(() => {
          for (const c of checked)
            store.registerAnchor(root, c.anchor, c.commit, c.resolution.status);
        });
      return compact(
        checked.map((c) => ({ path: c.anchor.path, ...c.resolution })),
        { registered: register },
      );
    }
    case "reader_propose_update": {
      requireWrite();
      if (!validateJsonPatch(args.patch) || !record(args.proposedBy))
        throw new TypeError("Invalid proposal");
      const p = args.proposedBy;
      const proposedBy = {
        thread: string(p.thread),
        model: string(p.model),
        branch: string(p.branch),
        rev: revision(p.rev),
      };
      const target = args.targetNodeId === undefined ? null : string(args.targetNodeId);
      const existing = target
        ? workspace.readNodes().find((n) => n.id === target || n.aliases?.includes(target))
        : null;
      const id = crypto.randomUUID();
      store.addProposal(root, {
        id,
        ...(target && { targetNodeId: target }),
        patch: args.patch,
        rationale: string(args.rationale),
        evidence: array(args.evidence).map((a) => anchor(a).anchor),
        proposedBy,
        createdAt: new Date().toISOString(),
      });
      return { proposalId: id, status: "pending", targetNodeStatus: existing?.status ?? null };
    }
    case "reader_get_job": {
      const project = args.projectId === undefined ? undefined : string(args.projectId);
      const saved = args.jobId === undefined ? undefined : store.getJob(string(args.jobId));
      const snapshot =
        args.jobId === undefined
          ? store.listJobs(project, root)[0]
          : saved?.repoRoot === root && (!project || saved.snapshot.projectId === project)
            ? saved.snapshot
            : undefined;
      if (snapshot && size(snapshot) > 8000)
        return {
          ...snapshot,
          currentStep: "",
          stages: snapshot.stages.map((s) => ({
            ...s,
            detail: s.detail?.slice(0, 48) ?? null,
            error: s.error?.slice(0, 48) ?? null,
          })),
          truncated: true,
        };
      return snapshot ?? null;
    }
    case "reader_submit_wiki_draft": {
      requireWrite();
      const existing = workspace.readNodes();
      const resolutions: Record<string, AnchorStatus[]> = Object.create(null);
      const pages = array(args.pages).map((raw) => {
        if (!record(raw) || raw.status !== "draft" || typeof raw.body !== "string")
          throw new TypeError("Expected a draft page with a Markdown body");
        const id = string(raw.id),
          aliases = array(raw.aliases).map(string);
        const names = [id, ...aliases];
        if ("audit" in raw) throw new TypeError("不能覆盖待复核草稿或提交自定义审校结果。");
        if (Object.hasOwn(resolutions, id)) throw new Error("Duplicate draft id");
        if (
          existing.some(
            (n) =>
              [n.id, ...(n.aliases ?? [])].some((key) => names.includes(key)) &&
              !assertNodeMutationAllowed(n.status, "draft", "ai").ok,
          )
        )
          throw new Error("Cannot overwrite a protected node");
        if (raw.relevantFiles !== undefined)
          for (const file of array(raw.relevantFiles)) workspace.checkedPath(file);
        if (record(raw.provenance) && record(raw.provenance.atRevision))
          revision(raw.provenance.atRevision.commit);
        const checked = array(raw.anchors).map(anchor);
        resolutions[id] = checked.map((c) => c.status);
        return {
          ...raw,
          id,
          aliases,
          anchors: checked.map((c) => c.anchor),
        } as unknown as WikiPageDraft;
      });
      if (!pages.length) throw new Error("Expected at least one draft");
      if (args.glossary !== undefined && !record(args.glossary))
        throw new Error("Invalid glossary");
      const report = checkWikiQuality(pages, {
        resolutions,
        glossary: Object.keys(args.glossary ?? {}),
        modules: array(args.moduleIds ?? []).map(string),
        codeIdentifiers: array(args.knownSymbols ?? []).map(string),
      });
      const revisions = store.transaction(() => {
        const blocked = new Set(
          store
            .listDrafts(root)
            .filter((p) => p.audit?.issues.length)
            .map((p) => p.id),
        );
        return pages.map((page) => {
          if ([page.id, ...(page.aliases ?? [])].some((name) => blocked.has(name)))
            throw new TypeError("不能覆盖待复核草稿。");
          const violations = report.violations.filter((v) => !v.pageId || v.pageId === page.id);
          return store.saveDraft(root, page, {
            violations,
            passed: !violations.length,
            rules: report.rules.map((r) => ({
              ...r,
              passed: !violations.some((v) => v.rule === r.rule),
            })),
          });
        });
      });
      return compact(
        report.violations.map((v) => ({ ...v, message: v.message.slice(0, 300) })),
        {
          passed: report.passed,
          needsManualAttention: revisions.some((r) => r.needsManualAttention),
          pages: revisions.slice(0, 8).map((r) => ({ ...r, nodeId: r.nodeId.slice(0, 80) })),
          totalPages: pages.length,
        },
      );
    }
    default:
      throw new TypeError("Unknown Reader tool");
  }
}
