// oxlint-disable effecttsgo/node-builtin-import -- standalone Node analyzer.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import {
  hashNormalizedSnippet,
  mapFileToModule,
  type AnchorRevision,
  type ArchitectureModel,
  type CodeAnchor,
  type WikiPageDraft,
} from "@taskforge-reader/core";
import { importDocument, isIntentDocument } from "./docImporter.ts";
import { detectLanguage, type ScannedFile } from "./scanner.ts";
import { extractSymbols, maskLiterals } from "./symbols.ts";

interface WikiInput {
  files: readonly ScannedFile[];
  rev: AnchorRevision;
  dirty: Readonly<Record<string, string>>;
  read: (path: string) => string | null;
}
export interface WikiImport {
  from: string;
  to: string;
  specifier: string;
}
interface Fact {
  text: string;
  anchor: CodeAnchor;
  heading?: string;
}

const path = NodePath.posix;
const idFor = (kind: string, key: string) =>
  kind + "." + NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
const code = (value: string) => "`" + value.replace(/`|\[\[|\[\^/g, " ") + "`";
const usable = (line: string) =>
  line.length <= 1024 &&
  !/-----BEGIN .*PRIVATE KEY|(?:password|secret|api[_-]?key|access[_-]?token|authorization)\s*["']?\s*[:=]\s*["']|\b(?:sk-|ghp_|github_pat_)[\w-]{12,}/i.test(
    line,
  );
const isSource = (file: ScannedFile) =>
  !["other", "md", "json", "yaml", "toml"].includes(file.language) &&
  !/(?:^|\/)(?:__tests__|__mocks__|tests?|fixtures?|e2e|examples?|mocks?|stories|specs?)\/|\.(?:test|spec|stories|config)\.|(?:^|\/)test_|_test\./i.test(
    file.path,
  );
function wikiSources(files: readonly ScannedFile[]) {
  const sources = files.filter(isSource);
  const main = sources.filter(
    (f) => !/^(?:scripts?|tools?|benchmarks?|playwright)\//i.test(f.path),
  );
  return main.length ? main : sources;
}
const isEntry = (file: string) =>
  /(?:^|\/)(?:main|__main__|index|app|page|route|server|cli|bootstrap|program|lib)\.[^.]+$/i.test(
    file,
  );

export function wikiArchitecture(files: readonly ScannedFile[]): ArchitectureModel {
  const dirs = new Set<string>();
  for (const file of wikiSources(files)) {
    const parts = file.path.split("/");
    parts.pop();
    let depth = /^(apps|packages|crates|projects)$/.test(parts[0] ?? "") ? 2 : 0;
    if (/^(src|source)$/.test(parts[depth] ?? "")) depth++;
    if (parts[depth] === "app" && parts[depth + 1] === "api") depth++;
    dirs.add(parts.slice(0, depth + 1).join("/"));
  }
  return {
    modules: [...dirs]
      .sort((a, b) => b.length - a.length || a.localeCompare(b))
      .map((dir) => ({
        id: dir || ".",
        title: dir || "根目录",
        paths: [dir ? dir + "/**" : "**"],
        summary: "",
      })),
    rules: [],
  };
}

function evidence(
  input: WikiInput,
  file: string,
  line: number,
  snippet: string,
  sym?: string,
): CodeAnchor {
  return {
    type: "code",
    path: file,
    range: [line, line],
    snippet,
    snippetHash: hashNormalizedSnippet(snippet, detectLanguage(file)),
    rev: { commit: input.rev.commit, dirtyHash: input.dirty[file] ?? null },
    ...(sym && { sym }),
  };
}

function page(
  input: WikiInput,
  header: Pick<WikiPageDraft, "kind" | "id" | "title" | "layer" | "summary">,
  facts: Fact[],
): WikiPageDraft {
  const parentId = header.kind === "module" ? "architecture" : "overview";
  const anchors: CodeAnchor[] = [];
  const sections = facts.map(({ heading, text, anchor }) => {
    const index = anchors.findIndex(
      (a) => a.path === anchor.path && a.range[0] === anchor.range[0],
    );
    const citation = index < 0 ? anchors.push(anchor) : index + 1;
    return (heading ? `## ${heading}\n\n` : "") + `${text}。[^${citation}]`;
  });
  return {
    ...header,
    summary: header.summary.replaceAll("`", ""),
    schemaVersion: 1,
    aliases: [],
    refs: {},
    status: "draft",
    ...(header.kind !== "overview" && { parentId }),
    provenance: { author: "analyzer", atRevision: input.rev },
    relevantFiles: [...new Set(anchors.map((a) => a.path))],
    anchors,
    body: sections.join("\n\n") + (header.kind === "overview" ? "" : `\n\n[[${parentId}]]`),
  };
}

const goalDocument =
  /^(?:docs?\/)?(?:readme(?:[.-][\w-]+)?|goals?|vision|overview|purpose|strategy|architecture|prd|目标|项目介绍)\.md$/i;
export function wikiIntent(input: WikiInput) {
  const pages: WikiPageDraft[] = [];
  const documents = input.files
    .filter((f) => goalDocument.test(f.path) || isIntentDocument(f.path))
    .sort((a, b) => Number(goalDocument.test(b.path)) - Number(goalDocument.test(a.path)));
  for (const { path: file } of documents) {
    if (pages.length >= 8) break;
    const text = input.read(file);
    if (!text) continue;
    const lines = text.split(/\r?\n/);
    if (isIntentDocument(file)) {
      const { nodes, sourceLines } = importDocument(file, text, input.rev);
      for (const [i, node] of nodes.entries()) {
        if (pages.length >= 8) break;
        const line = sourceLines[i]!;
        const snippet = lines[line - 1]!;
        if (!usable(snippet)) continue;
        const label =
          node.kind === "invariant" ? "约束" : node.kind === "decision" ? "架构记录" : "项目目标";
        const summary = `${code(file)} 记录了${label} ${code(node.title)}`;
        const draft = page(
          input,
          {
            kind: node.kind,
            layer: "L1",
            id: node.id,
            title: label + " · " + node.title.slice(0, 72),
            summary,
          },
          [
            {
              heading: label + "与依据",
              text: summary + (node.summary === node.title ? "" : "，理由是 " + code(node.summary)),
              anchor: evidence(input, file, line, snippet),
            },
          ],
        );
        pages.push({ ...draft, anchors: [...draft.anchors, ...node.anchors] });
      }
      if (nodes.length) continue;
    }
    let fence = "";
    const facts: Fact[] = [];
    for (const [i, line] of lines.entries()) {
      const delimiter = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
      if (delimiter) {
        if (!fence) fence = delimiter;
        else if (delimiter.startsWith(fence)) fence = "";
        continue;
      }
      const excerpt = line.trim().replace(/^[-*+]\s+/, "");
      if (
        fence ||
        !usable(line) ||
        !/^\p{L}/u.test(excerpt) ||
        excerpt.length < 4 ||
        excerpt.length > 512 ||
        /^(?:https?:|npm |pnpm |yarn |bun |curl |git )|!\[|\]\(https?:/i.test(excerpt)
      )
        continue;
      facts.push({
        text: code(file) + " 中写道 " + code(excerpt),
        anchor: evidence(input, file, i + 1, line),
      });
      if (facts.length === 3) break;
    }
    if (!facts.length) continue;
    const decision = /architecture/i.test(file);
    const kind = decision
      ? "decision"
      : /invariants\.md|^rules\//i.test(file)
        ? "invariant"
        : "intent";
    pages.push(
      page(
        input,
        {
          kind,
          layer: "L1",
          id: idFor(kind, file),
          title:
            (decision ? "架构说明" : kind === "invariant" ? "约束说明" : "项目目标与说明") +
            " · " +
            file,
          summary: facts[0]!.text,
        },
        facts,
      ),
    );
  }
  return pages;
}

const roles: Record<string, string> = {
  api: "接口处理",
  routes: "路由分派",
  pages: "页面组织",
  components: "界面组件",
  services: "服务逻辑",
  hooks: "界面状态与复用逻辑",
  utils: "共享工具",
  lib: "可复用代码",
  db: "数据库访问",
  models: "数据模型",
  store: "状态管理",
  cli: "命令行处理",
  server: "服务端逻辑",
  client: "客户端逻辑",
  middleware: "中间件",
  scripts: "脚本任务",
};

function sourceFact(input: WikiInput, file: ScannedFile, source: string) {
  const lines = source.split(/\r?\n/);
  const symbol = extractSymbols(source, file.language).find(
    (s) => !["interface", "type", "method"].includes(s.kind),
  );
  const declaration = lines.findIndex((line) =>
    /^\s*(?:export |(?:async )?def |class |(?:pub )?fn |func |(?:public |private |internal )|function |if __name__)/.test(
      line,
    ),
  );
  const first = lines.findIndex((line) => /^\s*[^\s/#*;{}<>]/.test(line));
  const n = symbol ? symbol.startLine - 1 : declaration >= 0 ? declaration : first;
  const snippet = lines[n];
  if (!snippet?.trim() || !usable(snippet)) return;
  const anchor = evidence(input, file.path, n + 1, snippet, symbol?.qualifiedName);
  const verb = /^\s*export\b/.test(snippet) ? "导出" : "定义了";
  const text = symbol
    ? `${code(file.path)} ${verb} ${code(symbol.qualifiedName)}`
    : `从 ${code(file.path)} 的第 ${n + 1} 行查看 ${code(snippet.trim().slice(0, 100))}`;
  return { text, anchor };
}

function importFacts(input: WikiInput, edge: WikiImport, source: string, target: string) {
  const lines = source.split(/\r?\n/);
  const masked = maskLiterals(source).split(/\r?\n/);
  const line = lines.findIndex(
    (s, i) =>
      /^\s*import\s/.test(masked[i]!) &&
      s.match(/(?:\bfrom\s*|\bimport\s*)["']([^"']+)["']/)?.[1] === edge.specifier,
  );
  if (line < 0 || !usable(lines[line]!)) return;
  const imported = lines[line]!;
  const fact = {
    text: code(edge.from) + " 通过 " + code(edge.specifier) + " 引入 " + code(edge.to),
    anchor: evidence(input, edge.from, line + 1, imported),
  };
  const names = imported.match(/^\s*import\s*\{([^}]+)\}\s*from\s*["']/)?.[1];
  const defaultName = imported.match(/^\s*import\s+(\w+)\s+from\s*["']/)?.[1];
  const bindings = names ?? defaultName;
  if (!bindings) return { fact };
  const definitions = extractSymbols(target, detectLanguage(edge.to));
  const targetLines = target.split(/\r?\n/);
  for (const binding of bindings.split(",")) {
    const [name, alias] = binding.trim().split(/\s+as\s+/);
    const local = alias ?? name;
    if (!local || !/^\w+$/.test(local)) continue;
    const definition = definitions.find(
      (s) =>
        s.kind === "function" &&
        (defaultName
          ? /^\s*export\s+default\s+/.test(targetLines[s.startLine - 1]!)
          : s.qualifiedName === name),
    );
    if (!definition) continue;
    const impl = targetLines[definition.startLine - 1]!;
    if (
      !/^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|const)\s/.test(impl) ||
      !usable(impl)
    )
      continue;
    const call = new RegExp("(?:^|[=({;,]|\\breturn\\s+|\\bawait\\s+)\\s*" + local + "\\s*\\(");
    const component =
      /^[A-Z]/.test(local) && /\.[jt]sx$/.test(edge.from)
        ? new RegExp("<" + local + "(?=[\\s/>])")
        : null;
    const site = masked.findIndex((s, i) => i > line && (call.test(s) || component?.test(s)));
    if (site < 0 || !usable(lines[site]!)) continue;
    const action = call.test(masked[site]!) ? "调用" : "使用组件";
    const flow = page(
      input,
      {
        id: idFor("flow", [edge.from, edge.to, local].join("\0")),
        kind: "flow",
        layer: "L3",
        title: `${path.basename(edge.from)} ${action} ${local}`,
        summary: `${edge.from} 中${action} ${local}，对应的定义在 ${edge.to}。`,
      },
      [
        { ...fact, heading: "调用来源" },
        {
          text: `${code(edge.from)} 第 ${site + 1} 行${action} ${code(local)}`,
          anchor: evidence(input, edge.from, site + 1, lines[site]!),
          heading: "调用位置",
        },
        {
          text: `沿导入关系到 ${code(edge.to)} 查看 ${code(definition.name)} 的实现，实际输入与执行结果还需结合运行条件核对`,
          anchor: evidence(input, edge.to, definition.startLine, impl, definition.qualifiedName),
          heading: "实现与边界",
        },
      ],
    );
    flow.call = { site: 1, definition: 2, action: action + " " + local };
    return { fact, flow };
  }
  return { fact };
}

export function wikiStructure(
  input: WikiInput,
  architecture: ArchitectureModel,
  imports: readonly WikiImport[],
  intent: readonly WikiPageDraft[],
): WikiPageDraft[] {
  const sources = wikiSources(input.files);
  const groups = new Map<string, ScannedFile[]>();
  const outgoing = Map.groupBy(imports, (edge) => edge.from);
  const incoming = Map.groupBy(imports, (edge) => edge.to);
  const rank = (file: ScannedFile) =>
    (isEntry(file.path) ? 1000 : 0) +
    (incoming.get(file.path)?.length ?? 0) +
    (outgoing.get(file.path)?.length ?? 0);
  for (const file of sources.toSorted((a, b) => rank(b) - rank(a))) {
    const id = mapFileToModule(file.path, architecture.modules);
    if (!id) continue;
    const group = groups.get(id) ?? [];
    group.push(file);
    groups.set(id, group);
  }

  const modules: WikiPageDraft[] = [],
    flows: WikiPageDraft[] = [];
  const guide: Fact[] = [],
    moduleIndex: Fact[] = [],
    relations: Fact[] = [];
  const ranked = [...groups].sort(
    ([, a], [, b]) => rank(b[0]!) + b.length - rank(a[0]!) - a.length,
  );
  for (const [id, members] of ranked) {
    if (modules.length >= 12) break;
    const title = architecture.modules.find((m) => m.id === id)?.title || id;
    const name = path.basename(title).toLowerCase();
    const role = Object.hasOwn(roles, name) ? roles[name] : undefined;
    const facts: Fact[] = [];
    const links: Fact[] = [];
    for (const file of members) {
      if (facts.length >= 4) break;
      const source = input.read(file.path);
      if (!source) continue;
      const fact = sourceFact(input, file, source);
      if (!fact) continue;
      facts.push(fact);
      if (!["ts", "tsx", "js", "jsx"].includes(file.language) || links.length >= 2) continue;
      for (const edge of outgoing.get(file.path) ?? []) {
        if (!/\.[cm]?[jt]sx?$/.test(edge.to)) continue;
        const target = input.read(edge.to);
        if (!target) continue;
        const match = importFacts(input, edge, source, target);
        if (!match) continue;
        if (match.flow && flows.length < 5 && !flows.some((f) => f.id === match.flow!.id)) {
          flows.push(match.flow);
          match.fact.text += "，可在 [[" + match.flow.id + "]] 核对调用位置";
        }
        links.push(match.fact);
        if (links.length >= 2) break;
      }
    }
    const first = facts[0];
    if (!first) continue;
    const summary = (role ? `按目录名推断，这组代码涉及${role}，` : "") + first.text + "。";
    const moduleId = idFor("module", id);
    if (links[0]) {
      links[0].heading = "文件之间的联系";
      relations.push({ text: links[0].text, anchor: links[0].anchor });
    }
    modules.push(
      page(input, { kind: "module", layer: "L2", id: moduleId, title, summary }, [
        { ...first, heading: "职责与阅读起点", text: summary.slice(0, -1) },
        ...facts.slice(1),
        ...links,
      ]),
    );
    moduleIndex.push({
      text:
        `[[${moduleId}]] 的阅读起点是 ${code(first.anchor.path)}` +
        (role ? "，按目录名推断可从这里了解" + role : ""),
      anchor: first.anchor,
    });
    if (isEntry(first.anchor.path) || guide.length === 0) {
      guide.push({
        text:
          `打开 ${code(first.anchor.path)}` +
          (first.anchor.sym ? "，先读 " + code(first.anchor.sym) : "") +
          `，再对照 [[${moduleId}]] 中的相关文件`,
        anchor: first.anchor,
      });
    }
  }

  const entities: Fact[] = [];
  // Only show declarations with actual fields. A type name alone is not a domain model.
  for (const file of sources
    .filter((f) => f.language === "ts")
    .sort((a, b) => (incoming.get(b.path)?.length ?? 0) - (incoming.get(a.path)?.length ?? 0))) {
    if (entities.length >= 5) break;
    const source = input.read(file.path);
    if (!source) continue;
    const lines = source.split(/\r?\n/);
    const masked = maskLiterals(source).split(/\r?\n/);
    for (const symbol of extractSymbols(source, file.language)) {
      if (symbol.kind !== "type" && symbol.kind !== "interface") continue;
      const first = symbol.startLine - 1;
      if (!/^export\s+(?:type|interface)\s+\w+\s*(?:=\s*)?\{\s*$/.test(masked[first] ?? ""))
        continue;
      const fields: string[] = [];
      let end = first + 1;
      for (; end < Math.min(first + 24, masked.length); end++) {
        const line = masked[end]!;
        const field = line.match(/^\s+(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:/)?.[1];
        if (field) fields.push(field);
        if (/[{}]/.test(line) || fields.length === 4) break;
      }
      if (fields.length < 2) continue;
      const snippet = lines.slice(first, end + 1).join("\n");
      if (snippet.length > 2000 || !lines.slice(first, end + 1).every(usable)) continue;
      entities.push({
        text:
          code(symbol.qualifiedName) +
          " 在 " +
          code(file.path) +
          " 中声明了 " +
          fields.map(code).join("、") +
          " 等字段",
        anchor: {
          ...evidence(input, file.path, symbol.startLine, snippet, symbol.qualifiedName),
          range: [symbol.startLine, Math.min(end + 1, lines.length)],
        },
      });
      break;
    }
  }
  const overview: Fact[] = [];
  for (const doc of intent) {
    const anchor = doc.anchors[0];
    if (anchor?.type === "code")
      overview.push({
        text: `可从 [[${doc.id}]] 核对项目目标和使用说明`,
        anchor,
      });
  }
  if (overview[0]) overview[0].heading = "项目说明与约束";
  const pages: WikiPageDraft[] = [];
  if (moduleIndex[0] && guide[0]) {
    const first = moduleIndex[0];
    if (relations[0]) relations[0].heading = "可核对的导入关系";
    const summary = `从 ${first.anchor.path} 开始，按源码目录${relations.length ? "和实际导入关系" : ""}阅读主要模块。`;
    overview.push(
      {
        heading: "代码结构",
        text: "先读 [[architecture]]，从 " + code(first.anchor.path) + " 所在的模块开始",
        anchor: first.anchor,
      },
      ...moduleIndex.slice(0, 4),
    );
    overview.push({
      heading: "推荐阅读顺序",
      text: "沿 [[tour.entry]] 定位候选入口，核对 " + code(guide[0].anchor.path) + " 中的实现",
      anchor: guide[0].anchor,
    });
    pages.push(
      page(
        input,
        { id: "architecture", kind: "architecture", layer: "L2", title: "架构与核心模块", summary },
        [...moduleIndex, ...relations.slice(0, 5)],
      ),
    );
    pages.push(
      page(
        input,
        {
          id: "tour.entry",
          kind: "tour",
          layer: "L5",
          title: "入口与阅读导览",
          summary: "从 " + guide[0].anchor.path + " 开始，逐个核对候选入口与相邻模块。",
        },
        guide.slice(0, 6),
      ),
    );
  }
  if (entities[0]) {
    entities[0].heading = "从类型声明了解数据";
    pages.push(
      page(
        input,
        {
          kind: "entity",
          id: "data.types",
          layer: "L4",
          title: "关键数据结构",
          summary: "从源码中的类型声明核对数据字段。字段含义和运行时约束仍需结合调用位置判断。",
        },
        entities,
      ),
    );
    overview.push({
      heading: "数据结构",
      text: "查看 [[data.types]]，从 " + code(entities[0].anchor.path) + " 中的声明了解字段",
      anchor: entities[0].anchor,
    });
  }
  for (const flow of flows) {
    const anchor = flow.anchors[1];
    if (anchor?.type === "code")
      overview.push({
        ...(flow === flows[0] ? { heading: "关键调用" } : {}),
        text: `[[${flow.id}]] 从 ${code(anchor.path)} 的第 ${anchor.range[0]} 行追到相应实现`,
        anchor,
      });
  }
  if (overview.length)
    pages.unshift(
      page(
        input,
        {
          id: "overview",
          kind: "overview",
          layer: "L0",
          title: "仓库总览",
          summary:
            intent.find((p) => p.kind === "intent")?.summary ??
            pages[0]?.summary ??
            intent[0]!.summary,
        },
        overview,
      ),
    );
  return [...pages, ...modules, ...flows];
}
