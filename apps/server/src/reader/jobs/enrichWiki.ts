// oxlint-disable effecttsgo/node-builtin-import -- isolated CLI worker, outside the server Effect runtime.
import * as NodeCrypto from "node:crypto";
import type {
  AnchorRevision,
  ReaderNode,
  WikiJobModel,
  WikiModelTier,
  WikiPageDraft,
} from "@taskforge-reader/core";
import { checkWikiQuality } from "@taskforge-reader/core";
import * as Schema from "effect/Schema";
import {
  ArticleRenderError,
  formatArticleValidationError,
  renderArticle,
  validatePlan,
} from "./wikiArticle.ts";
import { gatherEvidence, safeWikiText, type evidenceCatalog } from "./wikiEvidence.ts";
import {
  wikiRequest,
  wikiSchemas,
  type Article,
  type Topic,
  type WikiPlan,
  type WriteWiki,
} from "./wikiWriting.ts";

export const decodePlan = Schema.decodeUnknownSync(wikiSchemas.plan);
const decodeArticle = Schema.decodeUnknownSync(wikiSchemas.article);
const isRenderError = Schema.is(ArticleRenderError);
const parseAudit = Schema.decodeUnknownSync(wikiSchemas.audit, { onExcessProperty: "error" });
function decodeAudit(value: unknown) {
  try {
    const result = parseAudit(value);
    if (result.issues.every((i) => i.reason.trim() && i.key.trim())) return result;
  } catch {
    // Only structured documentary findings can enter the review queue.
  }
  throw new WikiFailure("validation:audit");
}
type CheckpointIssue =
  | "missing-checkpoint"
  | "version-mismatch"
  | "input-mismatch"
  | "checkpoint-content";

export type WikiDiagnostic =
  | {
      checkpoint: string;
      version: number;
      inputFingerprint: string;
      requestFingerprint: string;
      attempt: number;
      reason: string;
      renderIssue?: ArticleRenderError["issue"];
      error?: "validation:audit";
    }
  | {
      checkpoint: string;
      version: number;
      inputFingerprint: string;
      savedFingerprint?: string;
      savedVersion?: number;
      reason: CheckpointIssue;
    };

type Catalog = ReturnType<typeof evidenceCatalog>;
type AuditResult = typeof wikiSchemas.audit.Type;

export const WIKI_CHECKPOINT_VERSION = 2 as const;
export const DEFAULT_WIKI_CONCURRENCY = 12 as const;
export const MAX_WIKI_CONCURRENCY = 16 as const;

export type WikiProgressPhase = "writing" | "book-audit" | "group-audit" | "revising";

export interface WikiProgressEvent {
  phase: WikiProgressPhase;
  done: number;
  total: number;
  round?: number;
  percent: number;
}

export interface VersionedCheckpoint<T> {
  version: 1 | typeof WIKI_CHECKPOINT_VERSION;
  fingerprint: string;
  value: T;
}

export class WikiFailure {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

export const wikiDecodeFailure = Symbol("invalid-structured-output");
const siblingAborted = Symbol("sibling-aborted");

function replyIssue(value: unknown) {
  if (value === wikiDecodeFailure) return "invalid-structured-output";
  return value == null ? "empty-result" : "schema";
}

function fingerprintOf(payload: unknown): string {
  return NodeCrypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function validCheckpoint<T>(
  saved: VersionedCheckpoint<T> | undefined,
  fingerprint: string,
  version: number,
): saved is VersionedCheckpoint<T> {
  return (
    typeof saved === "object" &&
    saved !== null &&
    saved.version === version &&
    saved.fingerprint === fingerprint
  );
}

export async function planWiki(catalog: Catalog, previous: WikiPlan | undefined, write: WriteWiki) {
  let correction = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await write(
      wikiRequest("plan", "complex", {
        ...catalog.index,
        previous: previous?.pages.map(({ key, title, parent }) => ({ key, title, parent })) ?? [],
        correction,
      }),
    );
    try {
      return validatePlan(decodePlan(result), catalog.paths, { requireArchitecture: true });
    } catch (error) {
      correction = error instanceof Error ? error.message.slice(0, 360) : "请检查目录";
    }
  }
  throw new WikiFailure("validation:plan");
}

function validAttemptCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 3;
}

export type Checkpoint = { page: WikiPageDraft; article: Article; attempts?: number };

function sample(article: Article) {
  const facts = article.sections.flatMap((section) => {
    const diagram = section.diagram;
    const table = section.table;
    return [
      ...section.paragraphs.flat(),
      ...section.steps,
      ...(table?.rows.map((row) => ({
        text: row.cells.map((cell, i) => table.headers[i] + " " + cell).join("，"),
        sources: row.sources,
      })) ?? []),
      ...(diagram?.edges.map((edge, index) => ({
        text:
          diagram.nodes[edge.from - 1] +
          (edge.style === "dashed" ? " ⇢ " : " → ") +
          diagram.nodes[edge.to - 1] +
          " " +
          edge.label,
        sources: edge.sources,
        context: {
          title: diagram.title,
          legend: diagram.legend,
          precedingStep: diagram.type === "sequence" ? diagram.edges[index - 1] : undefined,
          nodes: diagram.nodes,
        },
      })) ?? []),
    ];
  });
  const size = Math.min(5, facts.length);
  return Array.from(
    { length: size },
    (_, i) => facts[Math.floor(((i + 0.5) * facts.length) / size)]!,
  );
}

