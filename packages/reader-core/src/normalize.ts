import { hashNormalizedText, scanSnippet } from "./scanSnippet.ts";

export function normalizeCodeSnippet(snippet: string, language?: string): string {
  return scanSnippet(snippet, language);
}
export function hashNormalizedSnippet(snippet: string, language?: string): string {
  return hashNormalizedText(normalizeCodeSnippet(snippet, language));
}
export function extractLines(
  content: string,
  startLine: number,
  endLine: number,
  maxChars?: number,
): string | null {
  const lines = content.split(/\r?\n/);
  if (
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    endLine > lines.length
  )
    return null;
  return lines
    .slice(startLine - 1, endLine)
    .join("\n")
    .slice(0, maxChars === undefined ? undefined : Math.max(0, maxChars));
}
