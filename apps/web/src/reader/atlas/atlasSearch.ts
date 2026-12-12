import type { ReaderAtlas } from "@t3tools/contracts";
type Source = ReaderAtlas["sources"][number];

function terms(text: string) {
  const words =
    text
      .slice(0, 12000)
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .match(/[\p{Script=Han}]+|[a-z][a-z0-9]{1,}/gu) ?? [];
  const out = new Set<string>();
  for (const word of words) {
    if (/^[a-z]/.test(word)) {
      if (
        !/^(?:is|as|in|at|to|on|by|it|be|or|id|this|that|true|false|new|type|with|are|all|not|if|else|the|has|its|use|can|out|src|const|export|default|let|class|of|and|function|from|return|void|import|test|tests|what|how|for|ts|tsx|js)$/.test(
          word,
        )
      )
        out.add(word);
    } else {
      for (let i = 1; i < word.length; i++) out.add(word.slice(i - 1, i + 1));
    }
    if (out.size >= 40) break;
  }
  return out;
}

export function searchSources(sources: readonly Source[], query: string): Source[] {
  const q = query.trim().toLowerCase().slice(0, 500);
  if (!q) return [];
  const keywords = [...terms(query)].slice(0, 40);
  const identifiers = Array.from(query.matchAll(/`([a-zA-Z_$][\w$]{2,})`/g), (m) =>
    m[1]!.toLowerCase(),
  ).slice(0, 24);
  const scores = sources.map((file) => {
    const name = (file.title + " " + file.path + " " + file.symbols.join(" ")).toLowerCase();
    const detail = (file.summary + " " + file.snippet).toLowerCase();
    const named = terms([file.path, file.title, ...file.symbols].join(" "));
    const weight = keywords.reduce(
      (sum, k) =>
        sum +
        (named.has(k)
          ? 6
          : k.length >= 4 || /\p{Script=Han}/u.test(k)
            ? name.includes(k)
              ? 3
              : detail.includes(k)
                ? 1
                : 0
            : 0),
      0,
    );
    const explicit = query.includes(file.path)
      ? 100
      : identifiers.filter(
          (id) => file.symbols.some((s) => s.toLowerCase() === id) || named.has(id),
        ).length * 10;
    const auxiliary = /^(?:scripts?|tools?|examples?|deploy|benchmarks?)\//.test(file.path);
    return {
      file,
      score:
        explicit +
        (auxiliary ? weight / 3 : weight) +
        (name.includes(q) ? 30 : detail.includes(q) ? 15 : 0),
    };
  });
  return scores
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.file);
}

export function relatedFiles(atlas: ReaderAtlas, file: Source) {
  const consumers = atlas.sources.filter((other) => other.imports.includes(file.path));
  const deps = atlas.sources.filter((other) => file.imports.includes(other.path));
  const designs = atlas.sources.filter(
    (s) => s.path !== file.path && (s.kind === "decision" || s.kind === "document"),
  );
  const query = [
    file.path
      .split("/")
      .at(-1)
      ?.replace(/\.[^.]+$/, ""),
    ...file.symbols.slice(0, 5),
  ].join(" ");
  const related = searchSources(designs, query);
  return { consumers, deps, related };
}
