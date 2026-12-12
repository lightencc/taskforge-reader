import { validateRepoRelativePath } from "@taskforge-reader/core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const citation =
  /(?<![\w./\\-])((?:[A-Za-z]:)?(?:[\p{L}\p{N}_@./\\-]|\[[\w.-]+\]|\([\w.-]+\))+?)(?::(-?\d+)(?:-(-?\d+))?|#L(-?\d+)(?:-L(-?\d+))?|[ \t]+(-?\d+)-(-?\d+))\b/gu;

interface Detail {
  path: string;
  start: number;
  end: number;
  error: string | null;
}

function summarize(details: Detail[]) {
  const validCitations = details.filter((row) => row.error === null).length;
  return {
    totalCitations: details.length,
    validCitations,
    invalidCitations: details.length - validCitations,
    validityRate: details.length ? validCitations / details.length : null,
    details,
  };
}

export const checkCitations = Effect.fn("reader.checkCitations")(function* (
  repoRoot: string,
  answers: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(repoRoot);
  if ((yield* fs.stat(root)).type !== "Directory") throw new Error("Expected repository directory");
  const counts = new Map<string, number | string>();
  const countLines = Effect.fn(function* (file: string) {
    const cached = counts.get(file);
    if (cached !== undefined) return cached;
    const result = yield* Effect.gen(function* () {
      const real = yield* fs.realPath(path.join(root, file));
      const relative = path.relative(root, real);
      if (!validateRepoRelativePath(relative).ok || path.isAbsolute(relative))
        return "Outside repository";
      if ((yield* fs.stat(real)).type !== "File") return "Expected regular file";
      const content = yield* fs.readFileString(real);
      return content.length ? content.split("\n").length - Number(content.endsWith("\n")) : 0;
    }).pipe(Effect.orElseSucceed(() => "Missing or unreadable file"));
    counts.set(file, result);
    return result;
  });
  const perAnswer = yield* Effect.forEach(answers, (answer) =>
    Effect.gen(function* () {
      const details: Detail[] = [];
      for (const match of answer.matchAll(citation)) {
        const [, file, s1, e1, s2, e2, s3, e3] = match;
        const start = Number(s1 ?? s2 ?? s3);
        const end = Number(e1 ?? e2 ?? e3 ?? start);
        const checked = validateRepoRelativePath(file!);
        const lines = checked.ok ? yield* countLines(checked.path) : checked.reason;
        const error =
          typeof lines === "string"
            ? lines
            : start < 1 || end < start || end > lines
              ? "Outside line bounds"
              : end - start + 1 > 200
                ? "Span exceeds 200 lines"
                : null;
        details.push({ path: file!, start, end, error });
      }
      return summarize(details);
    }),
  );
  return { ...summarize(perAnswer.flatMap((answer) => answer.details)), perAnswer };
});
