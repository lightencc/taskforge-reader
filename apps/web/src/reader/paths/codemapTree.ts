export interface CodemapBranchInput {
  readonly path: readonly string[];
  readonly refs: readonly string[];
}

export interface CodemapBranchTreeNode {
  readonly key: string;
  readonly label: string;
  readonly stepId: string | null;
  readonly stepIds: string[];
  readonly children: CodemapBranchTreeNode[];
  readonly firstStepId: string | null;
}

export interface CodemapBranchTree {
  readonly rootStepIds: string[];
  readonly nodes: CodemapBranchTreeNode[];
}

interface MutableNode {
  readonly key: string;
  readonly label: string;
  readonly stepId: string | null;
  readonly stepIds: string[];
  readonly children: MutableNode[];
  readonly childByLabel: Map<string, MutableNode>;
}

function finalizeNode(node: MutableNode): CodemapBranchTreeNode {
  const children = node.children.map(finalizeNode);
  const firstStepId =
    node.stepId ??
    node.stepIds[0] ??
    children.find((child) => child.firstStepId !== null)?.firstStepId ??
    null;
  return {
    key: node.key,
    label: node.label,
    stepId: node.stepId,
    stepIds: node.stepIds,
    children,
    firstStepId,
  };
}

/**
 * Merges shared branch path prefixes into a hierarchical call/execution tree
 * while preserving the original order of branches and step references.
 * Path segments matching a known step ID become inline step nodes whose child
 * edges, steps, and outcome leaves nest directly beneath the step card.
 */
export function buildCodemapBranchTree(
  branches: readonly CodemapBranchInput[],
  knownStepIds?: ReadonlySet<string>,
): CodemapBranchTree {
  const rootStepIds: string[] = [];
  const rootNodes: MutableNode[] = [];
  const rootByLabel = new Map<string, MutableNode>();
  const nodeByStepId = new Map<string, MutableNode>();

  for (const branch of branches) {
    const segments = branch.path.map((segment) => segment.trim()).filter(Boolean);
    if (segments.length === 0) {
      rootStepIds.push(...branch.refs);
      continue;
    }

    let siblings = rootNodes;
    let lookup = rootByLabel;
    let current: MutableNode | undefined;
    let prefix = "";
    const inlineStepIds = new Set<string>();
    let startIndex = 0;

    // Graft continuation branches that start from an already-placed step node (e.g. ["3b", "branch", ...])
    // directly under that step instead of duplicating the step card at root.
    const firstSegment = segments[0]!;
    const existingAnchor = knownStepIds?.has(firstSegment)
      ? nodeByStepId.get(firstSegment)
      : undefined;
    if (existingAnchor) {
      current = existingAnchor;
      siblings = existingAnchor.children;
      lookup = existingAnchor.childByLabel;
      prefix = existingAnchor.key;
      inlineStepIds.add(firstSegment);
      startIndex = 1;
    }

    for (let i = startIndex; i < segments.length; i++) {
      const segment = segments[i]!;
      prefix = prefix ? `${prefix}\u0000${segment}` : segment;
      const matchedStepId = knownStepIds?.has(segment) ? segment : null;
      if (matchedStepId) inlineStepIds.add(matchedStepId);
      let existing = lookup.get(segment);
      if (!existing) {
        existing = {
          key: prefix,
          label: segment,
          stepId: matchedStepId,
          stepIds: [],
          children: [],
          childByLabel: new Map(),
        };
        siblings.push(existing);
        lookup.set(segment, existing);
        if (matchedStepId && !nodeByStepId.has(matchedStepId)) {
          nodeByStepId.set(matchedStepId, existing);
        }
      }
      current = existing;
      siblings = existing.children;
      lookup = existing.childByLabel;
    }

    if (current) {
      for (const ref of branch.refs) {
        if (!inlineStepIds.has(ref) && !current.stepIds.includes(ref)) {
          current.stepIds.push(ref);
        }
      }
    }
  }

  return {
    rootStepIds,
    nodes: rootNodes.map(finalizeNode),
  };
}

export interface CodemapFileTab {
  readonly path: string;
  readonly label: string;
  readonly stepIds: string[];
}

export function splitPathBreadcrumb(filePath: string): string[] {
  return filePath.split(/[\\/]/).filter(Boolean);
}

/**
 * Collects unique files referenced across codemap steps in reading order,
 * disambiguating duplicate basenames with their parent directory name.
 */
export function collectCodemapFileTabs(
  steps: readonly { readonly id: string; readonly anchor: { readonly path: string } }[],
): CodemapFileTab[] {
  const byPath = new Map<string, string[]>();
  for (const step of steps) {
    const existing = byPath.get(step.anchor.path);
    if (existing) existing.push(step.id);
    else byPath.set(step.anchor.path, [step.id]);
  }

  const basenameCounts = new Map<string, number>();
  for (const path of byPath.keys()) {
    const base = splitPathBreadcrumb(path).at(-1) ?? path;
    basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1);
  }

  return Array.from(byPath, ([path, stepIds]) => {
    const parts = splitPathBreadcrumb(path);
    const base = parts.at(-1) ?? path;
    const label =
      (basenameCounts.get(base) ?? 0) > 1 && parts.length > 1 ? `${parts.at(-2)}/${base}` : base;
    return { path, label, stepIds };
  });
}

export type AnswerSegment =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "ref"; readonly stepId: string };

/**
 * Parses inline `[1a]` or `[stepId]` markers in an answer sentence into clickable
 * step ref segments, appending any remaining `refs` that weren't embedded inline.
 */
export function parseAnswerSegments(
  text: string,
  refs: readonly string[],
  stepLabelById: ReadonlyMap<string, string>,
): AnswerSegment[] {
  const idByToken = new Map<string, string>();
  for (const [id, label] of stepLabelById) {
    idByToken.set(id, id);
    idByToken.set(label, id);
  }

  const segments: AnswerSegment[] = [];
  const used = new Set<string>();
  const tokenPattern = /\[([^[\]\s]+)\]/g;
  let cursor = 0;

  for (const match of text.matchAll(tokenPattern)) {
    const token = match[1]!;
    const resolved = idByToken.get(token);
    if (!resolved) continue;
    if (match.index > cursor) {
      segments.push({ kind: "text", value: text.slice(cursor, match.index) });
    }
    segments.push({ kind: "ref", stepId: resolved });
    used.add(resolved);
    cursor = match.index + match[0].length;
  }

  if (cursor < text.length) {
    segments.push({ kind: "text", value: text.slice(cursor) });
  }

  const trailing = refs.filter((id) => !used.has(id) && stepLabelById.has(id));
  if (trailing.length > 0) {
    if (segments.length > 0) segments.push({ kind: "text", value: " " });
    for (const stepId of trailing) segments.push({ kind: "ref", stepId });
  }

  return segments;
}

export function subtreeContainsStep(node: CodemapBranchTreeNode, stepId: string): boolean {
  if (node.stepId === stepId || node.stepIds.includes(stepId)) return true;
  return node.children.some((child) => subtreeContainsStep(child, stepId));
}
