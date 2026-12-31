import * as Schema from "effect/Schema";
import type { AnchorRevision, CodeAnchor, WikiPageDraft } from "@taskforge-reader/core";
import { safeWikiText } from "./wikiEvidence.ts";
import type { Article, Topic, WikiPlan } from "./wikiWriting.ts";

const allowedInlineUrl =
  /^`https?:\/\/(?:(?:localhost|127\.0\.0\.1|\[::1\])(?::(?:\d+|\$\{[\w.]+\}|<[\w.-]+>)?)?(?:\/(?:(?!:\/\/)[^`\s@])*)?|(?:<[\w.-]+>(?:<[\w.-]+>|\/[\w.<>/-]*)?)?)`$/i;
const bareUrlWithHost = /https?:\/\/[^\s`'"<>()（）【】《》，。、；：！？]+/i;

function hasForbiddenInlineUrl(part: string) {
  if (!/https?:\/\//i.test(part)) return false;
  return !allowedInlineUrl.test(part);
}

export class ArticleRenderError extends Schema.TaggedError<ArticleRenderError>()(
  "ArticleRenderError",
  {
    issue: Schema.Literals(["table", "source", "text", "diagram", "code", "body", "related"]),
    message: Schema.String,
  },
) {}

function renderError(issue: ArticleRenderError["issue"], message: string) {
  return new ArticleRenderError({ issue, message });
}

function plain(value: string) {
  const parts = value.trim().split(/(`[^`]*`)/);
  const s = parts
    .map((part, i) => (i % 2 ? part : part.replaceAll("<", "＜").replaceAll(">", "＞")))
    .join("");
  if (
    !s ||
    /[\r\n]|``/i.test(s) ||
    parts.some((part, i) =>
      i % 2 === 0
        ? bareUrlWithHost.test(part) || /\[\[|\[\^|\]\s*[([]|!\[|^#{1,6}\s|^\[.*?\]:/i.test(part)
        : hasForbiddenInlineUrl(part),
    )
  )
    throw renderError("text", "使用非空纯文本，避免链接或控制字符");
  return s;
}

function findPlainViolation(
  value: unknown,
  path = "",
  seen = new WeakSet<object>(),
): string | null {
  if (typeof value === "string") {
    try {
      plain(value);
      return null;
    } catch {
      const preview = safeWikiText(value)
        ? value.trim().slice(0, 72).replace(/\r?\n/g, "\\n")
        : "[redacted]";
      return `${path || "value"}="${preview}"`;
    }
  }
  if (!value || typeof value !== "object") return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findPlainViolation(value[i], `${path}[${i}]`, seen);
      if (hit) return hit;
    }
    return null;
  }
  const obj = value as Record<string, unknown>;
  const isSequenceOrStateDiagram =
    path.endsWith(".diagram") && (obj.type === "sequence" || obj.type === "state");
  for (const [k, v] of Object.entries(obj)) {
    if ((k === "content" || k === "lang") && path.endsWith(".code")) continue;
    if (k === "groups" && isSequenceOrStateDiagram) continue;
    const hit = findPlainViolation(v, path ? `${path}.${k}` : k, seen);
    if (hit) return hit;
  }
  return null;
}

export function formatArticleValidationError(raw: unknown, error: unknown): string {
  const message = error instanceof Error ? error.message : "请修正结构";
  const base = message.slice(0, 220);
  if (base.includes("使用非空纯文本")) {
    const hit = findPlainViolation(raw);
    return `${base}${hit ? `（出错字段：${hit}）` : ""}。正文与表格单元格须单行非空纯文本，禁止换行、Markdown 链接/标题/脚注及外部网址；本地回环地址仅允许单独置于反引号内。`.slice(
      0,
      360,
    );
  }
  if (base.includes("Expected primarily Chinese prose")) {
    return `${base}。请把所有英文标识符、命令、文件名、路径与协议名用反引号包裹，并用自然流畅的中文句子解释机制与边界，确保非反引号正文汉字占比至少 50%。`.slice(
      0,
      360,
    );
  }
  if (base.includes("图分组") || base.includes("连线")) {
    return `${base}。diagram.nodes 从 1 开始编号（1..nodes.length），groups 中节点号不可越界或跨组重复，每条 edge 的 from/to 必须在有效范围且 sources 非空。`.slice(
      0,
      360,
    );
  }
  return message.slice(0, 360);
}

function orderPlanPages(pages: readonly Topic[]): Topic[] {
  const overview = pages.find((p) => p.key === "overview");
  if (!overview) throw new Error("首项必须为 overview，过大的目录请合并相关内容");
  const rest = pages.filter((p) => p !== overview);
  const ordered: Topic[] = [overview];
  const placed = new Set<string>([overview.key]);
  let remaining = rest;
  while (remaining.length) {
    const next: Topic[] = [];
    let progressed = false;
    for (const p of remaining) {
      if (!p.parent || placed.has(p.parent)) {
        ordered.push(p);
        placed.add(p.key);
        progressed = true;
      } else {
        next.push(p);
      }
    }
    if (!progressed) {
      throw new Error("检查父子顺序、层级、重复标题和 key（存在未知父页或循环依赖）");
    }
    remaining = next;
  }
  return ordered;
}

export function validatePlan(
  plan: WikiPlan,
  paths: readonly string[],
  options?: { requireArchitecture?: boolean },
) {
  if (!plan.pages.length || plan.pages.length > 60)
    throw new Error("首项必须为 overview，过大的目录请合并相关内容");
  const ordered = orderPlanPages(plan.pages);
  const pathSet = new Set(paths);
  const ids = new Map<string, number>();
  const titles = new Set<string>();
  const normalizedPages: Topic[] = [];
  let filesChanged = false;
  for (const p of ordered) {
    const depth = p.parent ? (ids.get(p.parent) ?? 3) + 1 : 1;
    if (
      depth > 3 ||
      ids.has(p.key) ||
      Object.hasOwn(Object.prototype, p.key) ||
      !/^([a-z][a-z0-9._-]{0,79})$/.test(p.key) ||
      titles.has(plain(p.title)) ||
      /(?:复核记录|原始记录在|quality-review|^项目目标与说明 · )/i.test(p.title) ||
      (p.kind === "overview") !== (p.key === "overview")
    )
      throw new Error(`检查父子顺序、层级、重复标题和 key（出错页面：${p.key}）`);
    let pageFiles = p.files;
    if (!pageFiles.some((f) => pathSet.has(f))) {
      const cleaned = pageFiles.map((f) => f.trim().replace(/^\.\//, "").replace(/\/+$/, ""));
      const exact = cleaned.filter((f) => pathSet.has(f));
      const expanded = exact.length
        ? exact
        : cleaned
            .flatMap((dir) =>
              dir ? paths.filter((candidate) => candidate.startsWith(dir + "/")).slice(0, 6) : [],
            )
            .slice(0, 8);
      if (!expanded.length) throw new Error(p.key + " 必须从文件清单选择实际存在的文件");
      pageFiles = [...new Set(expanded)];
      filesChanged = true;
    }
    ids.set(p.key, depth);
    titles.add(plain(p.title));
    plain(p.goal);
    normalizedPages.push(pageFiles === p.files ? p : { ...p, files: pageFiles });
  }
  if (options?.requireArchitecture && paths.length >= 200 && normalizedPages.length >= 8) {
    const hasArchitectureChapter = normalizedPages.some(
      (p) =>
        !p.parent &&
        p.kind === "architecture" &&
        (p.key === "architecture" ||
          /^(?:系统|整体|总体)?架构(?:设计|总览)?$/.test(plain(p.title))),
    );
    if (!hasArchitectureChapter) {
      throw new Error(
        "大中型仓库必须包含独立的一级「架构设计」章节（key=architecture、kind=architecture、parent 为空字符串，紧接在项目总览之后），并将系统分层、跨模块边界与「架构不变性与设计决策」归入其下",
      );
    }
  }
  return !filesChanged && normalizedPages.every((p, i) => p === plan.pages[i])
    ? plan
    : { ...plan, pages: normalizedPages };
}

export function renderArticle(
  plan: WikiPlan,
  topic: Topic,
  article: Article,
  evidence: readonly CodeAnchor[],
  rev: AnchorRevision,
  model: string,
) {
  const anchors: CodeAnchor[] = [];
  function cite(ids: readonly number[]) {
    if (!ids.length) throw renderError("source", "每条事实需要证据");
    return [...new Set(ids)]
      .map((id) => {
        const anchor = evidence[id - 1];
        if (!anchor) throw renderError("source", "无效的来源编号 " + id);
        const i = anchors.indexOf(anchor);
        return "[^" + (i < 0 ? anchors.push(anchor) : i + 1) + "]";
      })
      .join("");
  }
  const blocks: string[] = [];
  const citeSentences = (text: string, refs: string) => {
    const parts = text.split(/(`[^`]*`)/);
    const cited = parts
      .map((part, i) => {
        if (i % 2) return part;
        return part.replace(
          /([。！？!?]|\.(?=\s+\S))([”’」』]?)(?=\s*\S)/g,
          (_, p, q) => p + q + refs,
        );
      })
      .join("");
    return cited.endsWith(refs) ? cited : cited + refs;
  };
  const claim = (fact: { text: string; sources: readonly number[] }) => {
    const text = plain(fact.text);
    if (/可从.{1,100}核对|^.{1,90}文件定义了/.test(text))
      throw renderError("body", "请直接解释机制与结果");
    return citeSentences(text, cite(fact.sources));
  };
  const cell = (s: string) => plain(s).replaceAll("|", "\\|");
  if (!article.sections.length || !article.sections.some((s) => s.paragraphs.some((p) => p.length)))
    throw renderError("body", "缺少正文");
  if (topic.kind === "overview" && !article.sections.some((s) => s.diagram))
    throw renderError("diagram", "总览需要系统架构图");
  for (const [si, section] of article.sections.entries()) {
    blocks.push("## " + plain(section.heading));
    for (const paragraph of section.paragraphs)
      if (paragraph.length) blocks.push(paragraph.map(claim).join(""));
    if (section.steps.length)
      blocks.push(section.steps.map((step, i) => i + 1 + ". " + claim(step)).join("\n"));
    const t = section.table;
    if (t) {
      if (
        !t.headers.length ||
        !t.rows.length ||
        t.rows.some((r) => r.cells.length !== t.headers.length)
      )
        throw renderError("table", "表格的列数应一致");
      const row = (cells: readonly string[], refs = "") =>
        "| " + cells.map(cell).join(" | ") + refs + " |";
      blocks.push(
        [
          row(t.headers),
          row(t.headers.map(() => "---")),
          ...t.rows.map((r) => row(r.cells, cite(r.sources))),
        ].join("\n"),
      );
    }
    const c = section.code;
    if (c) {
      const codeText = c.content.trim();
      const codeLines = codeText.split(/\r?\n/);
      if (
        !codeText ||
        codeLines.length > 28 ||
        codeText.length > 1800 ||
        /```|-----BEGIN [\w ]*PRIVATE KEY|\b(?:sk-|ghp_|github_pat_|xox[baprs]-|AKIA)[\w-]{12,}/i.test(
          codeText,
        )
      )
        throw renderError("code", "代码片段需简短（不超过 28 行）、不含围栏或敏感凭据");
      const lang = c.lang
        .trim()
        .replace(/[^a-z0-9_+-]/gi, "")
        .slice(0, 20);
      const codeTitle = plain(c.title);
      blocks.push(
        "### " + codeTitle,
        ["```" + lang, codeText, "```"].join("\n"),
        "契约与代码定义见对应源码。" + cite(c.sources),
      );
    }
    const d = section.diagram;
    if (!d) continue;
    if (d.nodes.length > 30 || !d.edges.length)
      throw renderError(
        "diagram",
        `第 ${si + 1} 节图需要连线且节点不超过 30 个（当前 nodes=${d.nodes.length}, edges=${d.edges.length}）`,
      );
    const label = (s: string) =>
      plain(s)
        .replace(/[^\p{L}\p{N} ._()，、／/:=-]/gu, " ")
        .trim()
        .slice(0, 72);
    const title = label(d.title),
      legend = label(d.legend);
    const source = [...new Set(d.edges.flatMap((e) => e.sources))];
    const refs = cite(source);
    const lines = [
      {
        flowchart: "flowchart TD",
        sequence: "sequenceDiagram",
        state: "stateDiagram-v2",
        er: "flowchart LR",
      }[d.type],
      "%% title: " + title,
      "%% legend: " + legend,
      "%% sources: " +
        source
          .map((s) => {
            const a = evidence[s - 1]!;
            return a.path.replace(/[\r\n%]/g, "") + " " + a.range.join("-");
          })
          .join(", "),
    ];
    const nodeNames = d.nodes.map((n, ni) => {
      const name = label(n);
      if (!name) throw renderError("diagram", `第 ${si + 1} 节图中第 ${ni + 1} 个节点缺少名称`);
      return name;
    });
    const nodes = nodeNames.map((_, i) => "n" + (i + 1));
    const nodeDecl = (i: number) => {
      const id = nodes[i]!,
        name = nodeNames[i]!;
      return {
        flowchart: id + '["' + name + '"]',
        sequence: "participant " + id + " as " + name,
        state: 'state "' + name + '" as ' + id,
        er: id + '["' + name + '"]',
      }[d.type];
    };
    const allRefs = [
      ...d.edges.flatMap((e) => [e.from, e.to]),
      ...(d.type === "flowchart" || d.type === "er" ? d.groups.flatMap((g) => g.nodes) : []),
    ];
    const zeroBased =
      allRefs.length > 0 &&
      allRefs.includes(0) &&
      allRefs.every((idx) => Number.isInteger(idx) && idx >= 0 && idx < d.nodes.length);
    const normalizeIdx = (idx: number) => (zeroBased ? idx + 1 : idx);
    const grouped = new Set<number>();
    if ((d.type === "flowchart" || d.type === "er") && d.groups.length) {
      d.groups.forEach((group, gi) => {
        if (!group.nodes.length) return;
        const gTitle = label(group.title);
        if (!gTitle) throw renderError("diagram", `第 ${si + 1} 节图分组 ${gi + 1} 缺少标题`);
        const members = [...new Set(group.nodes.map(normalizeIdx))].filter((idx) => {
          if (idx < 1 || idx > d.nodes.length)
            throw renderError(
              "diagram",
              `第 ${si + 1} 节图分组「${gTitle}」节点序号 ${idx} 越界（有效范围 1..${d.nodes.length}）`,
            );
          if (grouped.has(idx)) return false;
          grouped.add(idx);
          return true;
        });
        if (!members.length) return;
        lines.push("subgraph g" + (gi + 1) + '["' + gTitle + '"]');
        for (const idx of members) lines.push("  " + nodeDecl(idx - 1));
        lines.push("end");
      });
    }
    for (let i = 0; i < d.nodes.length; i++) {
      if (!grouped.has(i + 1)) lines.push(nodeDecl(i));
    }
    for (const [ei, e] of d.edges.entries()) {
      const from = normalizeIdx(e.from);
      const to = normalizeIdx(e.to);
      const a = nodes[from - 1],
        b = nodes[to - 1];
      if (!a || !b || !e.sources.length)
        throw renderError(
          "diagram",
          `第 ${si + 1} 节图第 ${ei + 1} 条连线无效（from=${e.from}, to=${e.to}, sources=${e.sources.length}，有效节点序号 1..${d.nodes.length}）`,
        );
      const action = label(e.label);
      const dashed = e.style === "dashed";
      // Entity references do not imply a particular cardinality.
      lines.push(
        {
          flowchart: a + (dashed ? ' -.->|"' : ' -->|"') + action + '"| ' + b,
          sequence: a + (dashed ? "-->>" : "->>") + b + ": " + action,
          state: a + " --> " + b + ": " + action,
          er: a + (dashed ? ' -.->|"' : ' -->|"') + action + '"| ' + b,
        }[d.type],
      );
    }
    blocks.push(
      "### " + title,
      ["```mermaid", ...lines, "```"].join("\n"),
      citeSentences("图例：" + legend, refs),
      citeSentences(plain(d.caption), refs),
    );
  }
  const related = new Map<string, string>();
  for (const r of article.related) {
    if (!plan.pages.some((p) => p.key === r.key))
      throw renderError("related", "无效的关联页面 " + r.key);
    if (r.key !== topic.key) related.set(r.key, plain(r.reason));
  }
  for (const p of plan.pages) {
    if (
      (p.parent === topic.key ||
        p.key === topic.parent ||
        (topic.kind === "overview" && !p.parent && p.key !== topic.key)) &&
      !related.has(p.key)
    )
      related.set(p.key, plain(p.goal));
  }
  if (related.size)
    blocks.push(
      "## 延伸阅读",
      [...related].map(([key, reason]) => "- [[" + key + "]] · " + reason).join("\n"),
    );
  const layer = {
    overview: "L0",
    tour: "L5",
    intent: "L1",
    architecture: "L2",
    module: "L2",
    flow: "L3",
    entity: "L4",
    "state-machine": "L4",
  } as const;
  return {
    schemaVersion: 1,
    id: topic.key,
    aliases: [],
    kind: topic.kind,
    layer: layer[topic.kind],
    status: "draft",
    wikiOrder: plan.pages.indexOf(topic),
    title: plain(topic.title),
    summary: plain(article.summary),
    refs: {},
    ...(topic.parent && { parentId: topic.parent }),
    anchors,
    relevantFiles: [...new Set(anchors.map((a) => a.path))],
    body: blocks.join("\n\n"),
    provenance: { author: "ai", model, atRevision: rev },
  } satisfies WikiPageDraft;
}
