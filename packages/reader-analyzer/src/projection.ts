// oxlint-disable effecttsgo/node-builtin-import -- canonical repository identity for the standalone analyzer
import * as NodeFSP from "node:fs/promises";
import * as NodeTimersPromises from "node:timers/promises";
import {
  parseReaderYaml,
  validateRepoRelativePath,
  type ActualDependencyEdge,
  type ArchitectureModel,
  type DependencyRule,
} from "@taskforge-reader/core";
import { analyzeDependencies } from "./dependencies.ts";
import { checkCommits, readChanges, readCommit, type CommitFacts } from "./projectionGit.ts";
import { ignoredByReader } from "./scanner.ts";

interface Snapshot {
  readonly architecture: Readonly<ArchitectureModel>;
  readonly edges: readonly (Readonly<ActualDependencyEdge> & {
    readonly paths: readonly string[];
  })[];
}
interface Flow {
  readonly id: string;
  readonly title: string;
  readonly paths: readonly string[];
}
interface Invariant extends Flow {
  readonly scope: readonly string[];
}
interface ProjectionInput {
  readonly base: string;
  readonly head: string;
  readonly before: Snapshot;
  readonly after: Snapshot;
  readonly changes: readonly {
    readonly path: string;
    readonly oldPath?: string;
    readonly additions: number;
    readonly deletions: number;
    readonly hotspot: number;
  }[];
  readonly invariants: readonly Invariant[];
  readonly flows: readonly Flow[];
  readonly warnings: readonly string[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}
function strings(value: unknown) {
  return list(value).filter((s): s is string => typeof s === "string" && !!s.trim());
}
function title(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim() ? value : fallback;
}
function architecture(value: unknown): ArchitectureModel {
  if (!record(value)) throw new Error("Invalid architecture");
  const body = record(value.body) && !value.modules ? value.body : value;
  if (!Array.isArray(body.modules)) throw new Error("Invalid modules");
  const modules = body.modules.map((module: unknown) => {
    if (!record(module) || typeof module.id !== "string" || !strings(module.paths).length)
      throw new Error("Invalid module");
    return {
      id: module.id,
      title: title(module.title, module.id),
      summary: title(module.summary, ""),
      paths: strings(module.paths),
      ...(typeof module.layer === "string" ? { layer: module.layer } : {}),
    };
  });
  const rules = list(body.rules).map((rule): DependencyRule => {
    if (record(rule)) {
      const text = rule.forbid ?? rule.allow;
      const parts = typeof text === "string" ? text.split("->") : [];
      if (typeof text === "string" && parts.length === 2 && parts.every((id) => id.trim()))
        return "forbid" in rule ? { forbid: text } : { allow: text };
    }
    throw new Error("Invalid dependency rule");
  });
  return { modules, rules, ...(body.layers ? { layers: strings(body.layers) } : {}) };
}

function anchors(value: unknown) {
  return list(value).flatMap((anchor) => {
    const path = record(anchor) && anchor.type !== "external" ? anchor.path : anchor;
    if (typeof path !== "string") return [];
    const checked = validateRepoRelativePath(path);
    return checked.ok ? [checked.path] : [];
  });
}

function readModel(facts: CommitFacts, warnings: string[]) {
  let model: ArchitectureModel | undefined;
  let ignore: string[] | undefined;
  const invariants: Invariant[] = [],
    flows: Flow[] = [];
  for (const path of [...facts.documents.keys()].sort()) {
    if (!path.startsWith(".reader/")) continue;
    try {
      const yaml = parseReaderYaml(facts.documents.get(path)!);
      if (path.startsWith(".reader/structure/")) {
        model = architecture(yaml);
      } else if (path.startsWith(".reader/reader.")) {
        if (record(yaml)) ignore = strings(yaml.ignore);
      } else {
        const invariant = path.startsWith(".reader/intent/");
        const entries = record(yaml)
          ? (yaml.nodes ?? yaml[invariant ? "invariants" : "flows"] ?? [yaml])
          : yaml;
        for (const node of list(entries)) {
          if (!record(node) || typeof node.id !== "string") {
            warnings.push(path + ": invalid Reader node");
            continue;
          }
          const body = record(node.body) ? node.body : node;
          const paths = new Set([...anchors(node.anchors), ...anchors(body.anchors)]);
          for (const step of list(body.steps))
            if (record(step)) for (const path of anchors(step.anchors)) paths.add(path);
          const item = {
            id: node.id,
            title: title(node.title, title(body.statement, node.id)),
            paths: [...paths],
          };
          if (invariant) invariants.push({ ...item, scope: strings(body.scope ?? node.scope) });
          else flows.push(item);
        }
      }
    } catch {
      warnings.push(path + ": invalid Reader model");
    }
  }
  return { model, ignore, invariants, flows };
}

function snapshot(
  facts: CommitFacts,
  model: ArchitectureModel | undefined,
  ignore: readonly string[],
  warnings: string[],
): Snapshot {
  const paths = new Map<string, Set<string>>();
  const files = [...facts.files.values()].filter(
    (file) => !file.path.startsWith(".reader/") && !ignoredByReader(file.path, ignore),
  );
  const result = analyzeDependencies(
    {
      readSource(path) {
        const value = facts.documents.get(path);
        if (value === undefined) throw new Error("Git blob unavailable");
        return value;
      },
      onEdge(from, to, path) {
        const key = from + "\0" + to;
        if (!paths.has(key)) paths.set(key, new Set());
        paths.get(key)!.add(path);
      },
    },
    files,
    facts.imports,
    model,
  );
  warnings.push(...facts.warnings, ...result.warnings);
  return {
    architecture: model ? { ...model, modules: result.architecture.modules } : result.architecture,
    edges: result.moduleEdges.map((edge) => ({
      ...edge,
      paths: [...paths.get(edge.from + "\0" + edge.to)!].sort(),
    })),
  };
}

function withNewNodes<T extends { readonly id: string }>(
  before: readonly T[],
  after: readonly T[],
) {
  const ids = new Set(before.map((node) => node.id));
  return [...before, ...after.filter((node) => !ids.has(node.id))];
}

export async function readProjectionInput(
  root: string,
  base: string,
  head: string,
): Promise<ProjectionInput> {
  const repo = await NodeFSP.realpath(root);
  await checkCommits(repo, base, head);
  const warnings: string[] = [];
  const old = await readCommit(repo, base);
  const [next, changes] = await Promise.all([
    readCommit(repo, head, old),
    readChanges(repo, base, head, old, warnings),
  ]);
  const before = readModel(old, warnings);
  const after = readModel(next, warnings);
  // A PR must not conceal its own violations by deleting a rule, redirecting a glob or ignoring a file.
  const policy = before.model;
  const headModel =
    policy && (policy.modules.length || policy.rules.length || policy.layers?.length)
      ? { ...policy, modules: withNewNodes(policy.modules, after.model?.modules ?? []) }
      : after.model;
  const baseSnapshot = snapshot(old, before.model, before.ignore ?? [], warnings);
  await NodeTimersPromises.scheduler.yield();
  return {
    base,
    head,
    before: baseSnapshot,
    after: snapshot(next, headModel, before.ignore ?? [], warnings),
    changes,
    invariants: withNewNodes(before.invariants, after.invariants),
    flows: withNewNodes(before.flows, after.flows),
    warnings: [...new Set(warnings)],
  };
}
