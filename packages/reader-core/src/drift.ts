import type { ActualDependencyEdge, ArchitectureModel, ModuleDefinition } from "./types.ts";

export function matchGlob(pattern: string, filePath: string): boolean {
  const tokens = pattern.match(/\*\*\/|\*\*|\*|\?|[\s\S]/g) ?? [];
  const regex = tokens
    .map((token) => {
      switch (token) {
        case "**/":
          return "(?:.*/)?";
        case "**":
          return ".*";
        case "*":
          return "[^/]*";
        case "?":
          return "[^/]";
        default:
          return token.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
      }
    })
    .join("");
  return new RegExp("^" + regex + "$", "u").test(filePath);
}
export function mapFileToModule(
  filePath: string,
  modules: readonly ModuleDefinition[],
): string | null {
  return modules.find((m) => m.paths.some((p) => matchGlob(p, filePath)))?.id ?? null;
}
export function dependencyRules(architecture: ArchitectureModel) {
  const rules = architecture.rules
    .map((rule) => {
      const allow = "allow" in rule;
      const text = allow ? rule.allow : rule.forbid;
      const parts = text.split("->").map((s) => s.trim());
      if (parts.length !== 2 || !parts[0] || !parts[1])
        throw new TypeError("Expected a dependency rule of the form source -> target");
      return { allow, text, from: parts[0], to: parts[1] };
    })
    .sort((a, b) => compare(a.text, b.text));
  const layers = architecture.layers ?? [];
  const ranks = new Map(architecture.modules.map((m) => [m.id, layers.indexOf(m.layer ?? m.id)]));
  const matching = (from: string, to: string) =>
    rules.filter((r) => matchGlob(r.from, from) && matchGlob(r.to, to));
  function violatedRule(edge: ActualDependencyEdge) {
    const applicable = matching(edge.from, edge.to);
    const forbid = applicable.find((r) => !r.allow);
    const source = ranks.get(edge.from) ?? -1,
      target = ranks.get(edge.to) ?? -1;
    return forbid
      ? "forbid: " + forbid.text
      : !applicable.length && target >= 0 && source > target
        ? "layers: " + layers[source] + " -> " + layers[target]
        : null;
  }
  return { matching, violatedRule };
}
export function computeArchitectureDrift(
  architecture: ArchitectureModel,
  actualEdges: readonly ActualDependencyEdge[],
) {
  const { matching, violatedRule } = dependencyRules(architecture);
  const convergent: ActualDependencyEdge[] = [];
  const divergent: (ActualDependencyEdge & { violatedRule: string })[] = [];
  const absent: { from: string; to: string; rule: string }[] = [];
  const edges = [...actualEdges].sort(
    (a, b) => compare(a.from, b.from) || compare(a.to, b.to) || compare(a.confidence, b.confidence),
  );
  for (const edge of edges) {
    const violation = violatedRule(edge);
    if (violation) divergent.push({ ...edge, violatedRule: violation });
    else convergent.push(edge);
  }
  const ids = architecture.modules.map((m) => m.id).sort();
  for (const from of ids)
    for (const to of ids) {
      if (from === to || edges.some((e) => e.from === from && e.to === to)) continue;
      const applicable = matching(from, to);
      const allow = applicable.find((r) => r.allow);
      if (allow && applicable.every((r) => r.allow)) absent.push({ from, to, rule: allow.text });
    }
  return {
    convergent,
    divergent,
    absent,
    summary: { convergent: convergent.length, divergent: divergent.length, absent: absent.length },
  };
}
export function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
