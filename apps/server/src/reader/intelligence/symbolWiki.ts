import { maskLiterals } from "@taskforge-reader/analyzer";
import type {
  ReaderCodeEvidence,
  ReaderCodeQuery,
  ReaderCodeResult,
  ReaderCodeSnapshot,
  ReaderSymbolWiki,
} from "@t3tools/contracts";
import { declaration, tokenAt, type IndexedSource } from "./declarations.ts";
import { languageService } from "./languages.ts";
import { digest, isTestLikePath, languageOf, revisionLookup } from "./snapshot.ts";
import { makeEvidence, type Candidate, type IndexStore } from "./store.ts";

type Position = NonNullable<ReaderCodeQuery["at"]>;
export type SemanticResult = {
  state: ReaderCodeResult["semantic"];
  candidates: Candidate[];
  scope?: string;
};
type Navigation = (
  operation: "definition" | "references" | "incomingCalls" | "outgoingCalls",
  at: Position,
) => Promise<SemanticResult>;
type Explanation = NonNullable<ReaderSymbolWiki["explanation"]>;
type Result = Omit<ReaderCodeResult, "status" | "nextOffset">;
const explanationVersion = { model: "local-rules-v2", prompt: "direct-sites-v2", schema: 2 };

function checkedEvidence(store: IndexStore, hit: Candidate, originOverride?: IndexedSource) {
  const source =
    store.source(hit.path) ??
    (originOverride && originOverride.path === hit.path ? originOverride : undefined);
  if (!source) return null;
  const line = source.text.split(/\r\n?|\n/)[hit.line - 1];
  if (!line || hit.column < 1 || hit.column > line.length) return null;
  return makeEvidence(source, hit);
}

function explain(
  definition: ReaderCodeEvidence,
  sites: ReaderCodeEvidence[],
  evidence: ReaderCodeEvidence[],
  identity: string,
  cache: Map<string, Explanation>,
) {
  const key = digest(
    JSON.stringify([explanationVersion, identity, definition.fileHash, sites, evidence]),
  );
  const previous = cache.get(key);
  if (previous) return previous;
  const facts: Explanation["facts"][number][] = [];
  const caps: Record<Explanation["facts"][number]["kind"], number> = {
    documentation: 2,
    calls: 6,
    returns: 3,
    member: 10,
    caller: 1,
  };
  for (const item of sites) {
    const kind =
      item.relation === "return"
        ? "returns"
        : item.relation === "documentation"
          ? "documentation"
          : item.relation === "member"
            ? "member"
            : "calls";
    if (
      facts.some(
        (fact) =>
          fact.kind === kind &&
          ((fact.evidence.startLine === item.startLine && fact.evidence.column === item.column) ||
            (kind === "calls" && fact.evidence.name === item.name)),
      )
    )
      continue;
    if (facts.filter((fact) => fact.kind === kind).length < caps[kind])
      facts.push({ kind, evidence: item });
  }
  for (const item of evidence) {
    if (item.relation === "incomingCalls" && item.confidence === "semantic" && item.name) {
      facts.push({ kind: "caller", evidence: item });
      break;
    }
  }
  const explanation = { key, facts };
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  cache.set(key, explanation);
  return explanation;
}

