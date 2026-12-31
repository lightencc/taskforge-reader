import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export function hashNormalizedText(text: string): string {
  return "sha256:" + bytesToHex(sha256(new TextEncoder().encode(text)));
}
export function scanSnippet(
  snippet: string,
  language = "",
  record?: (
    sourceStart: number,
    sourceEnd: number,
    normalizedStart: number,
    normalizedEnd: number,
  ) => void,
): string {
  const lang = language.toLowerCase();
  const jsLike = ["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"].includes(lang);
  const slash = jsLike || ["rs", "go", "java", "c", "cpp", "swift", "kt"].includes(lang);
  const hash = ["ps1", "py", "sh", "yaml", "yml", "toml"].includes(lang);
  const regexPrefix =
    /(?:^|[[(,=:!?&|;{}~+\-*%^<>]|\b(?:return|case|throw|in|of|typeof|void|delete|await|yield|else|do))$/;
  let output = "",
    space = false;
  for (let i = 0; i < snippet.length;) {
    const c = snippet.charAt(i);
    if (/\s/.test(c)) {
      space = true;
      i++;
      continue;
    }
    const pair = snippet.slice(i, i + 2);
    const end =
      slash && pair === "/*"
        ? "*/"
        : lang === "ps1" && pair === "<#"
          ? "#>"
          : lang === "md" && snippet.startsWith("<!--", i)
            ? "-->"
            : null;
    if (end) {
      if (lang === "swift" || lang === "kt") {
        let depth = 1;
        i += 2;
        while (depth && i < snippet.length) {
          if (snippet.startsWith("/*", i)) depth++;
          else if (snippet.startsWith("*/", i)) depth--;
          else {
            i++;
            continue;
          }
          i += 2;
        }
      } else {
        const close = snippet.indexOf(end, i + (end === "-->" ? 4 : 2));
        i = close < 0 ? snippet.length : close + end.length;
      }
      space = true;
      continue;
    }
    if (
      (slash && pair === "//") ||
      (hash &&
        c === "#" &&
        (!["yaml", "yml", "sh"].includes(lang) || i === 0 || /\s/.test(snippet.charAt(i - 1))))
    ) {
      const newline = snippet.indexOf("\n", i);
      i = newline < 0 ? snippet.length : newline;
      space = true;
      continue;
    }
    if (space && output) output += " ";
    space = false;
    const start = i;
    const offset = output.length;
    const raw = lang === "rs" ? /^r(#{0,255})"/.exec(snippet.slice(i, i + 259)) : null;
    if (raw) {
      const delimiter = '"' + raw[1];
      const close = snippet.indexOf(delimiter, i + raw[0].length);
      const stop = close < 0 ? snippet.length : close + delimiter.length;
      output += snippet.slice(i, stop);
      i = stop;
    } else if (jsLike && pair === "\\`") {
      // An escaped backtick in a nested template cannot start a new literal.
      output += pair;
      i += 2;
    } else if (jsLike && c === "/" && regexPrefix.test(output.trimEnd())) {
      let cursor = i + 1;
      let inClass = false;
      let closed = false;
      while (cursor < snippet.length) {
        const ch = snippet.charAt(cursor);
        if (ch === "\n" || ch === "\r") break;
        if (ch === "\\") {
          cursor += 2;
          continue;
        }
        if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) {
          cursor++;
          while (cursor < snippet.length && /[a-z]/i.test(snippet.charAt(cursor))) cursor++;
          closed = true;
          break;
        }
        cursor++;
      }
      if (closed) {
        output += snippet.slice(start, cursor);
        i = cursor;
      } else {
        output += c;
        i++;
      }
    } else if (
      (c === "'" &&
        lang !== "md" &&
        !(lang === "rs" && /^'[a-zA-Z_]\w*(?![\w'])/.test(snippet.slice(i)))) ||
      c === '"' ||
      (c === String.fromCharCode(96) && lang !== "ps1")
    ) {
      const delimiter =
        ["py", "toml", "java", "swift", "kt"].includes(lang) && snippet.startsWith(c.repeat(3), i)
          ? c.repeat(3)
          : c;
      i += delimiter.length;
      while (i < snippet.length) {
        // Unmatched Markdown quotes and fence markers must not swallow later paragraphs.
        if (lang === "md" && /[\r\n]/.test(snippet.charAt(i))) break;
        if (snippet.startsWith(delimiter, i)) {
          i += delimiter.length;
          break;
        }
        if (
          snippet.charAt(i) === (lang === "ps1" ? String.fromCharCode(96) : "\\") &&
          !(lang === "go" && c === String.fromCharCode(96))
        )
          i++;
        i++;
      }
      output += snippet.slice(start, i);
    } else {
      output += c;
      i++;
    }
    record?.(start, i, offset, output.length);
  }
  return output;
}
