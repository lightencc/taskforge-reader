import type { AnchorStatus, CodeAnchor, LineRange } from "@taskforge-reader/core/relocation";

export interface RelocationAnchor extends Pick<
  CodeAnchor,
  "path" | "range" | "snippetHash" | "snippet" | "beforeContext" | "afterContext"
> {
  readonly sym?: CodeAnchor["sym"] | null;
  readonly contextBefore?: string | null;
  readonly contextAfter?: string | null;
}

export type RelocationReason =
  | "exact-match"
  | "symbol-unique"
  | "hash-context-unique"
  | "file-renamed"
  | "symbol-content-changed"
  | "ambiguous-match"
  | "not-found"
  | "file-missing"
  | "out-of-bounds"
  | "commit-unreachable"
  | "size-limit-exceeded";

export interface RelocationResult {
  readonly status: AnchorStatus;
  readonly path: string;
  readonly range: LineRange | null;
  readonly reason: RelocationReason;
  readonly matchedSym?: string | null;
  readonly currentSnippet?: string | null;
  readonly commitUnreachable?: boolean;
}
