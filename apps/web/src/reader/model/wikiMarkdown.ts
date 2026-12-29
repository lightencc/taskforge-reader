export interface FormatWikiMarkdownOptions {
  resolvePageLink: (id: string) => string;
  resolveCitation: (citation: string, compact: boolean) => string | null;
}

const INLINE_TOKEN_RE = /`[^`\n]*`|\[\[([^\]\n]+)\]\]|\[\^(\d+)\](?!:)/g;

function openFence(line: string): { char: "`" | "~"; length: number } | null {
  const match = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const marker = match[1]!;
  const info = match[2] ?? "";
  const char = marker[0] as "`" | "~";
  // CommonMark: info strings for backtick code fences cannot contain backtick characters.
  if (char === "`" && info.includes("`")) return null;
  return { char, length: marker.length };
}

function isClosingFence(line: string, fence: { char: "`" | "~"; length: number }): boolean {
  const match = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!match) return false;
  const marker = match[1]!;
  return marker[0] === fence.char && marker.length >= fence.length;
}

function isTableLine(line: string): boolean {
  return /^\s*\|/.test(line);
}

function transformBlock(
  block: string,
  coalesceCitations: boolean,
  options: FormatWikiMarkdownOptions,
): string {
  const lastCitationPos = new Map<string, number>();
  if (coalesceCitations) {
    for (const m of block.matchAll(INLINE_TOKEN_RE)) {
      if (m[2] && m.index !== undefined) lastCitationPos.set(m[2], m.index);
    }
  }
  return block.replace(
    INLINE_TOKEN_RE,
    (match, id: string | undefined, citation: string | undefined, offset: number) => {
      if (id) return options.resolvePageLink(id);
      if (!citation) return match;
      const compact = coalesceCitations && lastCitationPos.get(citation) !== offset;
      return options.resolveCitation(citation, compact) ?? match;
    },
  );
}

// Coalesce repeated identical citations per prose paragraph while preserving fenced code blocks and table rows verbatim.
export function formatWikiMarkdown(raw: string, options: FormatWikiMarkdownOptions): string {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence: { char: "`" | "~"; length: number } | null = null;
  let proseBuf: string[] = [];

  const flushProse = () => {
    if (!proseBuf.length) return;
    out.push(transformBlock(proseBuf.join("\n"), true, options));
    proseBuf = [];
  };

  for (const line of lines) {
    if (fence) {
      out.push(line);
      if (isClosingFence(line, fence)) fence = null;
      continue;
    }
    const opened = openFence(line);
    if (opened) {
      flushProse();
      fence = opened;
      out.push(line);
      continue;
    }
    if (line.trim() === "") {
      flushProse();
      out.push(line);
      continue;
    }
    if (isTableLine(line)) {
      flushProse();
      out.push(transformBlock(line, false, options));
      continue;
    }
    proseBuf.push(line);
  }
  flushProse();
  return out.join("\n");
}
