export { computeSnippetHash } from "./sha256.ts";

export function language(path = "") {
  return (
    path
      .split(/[./\\]/)
      .at(-1)
      ?.toLowerCase() ?? ""
  );
}

const jsLanguages = new Set("js jsx ts tsx mjs cjs mts cts javascript typescript".split(" "));
const slashLanguages = new Set([
  ...jsLanguages,
  ..."c h cc cpp c++ hpp java go rs rust swift kt".split(" "),
]);
const hashLanguages = new Set(
  "py python ps1 psm1 powershell yaml yml sh bash zsh shell".split(" "),
);
const REGEX_PREFIX_PATTERN =
  /(?:^|[[(,=:!?&|;{}~+\-*%^<>]|\b(?:return|case|throw|in|of|typeof|void|delete|await|yield|else|do|export|default))$/;
const REGEX_DISALLOWED_SUFFIX = /(?:\+\+|--)$/;

/** Keep physical lines for ranges, including those occupied by multiline comments. */
export function scanSource(
  text: string,
  path: string,
  maskStrings = false,
  literalBoundaries?: { openAtStart: boolean; openAtEnd: boolean }[],
) {
  const lang = language(path);
  const jsLike = jsLanguages.has(lang);
  const slash = slashLanguages.has(lang);
  const hash = hashLanguages.has(lang);
  const powershell = ["ps1", "psm1", "powershell"].includes(lang);
  const tripleQuotes = ["python", "py", "swift", "kt"].includes(lang);
  let quote = "";
  let blockEnd = "";
  let nested = 0;
  let codeTail = "";
  const pushTail = (token: string) => {
    codeTail = (codeTail + token).slice(-32);
  };
  return text.split(/\r\n?|\n/).map((line) => {
    const openAtStart = Boolean(quote);
    let result = "";
    for (let i = 0; i < line.length;) {
      const ch = line[i]!;
      if (blockEnd) {
        const end = line.indexOf(blockEnd, i);
        if (lang === "swift" || lang === "kt") {
          const open = line.indexOf("/*", i);
          if (open !== -1 && (end === -1 || open < end)) {
            nested++;
            i = open + 2;
            continue;
          }
        }
        if (end === -1) break;
        i = end + blockEnd.length;
        if (nested) nested--;
        else blockEnd = "";
      } else if (quote) {
        let width = 1;
        if (line.startsWith(quote, i)) {
          width = quote.length;
          quote = "";
          pushTail("_");
        } else if (ch === (powershell ? "\u0060" : "\\")) {
          width = 2;
        }
        result += maskStrings ? " ".repeat(width) : line.slice(i, i + width);
        i += width;
      } else if ((slash && line.startsWith("/*", i)) || (powershell && line.startsWith("<#", i))) {
        blockEnd = slash ? "*/" : "#>";
        if (!result.endsWith(" ")) result += " ";
        i += 2;
      } else if ((slash && line.startsWith("//", i)) || (hash && ch === "#")) {
        break;
      } else if (
        jsLike &&
        ch === "/" &&
        line[i - 1] !== "<" &&
        !REGEX_DISALLOWED_SUFFIX.test(codeTail.trimEnd()) &&
        REGEX_PREFIX_PATTERN.test(codeTail.trimEnd())
      ) {
        let cursor = i + 1;
        let inClass = false;
        let closed = false;
        while (cursor < line.length) {
          const rch = line[cursor]!;
          if (rch === "\\") {
            cursor += 2;
            continue;
          }
          if (rch === "[") inClass = true;
          else if (rch === "]") inClass = false;
          else if (rch === "/" && !inClass) {
            cursor += 1;
            while (cursor < line.length && /[a-z]/i.test(line[cursor]!)) cursor += 1;
            closed = true;
            break;
          }
          cursor += 1;
        }
        if (closed) {
          const token = line.slice(i, cursor);
          result += maskStrings ? " ".repeat(token.length) : token;
          pushTail(")");
          i = cursor;
        } else {
          result += ch;
          pushTail(ch);
          i += 1;
        }
      } else if (ch === "'" || ch === '"' || (slash && ch === "\u0060")) {
        quote = tripleQuotes && line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        result += maskStrings ? "_".repeat(quote.length) : quote;
        i += quote.length;
      } else if (!maskStrings && /\s/.test(ch)) {
        if (!result.endsWith(" ")) result += " ";
        if (!codeTail.endsWith(" ")) pushTail(" ");
        while (++i < line.length && /\s/.test(line[i]!)) {
          /* consume run */
        }
      } else {
        result += ch;
        if (!/\s/.test(ch)) pushTail(ch);
        else if (!codeTail.endsWith(" ")) pushTail(" ");
        i++;
      }
    }
    if (!codeTail.endsWith(" ")) pushTail(" ");
    literalBoundaries?.push({ openAtStart, openAtEnd: Boolean(quote) });
    return maskStrings ? result : result.trim();
  });
}

export function normalizeSnippet(text: string, languageOrPath = ""): string {
  return scanSource(text, languageOrPath).filter(Boolean).join(" ");
}

export function extractSnippetFromContent(
  content: string,
  startLine: number,
  endLine: number,
  maxChars = 4000,
) {
  const lines = content.split(/\r\n?|\n/);
  if (
    !content ||
    !Number.isSafeInteger(startLine) ||
    !Number.isSafeInteger(endLine) ||
    startLine < 1 ||
    endLine < startLine ||
    endLine > lines.length
  )
    return null;
  return {
    snippet: lines
      .slice(startLine - 1, endLine)
      .join("\n")
      .slice(0, maxChars),
    contextBefore: lines
      .slice(Math.max(0, startLine - 3), startLine - 1)
      .join("\n")
      .slice(-4000),
    contextAfter: lines
      .slice(endLine, endLine + 2)
      .join("\n")
      .slice(0, 4000),
  };
}
