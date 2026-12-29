import type { AnchorStatus, ModelLayer, WikiPageDraft } from "./types.ts";
export type WikiQualityRule = "Q1" | "Q2" | "Q3" | "Q5" | "Q6_auto" | "Q7" | "Q8" | "Q10_auto";
export interface WikiQualityOptions {
  requiredLayers?: readonly ModelLayer[];
  requiredSections?: readonly string[];
  // Markers [^1], [^2], ... refer to the corresponding entries in the page's anchors.
  resolutions?: Readonly<Record<string, readonly AnchorStatus[]>>;
  glossary?: readonly string[];
  modules?: readonly string[];
  codeIdentifiers?: readonly string[];
}
export interface WikiViolation {
  rule: WikiQualityRule;
  pageId: string | null;
  message: string;
}
const rules: WikiQualityRule[] = ["Q1", "Q2", "Q3", "Q5", "Q6_auto", "Q7", "Q8", "Q10_auto"];
function diagramNames(source: string) {
  const names = new Set<string>();
  for (const match of source.matchAll(
    /^\s*(?:participant|actor|class|entity|state)\s+([\w.]+)|(?:^|\n|;)\s*([\w.]+)\s*(?=[[({]|[-=.]+>)|[-=.]+>+\s*([\w.]+)|^\s*([\w.]+)\s*->>?\+?([\w.]+):/gm,
  )) {
    for (const name of match.slice(1)) if (name) names.add(name);
  }
  return names;
}
export function checkWikiQuality(
  pages: readonly WikiPageDraft[],
  options: WikiQualityOptions = {},
) {
  const violations: WikiViolation[] = [];
  const issue = (rule: WikiQualityRule, pageId: string | null, message: string) =>
    violations.push({ rule, pageId, message });
  const ids = new Map<string, WikiPageDraft>();
  for (const p of pages)
    for (const id of [p.id, ...p.aliases]) {
      if (ids.has(id)) issue("Q1", p.id, "Duplicate page id or alias: " + id);
      ids.set(id, p);
    }
  if (options.requiredSections === undefined) {
    for (const kind of ["intent", "architecture", "flow", "tour"] as const) {
      if (!pages.some((page) => page.kind === kind)) issue("Q1", null, "Missing section " + kind);
    }
  }
  if (!pages.some((p) => p.kind === "overview")) issue("Q1", null, "Missing overview");
  for (const layer of options.requiredLayers ?? ["L1", "L2", "L3", "L4"])
    if (!pages.some((p) => p.layer === layer)) issue("Q1", null, "Missing layer " + layer);
  for (const section of options.requiredSections ?? [])
    if (!ids.has(section)) issue("Q1", null, "Missing section " + section);
  const incoming = new Set<string>(),
    vocabulary = new Set([...(options.modules ?? []), ...(options.glossary ?? [])]);
  const spellings = new Map(
    [...(options.codeIdentifiers ?? []), ...vocabulary].map((name) => [name.toLowerCase(), name]),
  );
  let total = 0;
  const uncited: { pageId: string; text: string }[] = [];
  for (const p of pages) {
    if (
      !p.title?.trim() ||
      !p.layer ||
      !p.status ||
      !p.summary?.trim() ||
      !p.relevantFiles?.some((f) => f.trim()) ||
      !p.provenance?.author ||
      (p.provenance.author === "ai" && !p.provenance.model)
    )
      issue("Q1", p.id, "Incomplete page header");
    let parent = p.parentId,
      depth = 1;
    while (parent && depth <= 3) {
      depth++;
      const ancestor = ids.get(parent);
      if (!ancestor) {
        issue("Q1", p.id, "Unknown parent: " + parent);
        break;
      }
      parent = ancestor.parentId;
    }
    if (depth > 3) issue("Q1", p.id, "Page exceeds three levels");
    const markdown = p.body
      .replace(
        /^\s*\x60{3,}mermaid[^\n]*\n([\s\S]*?)^\s*\x60{3,}[ \t]*$/gm,
        (_, source: string) => {
          for (const tag of ["(?:title|accTitle|标题)", "(?:legend|图例)", "(?:sources?|来源)"]) {
            if (
              !new RegExp("^\\s*(?:%%\\s*)?" + tag + "(?:\\s*[:：]\\s*|\\s+)\\S", "im").test(source)
            )
              issue("Q6_auto", p.id, "Missing diagram metadata: " + tag);
          }
          const local = new Set(
            Array.from(
              source.matchAll(
                /^\s*(?:participant )?(n\d+)(?=[[({]| as )|^\s*state "[^"]+" as (n\d+)|^\s*subgraph (g\d+)(?=\[)/gm,
              ),
              (m) => m[1] ?? m[2] ?? m[3],
            ),
          );
          for (const name of diagramNames(source))
            if (!vocabulary.has(name) && !local.has(name))
              issue("Q6_auto", p.id, "Unknown diagram identifier: " + name);
          return "\n";
        },
      )
      .replace(/^\s*\x60{3,}[^\n]*\n[\s\S]*?^\s*\x60{3,}[ \t]*$/gm, "\n");
    for (const m of markdown.matchAll(/\[\[([^\]\n]+)\]\]/g)) {
      const dest = ids.get(m[1]!);
      if (!dest) issue("Q5", p.id, "Unknown link: " + m[1]);
      else if (dest.id !== p.id) incoming.add(dest.id);
    }
    const prose = markdown
      .replace(/^- \[\[[^\]\n]+\]\] · .*$/gm, "")
      .replace(/^\|.*\|\n(?=\|[ :|-]+\|$)/gm, "")
      .replace(/\[\[[^\]\n]+\]\]/g, "")
      .replace(/\x60[^\x60\n]*\x60/g, "")
      .replace(/^#{1,6}\s+.*$/gm, "");
    for (const m of markdown.matchAll(/\[\^(\d+)\]/g))
      if (!p.anchors[Number(m[1]) - 1]) issue("Q3", p.id, "Unknown citation " + m[0]);
    p.anchors.forEach((a, i) => {
      const status = options.resolutions?.[p.id]?.[i] ?? (a.type === "code" ? a.status : undefined);
      if (!status || status === "lost") issue("Q3", p.id, "Unresolved citation " + (i + 1));
      if (a.type === "code") {
        const [start, end] = a.range;
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          start < 1 ||
          end < start ||
          end - start >= 200
        )
          issue("Q3", p.id, "Invalid citation range " + (i + 1));
      }
    });
    // Attach citations written after terminal punctuation to the preceding sentence.
    const sentences = prose
      // The model supplies one set of sources per table row, including multi-sentence cells.
      .replace(/^\|.*\|$/gm, (row) => row.replace(/[。！？.!?]/g, " "))
      .replace(/([。！？.!?])([”’」』])(?:[。！？.!?])?(?=[ \t]*\[\^\d+\])/g, "$2$1")
      .replace(/([。！？.!?])([ \t]*(?:\[\^\d+\][ \t]*)+)/g, "$2$1")
      .split(/[。！？!?]|\.(?=\s|$)|\n+/);
    for (const sentence of sentences) {
      if (!/[\p{L}]/u.test(sentence)) continue;
      total++;
      if (!/\[\^\d+\]/.test(sentence)) uncited.push({ pageId: p.id, text: sentence.trim() });
    }
    const paragraphs = markdown
      .trim()
      .split(/\n\s*\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith("#"));
    if (/NaN-NaN|\b(?:TODO|TBD|FIXME)\b|\uFFFD/.test(p.body))
      issue("Q7", p.id, "Placeholder or damaged text");
    const nonemptyLines = p.body
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (
      nonemptyLines.some(
        (line, i) =>
          /^#{1,6}\s/.test(line) &&
          (i === nonemptyLines.length - 1 || /^#{1,6}\s/.test(nonemptyLines[i + 1]!)),
      )
    ) {
      issue("Q7", p.id, "Empty section");
    }
    if (new Set(paragraphs).size !== paragraphs.length) issue("Q7", p.id, "Repeated paragraph");
    const han = (prose.match(/\p{Script=Han}/gu) ?? []).length,
      letters = (prose.match(/\p{L}/gu) ?? []).length;
    if (!han || han * 2 < letters) issue("Q10_auto", p.id, "Expected primarily Chinese prose");
    for (const match of markdown.matchAll(/\x60([^\x60\n]+)\x60/g)) {
      for (const token of match[1]!.match(/[a-zA-Z_$][\w$]*/g) ?? []) {
        const canonical = spellings.get(token.toLowerCase());
        if (canonical && canonical !== token)
          issue("Q10_auto", p.id, "Expected identifier spelling: " + canonical);
      }
    }
    const limits =
      p.kind === "overview"
        ? ([600, 3600] as const)
        : p.kind === "module" || p.kind === "flow"
          ? ([500, 3600] as const)
          : null;
    if (
      limits &&
      (han < limits[0] || han > limits[1]) &&
      !pages.some((child) => child.parentId && ids.get(child.parentId)?.id === p.id)
    )
      issue("Q8", p.id, "Length outside the recommended range");
    if (
      !limits &&
      paragraphs.some(
        (s) =>
          /^[-*] /m.test(s) && s.split(/\n(?=[-*] )/).some((item) => item.split("\n").length > 3),
      )
    )
      issue("Q8", p.id, "List entry exceeds three lines");
  }
  for (const p of pages)
    if (p.kind !== "overview" && !incoming.has(p.id)) issue("Q5", p.id, "No incoming page link");
  if (total && (total - uncited.length) / total < 0.95)
    for (const sentence of uncited)
      issue("Q2", sentence.pageId, "Missing citation: " + sentence.text);
  return {
    passed: violations.length === 0,
    rules: rules.map((rule) => ({ rule, passed: !violations.some((v) => v.rule === rule) })),
    violations,
  };
}