function auditPercent(
  phase: "book-audit" | "group-audit" | "revising",
  round: number,
  done: number,
  total: number,
): number {
  const ratio = total > 0 ? done / total : 1;
  if (round === 0) {
    if (phase === "book-audit") return done > 0 ? 65 : 60;
    if (phase === "group-audit") return 65 + Math.floor(25 * ratio);
    return 90 + Math.floor(4 * ratio);
  }
  if (round === 1) {
    if (phase === "book-audit") return 94;
    if (phase === "group-audit") return 94 + Math.floor(2 * ratio);
    return 96 + Math.floor(1 * ratio);
  }
  if (phase === "book-audit") return 97;
  if (phase === "group-audit") return 97 + Math.floor(2 * ratio);
  return 99;
}

export type RevisionResume = {
  round: number;
  done: number;
  total: number;
  failedPage?: string;
  renderIssue?: string;
};
const renderRepairs = {
  text: "每个标题、摘要、事实和表格单元格都使用非空单行纯文本，删除换行、链接、脚注和 Markdown 标题。",
  table: "重新逐行比对表头与单元格数量，每行严格等列且非空；不适合表格的事实改写为有依据的段落。",
  source: "逐项对照本次来源列表，从 1 开始编号。每条事实和连线都要有存在的来源，删除无依据的断言。",
  diagram: "按节点顺序从 1 重新编号，核对每条边的起终点与依据、分组唯一性，保留总览必需的架构图。",
  code: "只保留有依据的短代码段，去掉围栏和凭据；无法安全展示时改用有依据的正文。",
  body: "补写非空正文段落，直接解释机制与可观察结果，每条事实绑定有效来源。",
  related: "关联页面只使用目录内已存在的键，逐项核对关联理由，去除无效条目。",
} satisfies Record<ArticleRenderError["issue"], string>;

interface WikiInput {
  plan: WikiPlan;
  catalog: Catalog;
  rev: AnchorRevision;
  dirty: Record<string, string>;
  model: string;
  models?: Record<WikiModelTier, WikiJobModel>;
  previous: readonly ReaderNode[];
  protectedIds?: ReadonlySet<string>;
  reuse?: (
    key: string,
    prepared: ReturnType<ReturnType<typeof preparePages>["topicInputs"]>,
  ) => Checkpoint | undefined;
  targets: Set<string>;
  jobId?: string;
  legacy?: boolean;
  resumeRevision?: RevisionResume;
  readFailure?: (checkpoint: string) => WikiDiagnostic | undefined;
  reserveRepair?: (checkpoint: string, fingerprint: string) => void;
  cacheOnly?: boolean;
  recheck?: readonly string[];
  concurrency?: number;
  startRecheck?: (keys: string[]) => void;
  write: WriteWiki;
  readCheckpoint: <T>(key: string) => VersionedCheckpoint<T> | undefined;
  writeCheckpoint: <T>(key: string, value: VersionedCheckpoint<T>) => void;
  progress: (event: WikiProgressEvent) => void;
  diagnostic?: (value: WikiDiagnostic) => void;
}

type PageInputs = Pick<
  WikiInput,
  "plan" | "catalog" | "rev" | "dirty" | "model" | "models" | "jobId" | "legacy"
