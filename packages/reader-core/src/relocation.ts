export type {
  AnchorRevision,
  AnchorStatus,
  LineRange,
  CodeRef,
  CodeAnchor,
  SymbolSpan,
  AnchorResolutionResult,
} from "./types.ts";
export { type AnchorResolveContext, resolveCodeAnchor } from "./anchors.ts";
export { normalizeCodeSnippet, hashNormalizedSnippet, extractLines } from "./normalize.ts";