export async function symbolWiki(
  store: IndexStore,
  snapshot: ReaderCodeSnapshot,
  configs: readonly string[],
  input: ReaderCodeQuery,
  signal: AbortSignal,
  navigate: Navigation,
  cache: Map<string, Explanation>,
  originOverride?: IndexedSource,
): Promise<Result> {
  const at = input.at;
  const origin = at ? (store.source(at.path) ?? originOverride) : undefined;
  const name = input.query;
  const provider =
    origin && languageService(origin.language, snapshot.workspaceRoot, configs, origin.path);
  let unavailable: Result = {
    semantic: "not-requested",
    coverage: "unavailable",
    evidence: [],
    ...(provider ? { service: provider.info } : {}),
  };
  if (!at || !origin) return { ...unavailable, symbolIssue: "unindexed" };
  const root = snapshot.workspaceRoot;
  if (!input.symbol || input.symbol.fileHash !== digest(origin.text) || !tokenAt(origin, at, name))
    return { ...unavailable, symbolIssue: "changed" };
  const details = input.symbol.phase === "details";
  let position = at;
  let source: IndexedSource = origin;
  let parsed = await declaration(root, source, position, signal);
  let semantic: Result["semantic"] = "not-requested";
  let resolved = false;
  let ambiguous = Boolean(parsed?.overloaded);
  if (details && !ambiguous) {
    const definitions = await navigate("definition", at);
    semantic = definitions.state;
    if (definitions.scope) unavailable = { ...unavailable, semanticScope: definitions.scope };
    const hit = definitions.candidates[0];
    ambiguous = definitions.candidates.length > 1;
    if (!parsed && ambiguous) return { ...unavailable, semantic, symbolIssue: "ambiguous" };
    if (!parsed && hit) {
      const target = store.source(hit.path);
      if (target && tokenAt(target, hit, name)) {
        position = hit;
        source = target;
        parsed = await declaration(root, source, position, signal);
        resolved = parsed !== null;
        ambiguous = Boolean(parsed?.overloaded);
      }
    }
  }
  const evidence: ReaderCodeEvidence[] = [];
  function collect(hits: Candidate[], relation: string, max?: number) {
    const limit = max ?? (relation === "candidate" ? 18 : 12);
    const count = evidence.length;
    for (const hit of hits) {
      if (evidence.length - count >= limit) break;
      const item = checkedEvidence(
        store,
        {
          ...hit,
          relation: hit.relation === "candidate" ? "candidate" : relation,
        },
        originOverride,
      );
      if (
        item &&
        !evidence.some(
          (other) =>
            other.path === item.path &&
            other.startLine === item.startLine &&
            other.column === item.column &&
            (item.relation === "candidate" ||
              (other.relation === item.relation &&
                other.callSite?.path === item.callSite?.path &&
                other.callSite?.line === item.callSite?.line &&
                other.callSite?.column === item.callSite?.column)),
        )
      )
        evidence.push(item);
    }
  }
  function candidates() {
    const matches = new Map<string, { hit: Candidate; rank: number }>();
    const masked = new Map<string, string[]>();
    for (const operation of ["definition", "incomingCalls", "references"] as const) {
      for (const hit of store.query(operation, name, 0, 120)) {
        if (
          hit.name !== name ||
          (hit.path === position.path &&
            hit.line === position.line &&
            hit.column === position.column)
        )
          continue;
        const key = JSON.stringify([hit.path, hit.line, hit.column]);
        if (matches.has(key)) continue;
        const language = languageOf(hit.path);
        let kind = operation === "definition" ? 3 : operation === "incomingCalls" ? 2 : 1;
        if (operation === "references") {
          let lines = masked.get(hit.path);
          if (!lines) {
            lines = maskLiterals(store.source(hit.path)?.text ?? "").split(/\r?\n/);
            masked.set(hit.path, lines);
          }
          const line = lines[hit.line - 1] ?? "";
          const offset = hit.column - 1;
          if (!line.startsWith(name, offset)) kind = 0;
          else if (language === "go" && /^\s*func\s+(?:\([^)]*\)\s*)?$/.test(line.slice(0, offset)))
            kind = 3;
          else if (/^\s*\(/.test(line.slice(offset + name.length))) kind = 2;
        }
        const rank =
          (kind > 0 ? 16 : 0) +
          (kind > 0 && !isTestLikePath(hit.path) ? 32 : 0) +
          (kind > 0 && language === source.language ? 8 : 0) +
          2 * kind +
          Number(hit.path === position.path);
        matches.set(key, { hit, rank });
      }
    }
    const sorted = Array.from(matches.values()).sort((a, b) => b.rank - a.rank);
    // Spread candidates across files first (max 2 per file) so one noisy file doesn't hide other callers.
    const perFile = new Map<string, number>();
    const primary: Candidate[] = [];
    const overflow: Candidate[] = [];
    for (const { hit } of sorted) {
      const seen = perFile.get(hit.path) ?? 0;
      perFile.set(hit.path, seen + 1);
      if (seen < 2) primary.push(hit);
      else overflow.push(hit);
    }
    return [...primary, ...overflow];
  }
  if (!parsed && !resolved) {
    if (details) collect(candidates(), "candidate", 6);
    return { ...unavailable, symbolIssue: "unresolved", semantic, evidence };
  }
  const lines = source.text.split(/\r\n?|\n/);
  const start = parsed?.start ?? position.line;
  const end = parsed?.end ?? position.line;
  const provenance = parsed
    ? /^(java|type)script/.test(source.language)
      ? "typescript-ast"
      : "tree-sitter"
    : "lsp";
  const definition = makeEvidence(
    source,
    {
      path: source.path,
      line: start,
      column: position.column,
      name,
      relation: "definition",
      provenance,
      confidence: parsed ? "syntax" : "semantic",
    },
    end - start + 1,
  )!;
  const identity = digest(
    JSON.stringify([
      snapshot.workspaceRoot,
      snapshot.commit,
      snapshot.id,
      snapshot.contentHash,
      source.path,
      source.hash,
      position.line,
      position.column,
      name,
      start,
      end,
    ]),
  );
  const sites: ReaderCodeEvidence[] = [];
  if (details) {
    for (const site of parsed?.sites ?? []) {
      const item = makeEvidence(
        source,
        {
          ...site,
          path: source.path,
          provenance,
          confidence: "syntax",
        },
        site.end - site.line + 1,
      );
      if (item) sites.push(item);
    }
    for (const operation of ["references", "incomingCalls", "outgoingCalls"] as const) {
      signal.throwIfAborted();
      if (ambiguous) break;
      const result = await navigate(operation, position);
      if (semantic !== "used") semantic = result.state;
      if (result.state === "used") collect(result.candidates, operation);
      else if (operation === "references") collect(candidates(), "candidate");
      else if (
        operation === "incomingCalls" &&
        !evidence.some((item) => item.relation === "candidate")
      ) {
        collect(
          store.query(operation, name, 0, 12).filter((hit) => hit.name === name),
          "candidate",
        );
      }
    }
  }
  const dirtyHash =
    details && input.includeRevision
      ? await revisionLookup(root, snapshot.commit, [source.path], signal)
      : undefined;
  const wiki: ReaderSymbolWiki = {
    identity,
    position: { path: position.path, line: position.line, column: position.column },
    definition: dirtyHash ? { ...definition, dirtyHash: dirtyHash(source) } : definition,
    language: source.language,
    signature: parsed && parsed.signature.length <= 2000 ? parsed.signature : "",
    parameters:
      parsed?.parameters != null && parsed.parameters.length <= 1200 ? parsed.parameters : null,
    returns: parsed?.returns && parsed.returns.length <= 600 ? parsed.returns : null,
    code: (parsed?.code ?? lines[start - 1] ?? "").slice(0, 8000).replace(/[\uD800-\uDBFF]$/u, ""),
    ...(details ? { explanation: explain(definition, sites, evidence, identity, cache) } : {}),
  };
  return {
    ...unavailable,
    wiki,
    ...(ambiguous ? { symbolIssue: "ambiguous" } : {}),
    evidence,
    semantic,
    coverage: semantic === "used" ? "semantic-partial" : "syntax-candidates",
  };
}