>;
function sameWikiModel(a: WikiJobModel, b: WikiJobModel) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function preparePages(input: PageInputs, completed: Map<string, ReaderNode>) {
  const { plan, catalog, rev, dirty } = input;
  const models = input.models;
  const tiered = Boolean(
    models &&
    (!sameWikiModel(models.simple, models.standard) ||
      !sameWikiModel(models.complex, models.standard)),
  );
  function modelLabel(tier: WikiModelTier) {
    if (!models) return input.model;
    const model = models[tier];
    return [model.model, model.options?.[0]?.value].filter(Boolean).join(" · ");
  }
  function checkpointModel(tier: WikiModelTier) {
    return tiered && models ? models[tier] : modelLabel(tier);
  }
  const children = (key: string) =>
    plan.pages.filter(
      (p) => p.parent === key || (key === "overview" && !p.parent && p.key !== key),
    );
  const version = input.legacy ? 1 : WIKI_CHECKPOINT_VERSION;
  const planHash = fingerprintOf(version === 1 ? plan : [input.jobId, plan, rev]);
  const evidence = new Map<string, ReturnType<typeof gatherEvidence>>();
  function topicInputs(current: Topic) {
    const { key } = current;
    const { anchors, sources } = evidence.get(key) ?? gatherEvidence(catalog, current, rev, dirty);
    evidence.set(key, { anchors, sources });
    if (!sources.length) throw new WikiFailure("evidence:" + key);
    const topicChildren = children(key);
    const tier: WikiModelTier =
      topicChildren.length ||
      ["overview", "architecture", "flow", "state-machine"].includes(current.kind)
        ? "complex"
        : current.files.length <= 3
          ? "simple"
          : "standard";
    const summaries = topicChildren
      .map((p) => ({ key: p.key, summary: completed.get(p.key)?.summary }))
      .filter((p) => p.summary);
    return { anchors, sources, summaries, tier };
  }

  function validate(
    raw: unknown,
    current: Topic,
    anchors: ReturnType<typeof gatherEvidence>["anchors"],
    tier: WikiModelTier = "standard",
    stage?: (code: string) => void,
  ) {
    const key = current.key;
    const article = decodeArticle(raw);
    stage?.("render");
    const page = renderArticle(plan, current, article, anchors, rev, modelLabel(tier));
    stage?.("quality");
    const checked = checkWikiQuality([page], {
      requiredLayers: [],
      requiredSections: [],
      resolutions: { [key]: page.anchors.map(() => "exact") },
    });
    const issues = checked.violations.filter(
      (v) =>
        v.pageId &&
        v.rule !== "Q5" &&
        v.rule !== "Q8" &&
        !(v.rule === "Q1" && v.message.startsWith("Unknown parent:")),
    );
    if (issues.length) {
      stage?.(issues[0]!.rule);
      const correction = issues
        .map((v) => v.message)
        .join("\n")
        .slice(0, 500);
      throw new Error(correction);
    }
    return { page, article };
  }

  function pageFingerprint(topic: Topic, prepared: ReturnType<typeof topicInputs>) {
    return fingerprintOf({
      version,
      kind: "page",
      planHash,
      model: checkpointModel(prepared.tier),
      rev: rev.commit,
      topic,
      anchors: prepared.anchors,
      sources: prepared.sources,
      summaries: prepared.summaries,
    });
  }
  return {
    version,
    planHash,
    evidence,
    topicInputs,
    validate,
    pageFingerprint,
    checkpointModel,
    children,
  } as const;
}

export function preflightWiki(
  input: PageInputs & Pick<WikiInput, "readCheckpoint"> & { jobId: string },
) {
  const completed = new Map<string, ReaderNode>();
  const { version, topicInputs, validate, pageFingerprint, children } = preparePages(
    input,
    completed,
  );
  const reuse = new Map<string, Checkpoint>();
  const invalid: string[] = [],
    unknown: string[] = [],
    rejected: string[] = [];
  const inputs: string[] = [];
  const pending = new Map<string, string>();
  function inspect(topic: Topic, prepared: ReturnType<typeof topicInputs>, fingerprint: string) {
    const saved = input.readCheckpoint<Checkpoint>("page:" + topic.key);
    if (!validCheckpoint(saved, fingerprint, version)) return "invalid";
    try {
      const { page, article } = validate(
        saved.value.article,
        topic,
        prepared.anchors,
        (saved.value.attempts ?? 1) > 1 ? "complex" : prepared.tier,
      );
      if (
        fingerprintOf(page) !== fingerprintOf(saved.value.page) ||
        !(
          validAttemptCount(saved.value.attempts) ||
          (version === 1 && saved.value.attempts === undefined)
        ) ||
        !safeWikiText(page.body) ||
        !safeWikiText(page.summary) ||
        !page.anchors.length
      )
        throw new WikiFailure("checkpoint");
      return { page, article };
    } catch {
      return "rejected";
    }
  }
  for (const topic of [...input.plan.pages].reverse()) {
    const { key } = topic;
    const prepared = topicInputs(topic);
    if (children(key).some((p) => !completed.has(p.key))) {
      unknown.push(key);
      const state = fingerprintOf([input.readCheckpoint("page:" + key)]);
      pending.set(key, state);
      inputs.push(fingerprintOf([topic, prepared.anchors, prepared.sources, state]));
      continue;
    }
    const fingerprint = pageFingerprint(topic, prepared);
    inputs.push(fingerprint);
    const result = inspect(topic, prepared, fingerprint);
    if (result === "invalid") invalid.push(key);
    else if (result === "rejected") rejected.push(key);
    else {
      completed.set(key, result.page);
      reuse.set(key, result);
    }
  }
  const count = input.plan.pages.length;
  const summary = {
    sourceJobId: input.jobId,
    commit: input.rev.commit,
    reusable: [...reuse.keys()],
    invalid,
    rejected,
    unknown,
    budget: count - reuse.size + 1 + Math.ceil(count / 4),
  };
  const receipt = fingerprintOf([summary, input.plan, input.model, inputs, [...reuse.values()]]);
  function lookup(key: string, prepared: ReturnType<typeof topicInputs>) {
    if (!reuse.has(key) && !pending.has(key)) return;
    if (
      pending.has(key) &&
      pending.get(key) !== fingerprintOf([input.readCheckpoint("page:" + key)])
    )
      throw new WikiFailure("checkpoint");
    const topic = input.plan.pages.find((p) => p.key === key)!;
    const result = inspect(topic, prepared, pageFingerprint(topic, prepared));
    if (reuse.has(key) && fingerprintOf(result) !== fingerprintOf(reuse.get(key)))
      throw new WikiFailure("checkpoint");
    return typeof result === "string" ? undefined : result;
  }
  return { lookup, summary: { ...summary, receipt } };
}

