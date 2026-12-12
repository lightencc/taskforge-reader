export { computeSnippetHash, extractSnippetFromContent, normalizeSnippet } from "./normalize.ts";
export { relocateAnchor, type RelocationTarget } from "./relocate.ts";
export { extractSymbols, findEnclosingSymbol } from "./symbols.ts";
export { isPathWithinWorkspace, isValidRevisionRef } from "./security.ts";
export type { RelocationAnchor, RelocationReason, RelocationResult } from "./types.ts";
export type { SymbolSpan } from "@taskforge-reader/core/relocation";
