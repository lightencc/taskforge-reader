import { compare, dependencyRules, mapFileToModule, matchGlob } from "./drift.ts";
import type { ActualDependencyEdge, DependencyRule, ModuleDefinition } from "./types.ts";

type Edge = Readonly<ActualDependencyEdge> & { readonly paths: readonly string[] };
interface Snapshot {
  readonly architecture: {
    readonly modules: readonly Readonly<ModuleDefinition>[];
    readonly layers?: readonly string[];
    readonly rules: readonly Readonly<DependencyRule>[];
  };
  readonly edges: readonly Edge[];
}
interface Change {
  readonly path: string;
  readonly oldPath?: string;
  readonly additions: number;
  readonly deletions: number;
}
interface Evidence {
  readonly id: string;
  readonly title: string;
  readonly paths: readonly string[];
}
export interface ProjectionInput {
  readonly base: string;
  readonly head: string;
  readonly before: Snapshot;
  readonly after: Snapshot;
  readonly changes: readonly (Change & { readonly hotspot: number })[];
  readonly invariants: readonly (Evidence & { readonly scope: readonly string[] })[];
  readonly flows: readonly Evidence[];
  readonly warnings: readonly string[];
}
export interface RiskWeights {
  readonly invariant: number;
  readonly violation: number;
  readonly hotspot: number;
  readonly churn: number;
  readonly missingTests: number;
}
export const DEFAULT_RISK_WEIGHTS: RiskWeights = Object.freeze({
  invariant: 30,
  violation: 40,
  hotspot: 15,
  churn: 10,
  missingTests: 5,
});
interface ModuleHeat {
  id: string;
  files: number;
  additions: number;
  deletions: number;
}
export interface ProjectionReport {
  readonly base: string;
  readonly head: string;
  readonly warnings: readonly string[];
  readonly weights: RiskWeights;
  readonly level: "high" | "medium" | "low" | null;
  readonly modules: readonly Readonly<ModuleHeat>[];
  readonly added: readonly (Edge & { readonly violatedRule?: string })[];
  readonly removed: readonly Edge[];
  readonly invariants: readonly Evidence[];
  readonly flows: readonly Evidence[];
  readonly files: readonly (Change & {
    readonly module: string;
    readonly score: number | null;
    readonly factors: RiskWeights | null;
  })[];
}

function pair(edge: ActualDependencyEdge) {
  return edge.from + "\0" + edge.to;
}
function difference(edges: readonly Edge[], other: readonly Edge[]) {
  const existing = new Set(other.map(pair));
  const confidence = { authoritative: 3, heuristic: 2, "directory-fallback": 1 };
  const unique = new Map<string, Edge>();
  for (const edge of edges) {
    const key = pair(edge);
    if (existing.has(key)) continue;
    const previous = unique.get(key);
    unique.set(key, {
      ...(previous && confidence[previous.confidence] > confidence[edge.confidence]
        ? previous
        : edge),
      paths: [...new Set([...(previous?.paths ?? []), ...edge.paths])].sort(),
    });
  }
  return [...unique.values()].sort((a, b) => compare(pair(a), pair(b)));
}

const source = /\.(?:[cm]?[jt]sx?|rs|psm?1|py|sh|bash)$/i;
const test = /(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:^|[/._-])(?:tests?|spec)[._-][^/]*$/i;

export function projectChanges(
  input: ProjectionInput,
  options: { readonly ranking?: boolean; readonly weights?: Partial<RiskWeights> } = {},
): ProjectionReport {
  const { before, after, base, head, warnings } = input;
  const ranking = options.ranking ?? true;
  const weights = { ...DEFAULT_RISK_WEIGHTS, ...options.weights };
  if (Object.values(weights).some((w) => !Number.isFinite(w) || w < 0))
    throw new RangeError("Risk weights must be finite and nonnegative");

  const removed = difference(before.edges, after.edges);
  const { violatedRule } = dependencyRules(after.architecture);
  const added: ProjectionReport["added"] = difference(after.edges, before.edges).map((edge) => {
    const rule = violatedRule(edge);
    return rule ? { ...edge, violatedRule: rule } : edge;
  });

  const heat = new Map<string, ModuleHeat>();
  const changes = input.changes
    .toSorted((a, b) => compare(a.path, b.path))
    .map(({ path, oldPath, additions, deletions, hotspot }) => {
      const previous = mapFileToModule(oldPath ?? path, before.architecture.modules);
      const current = mapFileToModule(path, after.architecture.modules);
      const removedOnly = !oldPath && additions === 0 && deletions > 0;
      const module = (removedOnly ? (previous ?? current) : (current ?? previous)) ?? "(unmapped)";
      const totals = heat.get(module) ?? { id: module, files: 0, additions: 0, deletions: 0 };
      totals.files++;
      totals.additions += additions;
      totals.deletions += deletions;
      heat.set(module, totals);
      const file = { path, ...(oldPath && { oldPath }), module, additions, deletions };
      return { file, hotspot, previous, current };
    });

  function affected(nodes: readonly (Evidence & { readonly scope?: readonly string[] })[]) {
    return nodes
      .flatMap(({ id, title, paths, scope }) => {
        const anchors = new Set(paths);
        const matches = changes
          .filter(
            ({ file: { path, oldPath }, previous, current }) =>
              anchors.has(path) ||
              (oldPath && anchors.has(oldPath)) ||
              scope?.some((glob) =>
                [path, oldPath, previous, current].some((s) => s && matchGlob(glob, s)),
              ),
          )
          .map((c) => c.file.path);
        return matches.length ? [{ id, title, paths: matches }] : [];
      })
      .sort((a, b) => compare(a.id, b.id));
  }
  const invariants = affected(input.invariants);
  const flows = affected(input.flows);
  const modules = [...heat.values()].sort((a, b) => compare(a.id, b.id));
  const facts = { base, head, warnings, weights, modules, added, removed, invariants, flows };
  if (!ranking) {
    const files = changes.map(({ file }) => ({ ...file, score: null, factors: null }));
    return { ...facts, level: null, files };
  }

  const touched = new Set(invariants.flatMap((node) => node.paths));
  const violations = added.filter((edge) => edge.violatedRule);
  const importers = new Set(violations.flatMap((edge) => edge.paths));
  const tested = new Set(
    changes
      .filter(({ file }) => file.additions > 0 && source.test(file.path) && test.test(file.path))
      .map(({ file }) => file.module),
  );
  const files = changes.map(({ file, hotspot }) => {
    const { path, module, additions, deletions } = file;
    const churn = additions + deletions;
    const factors = {
      invariant: touched.has(path) ? weights.invariant : 0,
      violation: importers.has(path) ? weights.violation : 0,
      hotspot: weights.hotspot * (hotspot / (hotspot + 1000)),
      churn: weights.churn * (churn / (churn + 100)),
      missingTests:
        source.test(path) && !test.test(path) && !tested.has(module) ? weights.missingTests : 0,
    };
    const score = Object.values(factors).reduce((sum, n) => sum + n, 0);
    return { ...file, score, factors };
  });
  files.sort((a, b) => b.score - a.score);
  const peak = Math.max(files[0]?.score ?? 0, violations.length ? weights.violation : 0);
  return {
    ...facts,
    level: peak >= 40 ? "high" : peak >= 20 ? "medium" : "low",
    files,
  };
}