export async function enrichWiki(input: WikiInput) {
  const { plan, rev, write, targets } = input;
  const { system, glossary, pages } = plan;
  const revisions = new Map<string, number>();
  const unknownAttempts = new Set<string>();
  const toc = pages.map(({ key, title, parent, goal }) => ({ key, title, parent, goal }));
  const completed = new Map(input.previous.map((p) => [p.id, p]));
  const generated = new Map<string, WikiPageDraft>();
  const articles = new Map<string, Article>();
  const attempts = new Map<string, number>();

  const {
    version,
    planHash,
    evidence,
    topicInputs,
    validate,
    pageFingerprint,
    checkpointModel,
    children,
  } = preparePages(input, completed);
  const resume = input.resumeRevision;
  const requestedConcurrency =
    typeof input.concurrency === "number" && Number.isFinite(input.concurrency)
      ? input.concurrency
      : DEFAULT_WIKI_CONCURRENCY;
  const maxConcurrency =
    input.cacheOnly || input.recheck || input.reuse
      ? 1
      : Math.max(1, Math.min(MAX_WIKI_CONCURRENCY, Math.floor(requestedConcurrency)));

  async function runBounded<T, R>(
    items: readonly T[],
    concurrency: number,
    fn: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    if (concurrency <= 1 || items.length <= 1) {
      const out: R[] = [];
      for (let i = 0; i < items.length; i++) out.push(await fn(items[i]!, i));
      return out;
    }
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    let firstError: unknown;
    let firstErrorIndex = -1;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (firstErrorIndex === -1) {
        const index = nextIndex++;
        if (index >= items.length) break;
        try {
          results[index] = await fn(items[index]!, index);
        } catch (error) {
          if (error !== siblingAborted && (firstErrorIndex === -1 || index < firstErrorIndex)) {
            firstErrorIndex = index;
            firstError = error;
          }
          break;
        }
      }
    });
    await Promise.all(workers);
    if (firstErrorIndex !== -1) throw firstError;
    return results;
  }

  const pageByKey = new Map(pages.map((p) => [p.key, p]));
  const depthMemo = new Map<string, number>();
  const distanceToRoot = (key: string, seen = new Set<string>()): number => {
    const cached = depthMemo.get(key);
    if (cached !== undefined) return cached;
    if (key === "overview" || seen.has(key)) return 0;
    seen.add(key);
    const parent = pageByKey.get(key)?.parent;
    const dist = parent ? 1 + distanceToRoot(parent, seen) : 1;
    depthMemo.set(key, dist);
    return dist;
  };

  async function runDynamicDag(
    topicList: readonly Topic[],
    concurrency: number,
    fn: (topic: Topic) => Promise<void>,
  ): Promise<void> {
    if (concurrency <= 1 || topicList.length <= 1) {
      for (const topic of topicList) await fn(topic);
      return;
    }
    const order = new Map(topicList.map((t, i) => [t.key, i]));
    const targetSet = new Set(topicList.map((t) => t.key));
    const remaining = new Set(topicList.map((t) => t.key));
    const done = new Set<string>();
    const inFlight = new Set<string>();
    let firstError: unknown;
    let firstErrorOrder = -1;

    await new Promise<void>((resolve, reject) => {
      const pump = () => {
        if (firstErrorOrder !== -1) {
          if (inFlight.size === 0) reject(firstError);
          return;
        }
        if (remaining.size === 0 && inFlight.size === 0) {
          resolve();
          return;
        }
        const slots = concurrency - inFlight.size;
        if (slots <= 0) return;
        const ready = topicList.filter(
          (topic) =>
            remaining.has(topic.key) &&
            !children(topic.key).some((child) => targetSet.has(child.key) && !done.has(child.key)),
        );
        const candidates =
          ready.length > slots
            ? [...ready].sort((a, b) => distanceToRoot(b.key) - distanceToRoot(a.key))
            : ready;
        for (const topic of candidates.slice(0, slots)) {
          if (firstErrorOrder !== -1) break;
          remaining.delete(topic.key);
          inFlight.add(topic.key);
          Promise.resolve()
            .then(() => fn(topic))
            .then(
              () => {
                inFlight.delete(topic.key);
                done.add(topic.key);
                pump();
              },
              (error) => {
                inFlight.delete(topic.key);
                const idx = order.get(topic.key) ?? Number.MAX_SAFE_INTEGER;
                if (error !== siblingAborted && (firstErrorOrder === -1 || idx < firstErrorOrder)) {
                  firstErrorOrder = idx;
                  firstError = error;
                }
                pump();
              },
            );
        }
        if (inFlight.size === 0 && remaining.size > 0) {
          reject(new WikiFailure("validation:plan"));
        }
      };
      pump();
    });
  }
  function checkpointDiagnostic(
    checkpoint: string,
    inputFingerprint: string,
    saved?: VersionedCheckpoint<unknown>,
    reason: CheckpointIssue = !saved
      ? "missing-checkpoint"
      : saved.version !== version
        ? "version-mismatch"
        : "input-mismatch",
  ) {
    input.diagnostic?.({
      checkpoint,
      version,
      inputFingerprint,
      ...(typeof saved?.fingerprint === "string" &&
        /^[a-f0-9]{64}$/.test(saved.fingerprint) && { savedFingerprint: saved.fingerprint }),
      ...(typeof saved?.version === "number" && { savedVersion: saved.version }),
      reason,
    });
  }

  function shouldRestore(
    saved: VersionedCheckpoint<Checkpoint> | undefined,
    fingerprint: string,
    topic: Topic,
  ): saved is VersionedCheckpoint<Checkpoint> {
    return (
      validCheckpoint(saved, fingerprint, version) &&
      (saved.value?.page?.id !== topic.key ||
        saved.value?.attempts !== undefined ||
        Boolean(input.cacheOnly || input.recheck))
    );
  }

  function restore(
    saved: VersionedCheckpoint<Checkpoint>,
    checkpoint: string,
    topic: Topic,
    prepared: ReturnType<typeof topicInputs>,
    extra = false,
  ) {
    try {
      const tier: WikiModelTier =
        extra || checkpoint.startsWith("revision:") || (saved.value.attempts ?? 1) > 1
          ? "complex"
          : prepared.tier;
      const { article, page } = validate(saved.value.article, topic, prepared.anchors, tier);
      if (fingerprintOf(page) !== fingerprintOf(saved.value.page))
        throw new WikiFailure("checkpoint");
      const count = saved.value.attempts;
      if (count === undefined && version === 1 && input.cacheOnly && !extra) {
        unknownAttempts.add(topic.key);
      } else if (
        (!validAttemptCount(count) && !(extra && count === 4)) ||
        count <= (attempts.get(topic.key) ?? 0)
      ) {
        throw new WikiFailure("checkpoint");
      } else attempts.set(topic.key, count);
      return { article, page };
    } catch {
      checkpointDiagnostic(checkpoint, saved.fingerprint, saved, "checkpoint-content");
      throw new WikiFailure("checkpoint-content:" + topic.key);
    }
  }

  async function draft(
    current: Topic,
    prepared: ReturnType<typeof topicInputs>,
    checkpoint: string,
    inputFingerprint: string,
    correction = "",
    extra = false,
    shouldStop?: () => boolean,
  ): Promise<Checkpoint> {
    const { key } = current;
    const { anchors, sources, summaries } = prepared;
    const repair =
      input.resumeRevision?.failedPage === key &&
      checkpoint === "revision:" + input.resumeRevision.round + ":" + key;
    const previous = repair ? input.readFailure?.(checkpoint) : undefined;
    if (repair) {
      if (
        !previous ||
        !("requestFingerprint" in previous) ||
        previous.version !== version ||
        previous.inputFingerprint !== inputFingerprint ||
        previous.checkpoint !== checkpoint ||
        previous.reason !== "render" ||
        previous.attempt !== 3 ||
        typeof previous.requestFingerprint !== "string" ||
        !/^[a-f0-9]{64}$/.test(previous.requestFingerprint) ||
        (previous.renderIssue !== undefined &&
          (typeof previous.renderIssue !== "string" ||
            !Object.hasOwn(renderRepairs, previous.renderIssue) ||
            (input.resumeRevision?.renderIssue &&
              previous.renderIssue !== input.resumeRevision.renderIssue))) ||
        !input.reserveRepair
      )
        throw new WikiFailure("checkpoint-input:" + key);
      const hint = previous.renderIssue
        ? renderRepairs[previous.renderIssue]
        : "旧记录仅指明渲染失败，具体字段未知。逐节重新构造正文，核对单行文本、表格列数、来源编号、图节点与关联页面；非必需且不能验证的结构改为有依据的段落，保留必需图表。";
      correction +=
        "\n上次修订未能渲染。保留上述审校目标，依据原始材料重新组织本页，不要照抄旧结构。" + hint;
    }
    const limit = repair
      ? Math.min(3, (attempts.get(key) ?? 0) + 1)
      : extra || input.reuse
        ? (attempts.get(key) ?? 0) + 1
        : 3;
    let reason: string | undefined;
    let renderIssue: ArticleRenderError["issue"] | undefined;
    while ((attempts.get(key) ?? 0) < limit) {
      if (shouldStop?.()) throw siblingAborted;
      const tier: WikiModelTier =
        extra || checkpoint.startsWith("revision:") || attempts.has(key)
          ? "complex"
          : prepared.tier;
      const attempt = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attempt);
      const request = wikiRequest(
        "article",
        tier,
        {
          system,
          glossary,
          toc,
          current,
          summaries,
          sources,
          previous: articles.get(key),
          correction,
        },
        !current.parent,
      );
      if (previous && "requestFingerprint" in previous) {
        const hash = fingerprintOf(request);
        if (hash === previous.requestFingerprint) throw new WikiFailure("checkpoint-input:" + key);
        input.reserveRepair!(checkpoint, hash);
      }
      const result = await write(request);
      reason = replyIssue(result);
      try {
        const { article, page } = validate(result, current, anchors, tier, (code) => {
          reason = code;
        });
        return { page, article, attempts: attempt };
      } catch (error) {
        renderIssue = isRenderError(error) ? error.issue : undefined;
        input.diagnostic?.({
          checkpoint,
          ...(renderIssue && { renderIssue }),
          version,
          inputFingerprint,
          requestFingerprint: fingerprintOf(request),
          attempt,
          reason,
        });
        correction =
          renderIssue && checkpoint.startsWith("revision:")
            ? correction + "\n" + renderRepairs[renderIssue]
            : formatArticleValidationError(result, error);
      }
    }
    throw new WikiFailure(
      "validation:" + key + (reason ? ":" + reason : "") + (renderIssue ? ":" + renderIssue : ""),
    );
  }

  function applyCheckpoint(value: Checkpoint) {
    const { page, article } = value;
    articles.set(page.id, article);
    completed.set(page.id, page);
    generated.set(page.id, page);
  }

  async function auditWiki(
    key: string,
    fingerprint: string,
    tier: WikiModelTier,
    data: unknown,
    allowed: ReadonlySet<string>,
    extra: boolean,
    shouldStop?: () => boolean,
  ): Promise<AuditResult> {
    const roundIndex = Number(key.split(":")[2]);
    const saved = input.readCheckpoint<AuditResult>(key);
    const validateAudit = (value: unknown) => {
      const audit = decodeAudit(value);
      if (!audit.issues.every((issue) => allowed.has(issue.key)))
        throw new WikiFailure("audit-scope");
      return audit;
    };
    if (validCheckpoint(saved, fingerprint, version)) {
      try {
        return validateAudit(saved.value);
      } catch {
        checkpointDiagnostic(key, fingerprint, saved, "checkpoint-content");
        throw new WikiFailure("validation:audit");
      }
    }
    if (
      (resume && roundIndex <= resume.round) ||
      ((input.cacheOnly || input.recheck) && (!extra || !input.recheck))
    ) {
      checkpointDiagnostic(key, fingerprint, saved);
      throw new WikiFailure("checkpoint");
    }
    const request = wikiRequest("audit", tier, data);
    const limit = extra || input.reuse ? 1 : 3;
    for (let attempt = 1; attempt <= limit; attempt++) {
      if (shouldStop?.()) throw siblingAborted;
      const answer = await write(request);
      let audit: AuditResult;
      try {
        audit = validateAudit(answer);
      } catch (error) {
        input.diagnostic?.({
          checkpoint: key,
          version,
          inputFingerprint: fingerprint,
          requestFingerprint: fingerprintOf(request),
          attempt,
          ...(attempt === limit && { error: "validation:audit" as const }),
          reason:
            error instanceof WikiFailure && error.message === "audit-scope"
              ? "audit-scope"
              : replyIssue(answer),
        });
        continue;
      }
      input.writeCheckpoint(key, { version, fingerprint, value: audit });
      return audit;
    }
    throw new WikiFailure("validation:audit");
  }

  const topics = pages.filter((p) => targets.has(p.key)).reverse();
  if (!topics.length) {
    if (input.cacheOnly || input.recheck) throw new WikiFailure("checkpoint");
    return [];
  }

  let writingFailed = false;
  await runDynamicDag(topics, maxConcurrency, async (topic) => {
    const prepared = topicInputs(topic);
    const fingerprint = pageFingerprint(topic, prepared);
    const reused = input.reuse?.(topic.key, prepared);
    const checkpointKey = "page:" + topic.key;
    const saved = input.readCheckpoint<Checkpoint>(checkpointKey);
    let value: Checkpoint;
    try {
      if (reused) {
        unknownAttempts.add(topic.key);
        value = reused;
      } else if (shouldRestore(saved, fingerprint, topic)) {
        value = restore(saved, checkpointKey, topic, prepared);
      } else {
        if (resume || input.cacheOnly || input.recheck) {
          checkpointDiagnostic(checkpointKey, fingerprint, saved);
          throw new WikiFailure("checkpoint-input:" + topic.key);
        }
        value = await draft(
          topic,
          prepared,
          checkpointKey,
          fingerprint,
          "",
          false,
          () => writingFailed,
        );
        input.writeCheckpoint<Checkpoint>(checkpointKey, {
          version,
          fingerprint,
          value,
        });
      }
      applyCheckpoint(value);
      if (!writingFailed) {
        input.progress({
          phase: "writing",
          done: generated.size,
          total: targets.size,
          percent: Math.floor((60 * generated.size) / targets.size),
        });
      }
    } catch (error) {
      if (error !== siblingAborted) writingFailed = true;
      throw error;
    }
  });

  // Preserve deterministic `topics` insertion order in `generated` so bookFingerprint
  // and returned page ordering remain bit-for-bit identical regardless of concurrency.
  const orderedGenerated = topics.map((topic) => [topic.key, generated.get(topic.key)!] as const);
  generated.clear();
  for (const [key, page] of orderedGenerated) generated.set(key, page);

  const book = () =>
    toc.map((page) => {
      const node = completed.get(page.key);
      return {
        ...page,
        summary: node?.summary,
        body: typeof node?.body === "string" ? node.body.slice(0, 5000) : "",
      };
    });

  const editableSorted = [...targets].sort();
  let revised = topics;
  const finalRound = input.reuse ? 0 : 2;
  const rounds = finalRound + (input.recheck ? 2 : 1);
  for (let round = 0; round < rounds; round++) {
    const extra = round > finalRound;
    const roundNumber = round + 1;
    const bookSnapshot = book();
    if (bookSnapshot.some((p) => !p.summary || !p.body)) throw new WikiFailure("validation:audit");
    const editable = extra
      ? editableSorted.filter((k) => !input.protectedIds?.has(k))
      : editableSorted;
    const bookFingerprint = fingerprintOf({
      version,
      kind: "book-audit",
      round,
      planHash,
      model: checkpointModel("complex"),
      book: bookSnapshot,
      ...((version === 2 || extra) && { pages: [...generated.values()] }),
      editable,
    });
    const bookKey = `audit:book:${round}`;
    input.progress({
      phase: "book-audit",
      done: roundNumber,
      total: rounds,
      round: roundNumber,
      percent: auditPercent("book-audit", round, 0, 1),
    });
    const audit = await auditWiki(
      bookKey,
      bookFingerprint,
      "complex",
      { system, glossary, book: bookSnapshot, editable },
      new Set(editable),
      extra,
    );
    input.progress({
      phase: "book-audit",
      done: roundNumber,
      total: rounds,
      round: roundNumber,
      percent: auditPercent("book-audit", round, 1, 1),
    });

    const issues: NonNullable<ReaderNode["audit"]>["issues"][number][] = audit.issues.map(
      (item) => ({ ...item, scope: "book" }),
    );
    const totalGroups = Math.ceil(revised.length / 4);
    const groupSpecs = Array.from({ length: totalGroups }, (_, groupIndex) => {
      const groupTopics = revised.slice(groupIndex * 4, groupIndex * 4 + 4);
      const group = groupTopics.map((topic) => {
        const { sources } = evidence.get(topic.key)!;
        const checks = sample(articles.get(topic.key)!).map((f) => ({
          text: f.text,
          ...("context" in f && { diagramContext: f.context }),
          evidence: f.sources.map((id) => sources[id - 1]),
        }));
        return { key: topic.key, checks };
      });
      const groupFingerprint = fingerprintOf({
        version,
        kind: "group-audit",
        round,
        groupIndex,
        planHash,
        model: checkpointModel("simple"),
        group,
        ...((version === 2 || extra) && { pages: groupTopics.map((t) => generated.get(t.key)) }),
      });
      return {
        groupIndex,
        groupKey: `audit:group:${round}:${groupIndex}`,
        groupFingerprint,
        group,
        allowed: new Set(group.filter((item) => item.checks.length).map((item) => item.key)),
      };
    });
    if (totalGroups > 0 && maxConcurrency > 1) {
      input.progress({
        phase: "group-audit",
        done: 0,
        total: totalGroups,
        round: roundNumber,
        percent: auditPercent("group-audit", round, 0, totalGroups),
      });
    }
    let completedGroups = 0;
    let groupFailed = false;
    const groupReviews = await runBounded(groupSpecs, maxConcurrency, async (spec) => {
      if (maxConcurrency === 1) {
        input.progress({
          phase: "group-audit",
          done: spec.groupIndex,
          total: totalGroups,
          round: roundNumber,
          percent: auditPercent("group-audit", round, spec.groupIndex, totalGroups),
        });
      }
      try {
        const review = await auditWiki(
          spec.groupKey,
          spec.groupFingerprint,
          "simple",
          { group: spec.group },
          spec.allowed,
          extra,
          () => groupFailed,
        );
        completedGroups++;
        if (!groupFailed) {
          input.progress({
            phase: "group-audit",
            done: completedGroups,
            total: totalGroups,
            round: roundNumber,
            percent: auditPercent("group-audit", round, completedGroups, totalGroups),
          });
        }
        return review;
      } catch (error) {
        if (error !== siblingAborted) groupFailed = true;
        throw error;
      }
    });
    for (const review of groupReviews) {
      for (const issue of review.issues) issues.push({ ...issue, scope: "group" });
    }

    const fixes = Map.groupBy(issues, (item) => item.key);
    revised = topics.filter((t) => fixes.has(t.key));
    let savedTopics: Set<Topic> | undefined;
    if (resume && round <= resume.round) {
      const required = round < resume.round ? revised.length : resume.done;
      savedTopics = new Set(
        revised.filter((t) => input.readCheckpoint("revision:" + round + ":" + t.key)),
      );
      if (
        !revised.length ||
        savedTopics.size < required ||
        (round === resume.round && revised.length !== resume.total)
      )
        throw new WikiFailure("checkpoint");
    }
    if (round === finalRound && input.recheck) {
      const keys = input.recheck;
      if (
        keys.length !== fixes.size ||
        new Set(keys).size !== fixes.size ||
        keys.some((k) => !fixes.has(k))
      )
        throw new WikiFailure("checkpoint");
      if (revised.some((topic) => input.protectedIds?.has(topic.key)))
        throw new WikiFailure("validation:audit");
      input.startRecheck?.([
        ...revised.map((topic) => `revision:${round}:${topic.key}`),
        `audit:book:${round + 1}`,
        ...Array.from(
          { length: Math.ceil(revised.length / 4) },
          (_, i) => `audit:group:${round + 1}:${i}`,
        ),
      ]);
    }
    if (!fixes.size || round === rounds - 1) {
      if (round < finalRound && (input.recheck || input.cacheOnly))
        throw new WikiFailure("checkpoint");
      // A book finding names the edit target, not every affected page.
      return Array.from(generated.values(), (page) => ({
        ...page,
        audit: {
          rounds: roundNumber,
          revisions: revisions.get(page.id) ?? 0,
          attempts: unknownAttempts.has(page.id) ? null : attempts.get(page.id)!,
          issues: issues.filter((i) => i.key === page.id || i.scope === "book"),
        },
      }));
    }

    if (revised.length > 0 && maxConcurrency > 1) {
      input.progress({
        phase: "revising",
        done: 0,
        total: revised.length,
        round: roundNumber,
        percent: auditPercent("revising", round, 0, revised.length),
      });
    }
    let revisedDone = 0;
    let revisingFailed = false;
    const revise = async (topic: Topic) => {
      try {
        if (input.protectedIds?.has(topic.key) && (extra || round === finalRound))
          throw new WikiFailure("validation:audit");
        const correction = fixes
          .get(topic.key)!
          .map((item) => item.reason)
          .join("\n");
        const prepared = topicInputs(topic);
        const revisionFingerprint = fingerprintOf({
          version,
          kind: "revision",
          round,
          planHash,
          model: checkpointModel("complex"),
          rev: rev.commit,
          topic,
          anchors: prepared.anchors,
          sources: prepared.sources,
          summaries: prepared.summaries,
          previousArticle: articles.get(topic.key),
          correction,
        });
        const revisionKey = `revision:${round}:${topic.key}`;
        if (maxConcurrency === 1) {
          input.progress({
            phase: "revising",
            done: revisedDone,
            total: revised.length,
            round: roundNumber,
            percent: auditPercent("revising", round, revisedDone, revised.length),
          });
        }
        const savedRevision = input.readCheckpoint<Checkpoint>(revisionKey);
        let updated: Checkpoint;
        if (shouldRestore(savedRevision, revisionFingerprint, topic)) {
          updated = restore(savedRevision, revisionKey, topic, prepared, round === finalRound);
        } else {
          if (
            (resume && (savedRevision || round < resume.round)) ||
            ((input.cacheOnly || input.recheck) && (round !== finalRound || !input.recheck))
          ) {
            checkpointDiagnostic(revisionKey, revisionFingerprint, savedRevision);
            throw new WikiFailure("checkpoint-input:" + topic.key);
          }
          updated = await draft(
            topic,
            prepared,
            revisionKey,
            revisionFingerprint,
            correction,
            round === finalRound,
            () => revisingFailed,
          );
          input.writeCheckpoint<Checkpoint>(revisionKey, {
            version,
            fingerprint: revisionFingerprint,
            value: updated,
          });
        }
        revisions.set(topic.key, (revisions.get(topic.key) ?? 0) + 1);
        applyCheckpoint(updated);
        revisedDone++;
        if (!revisingFailed) {
          input.progress({
            phase: "revising",
            done: revisedDone,
            total: revised.length,
            round: roundNumber,
            percent: auditPercent("revising", round, revisedDone, revised.length),
          });
        }
      } catch (error) {
        if (error !== siblingAborted) revisingFailed = true;
        throw error;
      }
    };
    // Validate the saved prefix before scheduling any missing revisions.
    if (savedTopics) {
      await runDynamicDag([...savedTopics], maxConcurrency, revise);
      const pending = revised.filter((t) => !savedTopics.has(t));
      if (resume?.round === round && resume.failedPage) {
        const target = revised.find((t) => t.key === resume.failedPage);
        if (!target) throw new WikiFailure("checkpoint");
        if (!savedTopics.has(target)) {
          if (children(target.key).some((t) => pending.includes(t)))
            throw new WikiFailure("checkpoint");
          await revise(target);
          pending.splice(pending.indexOf(target), 1);
        }
      }
      await runDynamicDag(pending, maxConcurrency, revise);
    } else await runDynamicDag(revised, maxConcurrency, revise);
  }
  throw new WikiFailure("validation:audit");
}
