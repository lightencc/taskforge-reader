interface Source {
  line: number;
  code: string;
}

interface Statement extends Source {
  body?: Statement[];
}

export interface Evidence extends Source {
  kind: "write" | "call" | "return" | "throw" | "condition";
}

interface Choice extends Source {
  evidence: Evidence[];
}

export interface TracePoint extends Source {
  kind: "if" | "switch" | "function" | "change";
  owner: Source | undefined;
  choices: Choice[];
}

// Keep strings opaque and discard comments before treating braces as scope boundaries.
function statements(text: string, python: boolean) {
  const root: Statement[] = [];
  const stack = [{ rows: root, indent: -1, depth: 0 }];
  let rows = root;
  let line = 1;
  let start = 1;
  let pending = "";
  let depth = 0;
  function flush() {
    const code = pending.trim();
    const indent = pending.length - pending.trimStart().length;
    pending = "";
    if (!code) return;
    if (python) {
      while (stack.at(-1)!.indent >= indent) stack.pop();
      rows = stack.at(-1)!.rows;
    }
    const row: Statement = { line: start, code };
    rows.push(row);
    if (python && code.endsWith(":")) {
      row.code = code.slice(0, -1);
      row.body = [];
      stack.push({ rows: row.body, indent, depth: 0 });
    }
  }
  const tokens = python
    ? /#[^\n]*|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^#"'(){}[\]\n]+|./gs
    : /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|`(?:\\.|[^`\\])*(?:`|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^/\x60"'(){}[\];:\n]+|./gs;
  for (const [part] of text.matchAll(tokens)) {
    if (!pending) start = line;
    if (part.includes("\n")) line += part.split("\n").length - 1;
    if (python ? part.startsWith("#") : part.startsWith("//") || part.startsWith("/*")) {
      if (part.includes("\n") && !pending.trim()) pending = "";
      else if (pending) pending += " ";
      continue;
    }
    if (part === "\n") {
      if (depth === 0) flush();
      else pending += " ";
    } else if (
      !python &&
      part === "{" &&
      (depth === 0 ? !/(?:[=:,]|\breturn)\s*$/.test(pending) : /=>\s*$/.test(pending))
    ) {
      flush();
      const header = rows.at(-1);
      if (!header || header.body) rows.push({ line: start, code: "" });
      rows = rows.at(-1)!.body = [];
      stack.push({ rows, indent: -1, depth });
      depth = 0;
    } else if (!python && part === "}" && !depth) {
      flush();
      if (stack.length > 1) depth = stack.pop()!.depth;
      rows = stack.at(-1)!.rows;
    } else if (
      !python &&
      !depth &&
      (part === ";" || (part === ":" && /^\s*(?:case\s|default\b)/.test(pending)))
    ) {
      flush();
    } else {
      pending += part;
      if (part === "(" || part === "[" || part === "{") depth++;
      if (part === ")" || part === "]" || part === "}") depth = Math.max(0, depth - 1);
      if (!python && !depth && part === ")" && /^\s*(?:else\s+)?if\s*\(/.test(pending)) flush();
    }
  }
  flush();
  return root;
}

function evidence(row: Statement): Evidence | undefined {
  const { code, line } = row;
  if (/^(?:else\s+)?(?:if|elif|switch)\b/.test(code)) return { kind: "condition", line, code };
  if (row.body) return;
  if (/^return\b/.test(code)) return { kind: "return", line, code };
  if (/^(?:throw|raise)\b/.test(code)) return { kind: "throw", line, code };
  if (/^[\w$]+(?:\.[\w$]+)*\s*(?:[+*/-]?=(?![=>])|\+\+|--)/.test(code))
    return { kind: "write", line, code };
  if (/^(?!(?:for|while|catch|with)\b)(?:await\s+)?[\w$]+(?:\??\.[\w$]+)*\s*\(.*\)$/.test(code))
    return { kind: "call", line, code };
}

function direct(rows: Statement[]) {
  const result: Evidence[] = [];
  for (const row of rows) {
    if (/^(?:break|continue)\b/.test(row.code)) break;
    const item = evidence(row);
    if (item) result.push(item);
    // An inner condition needs a separate choice. Its body is never a direct outcome.
    if (
      item?.kind === "condition" ||
      item?.kind === "return" ||
      item?.kind === "throw" ||
      result.length === 4
    )
      break;
  }
  return result;
}

function functionName(code: string) {
  return (
    /^(?:[\w$]+\s+)*(?:function\s*\*?|def|fn|func)\s+([\w$]+)/.exec(code)?.[1] ??
    /^(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=.*=>$/.exec(code)?.[1] ??
    /^(?!(?:if|for|while|switch|catch|with)\b)(?:[\w$]+\s+)*([\w$]+)\s*\([^)]*\)\s*(?::.*)?$/.exec(
      code,
    )?.[1]
  );
}

function alternative(rows: Statement[], index: number) {
  const next = rows[index];
  if (!next) return;
  if (next.code === "else") return next.body ?? rows.slice(index + 1, index + 2);
  if (/^(?:else\s+if|elif)\b/.test(next.code)) return [next];
  if (/^else\s+/.test(next.code)) return [{ ...next, code: next.code.slice(5).trim() }];
}

// Only split an unambiguous, single-line conditional expression. Quoted question marks,
// optional chaining and nested ternaries must not turn into fabricated branches.
function conditionalExpression(code: string, line: number) {
  const match =
    /^(?:return\b|(?:(?:export\s+)?(?:const|let|var)\s+)?([\w$.]+)\s*=)\s*(!?[\w$.]+(?:\s*[!=]==?\s*(?:[\w$.]+|"[^"]*"|'[^']*'))?)\s*\?(?![.?])([^?:]+):([^?:]+)$/.exec(
      code,
    );
  if (!match) return;
  const [, name, test] = match;
  const choices: Choice[] = match.slice(3).map((value, i) => ({
    line,
    code: i ? "else" : "if",
    evidence: [
      {
        line,
        kind: name ? "write" : "return",
        code: (name ? name + " = " : "return ") + value.trim(),
      },
    ],
  }));
  return { code: test!, choices };
}

export function tracePoints(path: string, text: string) {
  if (!/\.(?:[cm]?[jt]sx?|cs|java|kt|go|rs|c|cc|cpp|h|hpp|swift|dart|py)$/i.test(path)) return [];
  const points: TracePoint[] = [];
  const python = /\.py$/i.test(path);
  function visit(rows: Statement[], owner: Source | undefined, depth: number) {
    if (depth > 40) return;
    for (const [index, row] of rows.entries()) {
      const { line, body, code } = row;
      const condition = /^(?:else\s+)?(?:if|elif)\b\s*(.+)$/.exec(code);
      let context = owner;
      if (condition && (body || (!python && rows[index + 1]))) {
        const yes = body ?? [rows[index + 1]!];
        const next = index + (body ? 1 : 2);
        const after = rows[next];
        const guard = yes.length === 1 && /^(?:return|throw|raise)\b/.test(yes[0]!.code);
        const fallback =
          guard && after && /^(?:return|throw|raise)\b/.test(after.code) ? [after] : undefined;
        const no = alternative(rows, next) ?? fallback;
        const test = condition[1]!.replace(/^\((.*)\)$/, "$1").trim();
        points.push({
          kind: "if",
          line,
          code: test,
          owner,
          choices: [
            { line, code: "if", evidence: direct(yes) },
            {
              line: no ? rows[next]!.line : line,
              code: fallback ? "fallback" : no ? "else" : "",
              evidence: direct(no ?? []),
            },
          ],
        });
      } else if (body && /^switch\b/.test(code)) {
        const cases = body.flatMap((child, i) =>
          /^(?:case\s|default$)/.test(child.code) ? [i] : [],
        );
        const choices = cases.map((start, i) => {
          const label = body[start]!;
          return {
            line: label.line,
            code: label.code.replace(/^case\s+/, ""),
            evidence: direct(label.body ?? body.slice(start + 1, cases[i + 1])),
          };
        });
        if (choices.length) {
          points.push({
            kind: "switch",
            line,
            code: code.replace(/^switch\s*\((.*)\)$/, "$1"),
            owner,
            choices,
          });
        }
      } else if (body) {
        const name = functionName(code);
        if (name) {
          context = { line, code: name };
          points.push({
            kind: "function",
            line,
            code: name,
            owner: undefined,
            choices: [{ line, code: name, evidence: direct(body) }],
          });
        }
      } else {
        const arrow =
          /^(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>\s*(.+)$/.exec(
            code,
          );
        const expression =
          !python &&
          code.includes("?") &&
          conditionalExpression(arrow ? "return " + arrow[2] : code, line);
        if (expression) {
          points.push({
            kind: "if",
            line,
            owner: arrow ? { line, code: arrow[1]! } : owner,
            ...expression,
          });
          continue;
        }
        if (arrow) {
          const name = arrow[1]!;
          const value = arrow[2]!;
          const item = evidence({ line, code: value }) ?? {
            kind: "return",
            line,
            code: "return " + value,
          };
          points.push({
            kind: "function",
            line,
            code: name,
            owner,
            choices: [{ line, code: name, evidence: [item] }],
          });
          continue;
        }
        const item = evidence(row);
        if (
          item?.kind === "write" ||
          (item?.kind === "call" &&
            /(?:^|\.)(?:set[A-Z_]|dispatch\b|emit\b|publish\b|send\b|transition\b|update[A-Z_])/.test(
              code,
            ))
        ) {
          points.push({
            kind: "change",
            line,
            code,
            owner,
            choices: [{ line, code, evidence: [item] }],
          });
        }
      }
      if (body) visit(body, context, depth + 1);
    }
  }
  visit(statements(text, python), undefined, 0);
  return points;
}
