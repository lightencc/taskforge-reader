export interface AnchorRevision {
  commit: string;
  dirtyHash: string | null;
}
export type AnchorStatus = "exact" | "moved" | "changed" | "lost";
export type LineRange = readonly [number, number];
export interface CodeRef {
  path: string;
  range: LineRange;
  rev: AnchorRevision;
  snippetHash: string;
  snippet: string;
  id?: string;
  threadId?: string;
  messageId?: string;
  linkIndex?: number;
  sym?: string;
  nodeId?: string;
  status?: AnchorStatus;
}
export interface CodeAnchor extends CodeRef {
  type: "code";
  beforeContext?: string;
  afterContext?: string;
}
export interface DocAnchor {
  type: "doc";
  path: string;
  section: string;
}
export interface ExternalAnchor {
  type: "external";
  url: string;
}
export type Anchor = CodeAnchor | DocAnchor | ExternalAnchor;
export interface SymbolSpan {
  name: string;
  qualifiedName: string;
  kind: string;
  startLine: number;
  endLine: number;
}
export interface AnchorResolutionResult {
  status: AnchorStatus;
  resolvedPath: string | null;
  resolvedRange: LineRange | null;
  resolvedSym: string | null;
  reason: string;
  snippetFallback?: string;
}
export type NodeStatus = "draft" | "confirmed" | "needs-review" | "stale" | "disputed";
export type NodeKind =
  | "overview"
  | "intent"
  | "decision"
  | "invariant"
  | "module"
  | "architecture"
  | "flow"
  | "entity"
  | "state-machine"
  | "tour";
export type ModelLayer = "L0" | "L1" | "L2" | "L3" | "L4" | "L5";
export type NodeActor = "ai" | "human";
export interface NodeProvenance {
  author: NodeActor | "analyzer";
  model?: string;
  confirmedBy?: string;
  confirmedAt?: string;
  atRevision: AnchorRevision;
}
export interface ReaderNode {
  audit?: {
    rounds: number;
    revisions: number;
    attempts: number | null;
    issues: readonly { key: string; reason: string; scope: "book" | "group" }[];
  };
  schemaVersion: 1;
  id: string;
  aliases: readonly string[];
  kind: NodeKind;
  layer: ModelLayer;
  title: string;
  summary: string;
  status: NodeStatus;
  provenance: NodeProvenance;
  anchors: readonly Anchor[];
  refs: Readonly<Record<string, readonly string[]>>;
  relevantFiles?: readonly string[];
  wikiOrder?: number;
  parentId?: string;
  call?: { site: number; definition: number; action: string };
  body: JsonValue;
}
export interface ReaderConfig {
  schemaVersion: 1;
  languages?: readonly string[];
  ignore?: readonly string[];
  map?: { maxTokens: number };
  stageWeights?: Readonly<Record<string, number>>;
  generator?: { providerInstanceId: string; model: string };
}
export interface ModuleDefinition {
  id: string;
  title: string;
  paths: readonly string[];
  summary: string;
  layer?: string;
}
export type DependencyRule = { allow: string } | { forbid: string };
export interface ArchitectureModel {
  modules: readonly ModuleDefinition[];
  layers?: readonly string[];
  rules: readonly DependencyRule[];
}
export interface ActualDependencyEdge {
  from: string;
  to: string;
  confidence: "authoritative" | "heuristic" | "directory-fallback";
}
export interface InvariantEntry {
  id: string;
  statement: string;
  scope: readonly string[];
  anchors: readonly Anchor[];
  check?: string;
}
export interface FlowStep {
  from: string;
  to: string;
  action: string;
  dataChange: string;
  anchors: readonly Anchor[];
}
export interface FlowBody {
  trigger: string;
  steps: readonly FlowStep[];
  failures?: readonly string[];
}
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };
export type JsonPatchOperation =
  | { op: "add" | "replace" | "test"; path: string; value: JsonValue }
  | { op: "move" | "copy"; path: string; from: string }
  | { op: "remove"; path: string };
export interface CorrectionRecord {
  id: string;
  nodeId: string;
  author: string;
  createdAt: string;
  patch: readonly JsonPatchOperation[];
}
export interface Proposal {
  id: string;
  targetNodeId?: string;
  patch: readonly JsonPatchOperation[];
  rationale: string;
  evidence: readonly Anchor[];
  proposedBy: { thread: string; model: string; branch: string; rev: string };
  createdAt: string;
}
export interface WikiPageDraft extends Omit<ReaderNode, "body" | "status"> {
  status: "draft";
  body: string;
}
export type ContentRef =
  | { kind: "wiki-page"; nodeId: string }
  | { kind: "diagram"; diagram: "architecture" | "flow" | "hotspots"; nodeId?: string }
  | { kind: "pr-report"; pr?: number; base: string; head: string }
  | { kind: "job"; jobId: string }
  | { kind: "notes"; filter?: { nodeId?: string; path?: string } }
  | { kind: "thread"; threadId: string };
export interface ContentCard {
  cardId: string;
  threadId: string;
  afterMessageId?: string;
  ref: ContentRef;
  origin: "agent" | "nav" | "job" | "user";
  createdAt: string;
  snapshot?: { title: string; summary: string; status?: string };
}
export interface ReaderNote {
  id: string;
  schemaVersion: 1;
  anchor:
    | ({ kind: "code" } & Pick<
        CodeRef,
        "path" | "range" | "sym" | "rev" | "snippetHash" | "snippet"
      >)
    | {
        kind: "page";
        nodeId: string;
        blockHint: string;
        quote: string;
        prefix: string;
        suffix: string;
        quoteHash: string;
      };
  body: string;
  display: "inline" | "right-tab";
  visibility: "personal" | "shared";
  nodeId?: string;
  author: string;
  createdAt: string;
  updatedAt: string;
}
export type ReaderJobKind = "wiki-full" | "wiki-incremental" | "projection";
export type ReaderJobPhase =
  | "queued"
  | "running"
  | "done"
  | "partial"
  | "failed"
  | "cancelled"
  | "interrupted";
export type ReaderJobStageStatus =
  | "pending"
  | "running"
  | "done"
  | "skipped"
  | "warning"
  | "failed";
export interface ReaderJobStage {
  startedAt?: string;
  endedAt?: string;
  id: string;
  status: ReaderJobStageStatus;
  percent: number | null;
  detail: string | null;
  error: string | null;
}
export type WikiModelTier = "simple" | "standard" | "complex";
export interface WikiJobModel {
  instanceId: string;
  model: string;
  options?: readonly { id: string; value: string | boolean }[];
}
export interface ReaderJobSnapshot {
  wikiModel?: WikiJobModel;
  wikiSimpleModel?: WikiJobModel;
  wikiComplexModel?: WikiJobModel;
  ai?: boolean;
  jobId: string;
  projectId: string;
  kind: ReaderJobKind;
  phase: ReaderJobPhase;
  recovery?: { sourceJobId: string; receipt: string; budget: number };
  cacheOnly?: boolean;
  recheck?: boolean;
  review?: {
    ready: number;
    blocked: number;
    keys: readonly string[];
    superseded?: readonly string[];
  };
  percent: number;
  currentStage: string;
  currentStep: string;
  stages: readonly ReaderJobStage[];
  scope?: { sinceCommit: string; changedFiles: number };
  etaSeconds: number | null;
  sequence: number;
  startedAt: string;
  endedAt: string | null;
}
