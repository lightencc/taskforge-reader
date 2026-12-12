import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import { checkCitations } from "./citationCheck.ts";

const categories = ["location", "flow", "invariant", "trap"] as const;
const conditions = ["no-map", "with-map-mcp"] as const;
const runs = [1, 2, 3] as const;
const Question = Schema.Struct({
  id: Schema.NonEmptyString,
  text: Schema.NonEmptyString,
  category: Schema.Literals(categories),
});
const Answer = Schema.Struct({
  questionId: Schema.String,
  run: Schema.Literals(runs),
  condition: Schema.Literals(conditions),
  text: Schema.NonEmptyString,
});
const Anchor = Schema.Struct({
  claim: Schema.NonEmptyString,
  anchor: Schema.NonEmptyString,
  summary: Schema.NonEmptyString,
});
const Group = Schema.Struct({ name: Schema.NonEmptyString, anchors: Schema.Array(Anchor) });
const sourceMarker = /with-map(?:-mcp)?|no-map|MAP\.md|reader-mcp/gi;
const cell = (s: string) =>
  s.replace(sourceMarker, "").replaceAll("|", "&#124;").replace(/\s+/g, " ").trim();
const table = (headers: string[]) => [
  "| " + headers.join(" | ") + " |",
  "| " + headers.map(() => "---").join(" | ") + " |",
];
const Row = Schema.Struct({
  id: Schema.String,
  questionId: Schema.String,
  run: Schema.Literals(runs),
  candidate: Schema.Literals(["Candidate A", "Candidate B"]),
  category: Schema.Literals(categories),
  condition: Schema.Literals(conditions),
});
const SupportRow = Schema.Struct({ id: Schema.String, group: Schema.String });
const Stats = Schema.Struct({ totalCitations: Schema.Int, validCitations: Schema.Int });
const Key = Schema.Struct({
  packId: Schema.NonEmptyString,
  assignments: Schema.Array(Row),
  flows: Schema.Array(SupportRow),
  pages: Schema.Array(SupportRow),
  citations: Schema.Struct({ "no-map": Stats, "with-map-mcp": Stats }),
});

const decodeQuestions = Schema.decodeUnknownEffect(Schema.Array(Question));
const decodeAnswers = Schema.decodeUnknownEffect(Schema.Array(Answer));
const decodeGroups = Schema.decodeUnknownEffect(Schema.Array(Group));
const decodeKey = Schema.decodeUnknownSync(Key);
const encodePayload = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const generate = Effect.fn(function* (
  questionInput: unknown,
  answerInput: unknown,
  options: {
    repoRoot: string;
    anchors?: unknown;
    wikiPages?: unknown;
  },
) {
  const questions = yield* decodeQuestions(questionInput);
  const answers = yield* decodeAnswers(answerInput);
  if (
    questions.length !== 20 ||
    new Set(questions.map((q) => q.id)).size !== 20 ||
    questions.filter((q) => q.category === "trap").length !== 5 ||
    categories.some((c) => !questions.some((q) => q.category === c))
  )
    throw new Error("Expected 20 unique questions covering all categories, including 5 traps");
  if (answers.length !== 120) throw new Error("Expected 120 answers");
  const byTrial = new Map(
    answers.map((a) => [[a.questionId, a.run, a.condition].join("/"), a.text]),
  );
  const assignments: (typeof Row.Type)[] = [];
  const warnings: string[] = [];
  const questionsMd = ["# Questions"];
  const blind = ["# Blind answers"];
  const sheet = ["## 1. M1-3 correctness", ...table(["Trial", "Score (0/1)", "Notes"])];
  const order = yield* Random.shuffle(questions.keys());
  const masks: number[][] = [];
  for (let i = 0; i < order.length; i += 2) {
    const pattern = yield* Random.shuffle([0, 1, i % 4 === 0 ? 1 : 0]);
    masks[order[i]!] = pattern;
    masks[order[i + 1]!] = pattern.map((n) => 1 - n);
  }
  for (const [i, q] of questions.entries()) {
    const label = "Q" + (i + 1);
    const title = label + ". " + cell(q.text);
    questionsMd.push(title + " (" + (q.category === "trap" ? "location" : q.category) + ")");
    blind.push("## " + title);
    for (const run of runs) {
      blind.push("### Run " + run);
      for (const [j, candidate] of (["Candidate A", "Candidate B"] as const).entries()) {
        const condition = conditions[(j + masks[i]![run - 1]!) % 2]!;
        const text = byTrial.get([q.id, run, condition].join("/"));
        if (!text) throw new Error("Missing answer for " + label + " run " + run + " " + condition);
        const id = label + "." + run + "." + candidate.at(-1);
        assignments.push({ id, questionId: q.id, run, candidate, condition, category: q.category });
        if (text.search(sourceMarker) >= 0)
          warnings.push(
            id + " contains a source marker in answer prose. Review before distribution.",
          );
        blind.push("#### " + candidate, text);
        sheet.push("| " + id + " |  |  |");
      }
    }
  }
  const support = Effect.fn(function* (input: unknown, wiki: boolean) {
    const groups = yield* decodeGroups(input ?? []);
    const expected: (typeof SupportRow.Type)[] = [];
    if (new Set(groups.map((g) => g.name)).size !== groups.length)
      throw new Error("Duplicate sample group");
    sheet.push(
      "",
      wiki ? "## 3. M1-7 wiki checks" : "## 2. M1-1 flow anchors",
      "",
      ...table(["Sample", "Group", "Claim", "Anchor", "Excerpt summary", "支持/不支持", "Notes"]),
    );
    for (const [i, g] of groups.entries()) {
      if (g.anchors.length < (wiki ? 5 : 1)) throw new Error("Insufficient anchors for " + g.name);
      const samples = (yield* Random.shuffle(g.anchors)).slice(0, 5);
      for (const [j, a] of samples.entries()) {
        const id = (wiki ? "W" : "F") + (i + 1) + "." + (j + 1);
        expected.push({ id, group: g.name });
        sheet.push(
          "| " + [id, g.name, a.claim, a.anchor, a.summary, "", ""].map(cell).join(" | ") + " |",
        );
      }
    }
    if (wiki) {
      sheet.push(
        "",
        "Check every diagram for title, legend, source, and glossary names (Q6). Check that the overview explains the system and its parts, with details on child pages (Q9).",
        "",
        ...table(["Page", "Q6 (pass/fail/N/A)", "Q9 (pass/fail)", "Notes"]),
      );
      for (const g of groups) sheet.push("| " + cell(g.name) + " |  |  |  |");
    }
    return expected;
  });
  const flows = yield* support(options.anchors, false);
  const pages = yield* support(options.wikiPages, true);
  const stats = Effect.fn(function* (condition: (typeof conditions)[number]) {
    const group = answers.filter((answer) => answer.condition === condition);
    const checked = yield* checkCitations(
      options.repoRoot,
      group.map((answer) => answer.text),
    );
    return {
      ...checked,
      perAnswer: checked.perAnswer.map((stats, i) => ({
        questionId: group[i]!.questionId,
        run: group[i]!.run,
        ...stats,
      })),
    };
  });
  const citations = {
    "no-map": yield* stats("no-map"),
    "with-map-mcp": yield* stats("with-map-mcp"),
  };
  const payload = yield* encodePayload([
    questions,
    answers,
    assignments,
    flows,
    pages,
    sheet,
    citations,
  ]);
  const packId = Buffer.from(
    yield* Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload))),
  ).toString("hex");
  const key = { packId, assignments, flows, pages, citations };
  const files = {
    "README.md":
      "# Blind grading for Stephen\n\nKeep blinding-key.json sealed until you have saved the completed sheet. Work from questions.md, blind-answers.md, and the repository. Grade both candidates independently against the code for each run. Only Stephen assigns correctness and support. Record 1 for correct, 0 for incorrect, and reasons in Notes. In sections 2 and 3 mark each anchor 支持 or 不支持 and complete the diagram and hierarchy checks. Leave identifiers and the pack fingerprint intact.\n\nAfter grading, from the repository root run:\n\n    node scripts/reader/m1-eval/cli.ts score --sheet docs/reader/m1-blind-eval/grading-sheet.md --key docs/reader/m1-blind-eval/blinding-key.json\n",
    "questions.md": questionsMd.join("\n\n") + "\n",
    "blind-answers.md": blind.join("\n\n") + "\n",
    "grading-sheet.md": ["# Grading sheet", "", "Pack " + packId, "", ...sheet, ""].join("\n"),
  };
  return { files, key, warnings };
});

export function createBlindedEvalPackage(
  questions: unknown,
  answers: unknown,
  options: Parameters<typeof generate>[2] & { seed?: string },
) {
  const pack = generate(questions, answers, options);
  return pack.pipe(Random.withSeed(options.seed ?? SecureRandom.uuidV4Unsafe()));
}

export function unblindAndScore(gradingSheetMarkdown: string, blindingKey: unknown) {
  const key = decodeKey(blindingKey);
  if (!gradingSheetMarkdown.split(/\r?\n/).includes("Pack " + key.packId))
    throw new Error("Sheet and key do not match");
  const rows = new Map<string, string[]>();
  for (const line of gradingSheetMarkdown.split(/\r?\n/)) {
    const [id, ...cells] = line
      .trim()
      .slice(1, -1)
      .split("|")
      .map((c) => c.trim());
    if (!id || !line.trim().startsWith("|") || !/^(?:Q\d+\.\d+\.[AB]|[FW]\d+\.\d+)$/.test(id))
      continue;
    if (rows.has(id)) throw new Error("Duplicate grade " + id);
    rows.set(id, cells);
  }
  const expected = [...key.assignments, ...key.flows, ...key.pages];
  if (
    key.assignments.length !== 120 ||
    rows.size !== expected.length ||
    new Set(expected.map((r) => r.id)).size !== expected.length
  )
    throw new Error("Incomplete or inconsistent grading rows");
  const scored = key.assignments.map((a) => {
    const value = rows.get(a.id)?.[0];
    if (value !== "0" && value !== "1") throw new Error("Expected 0 or 1 for " + a.id);
    return { ...a, score: Number(value) };
  });
  const accuracy = (category?: (typeof categories)[number]) => {
    const counts = (condition: (typeof conditions)[number]) => {
      const matches = scored.filter(
        (r) => r.condition === condition && (!category || r.category === category),
      );
      return { correct: matches.reduce((n, r) => n + r.score, 0), total: matches.length };
    };
    const a = counts("no-map"),
      b = counts("with-map-mcp");
    if (!a.total || a.total !== b.total) throw new Error("Unbalanced scoring key");
    return {
      "no-map": a.correct / a.total,
      "with-map-mcp": b.correct / b.total,
      deltaPP: ((b.correct - a.correct) * 100) / a.total,
    };
  };
  const support = (samples: typeof key.flows) => {
    const groups = new Map<string, { supported: number; total: number }>();
    let supported = 0;
    for (const s of samples) {
      const value = rows.get(s.id)?.[4];
      if (value !== "支持" && value !== "不支持")
        throw new Error("Expected 支持 or 不支持 for " + s.id);
      const g = groups.get(s.group) ?? { supported: 0, total: 0 };
      g.total++;
      if (value === "支持") {
        g.supported++;
        supported++;
      }
      groups.set(s.group, g);
    }
    const byGroup = Object.fromEntries(
      Array.from(groups, ([name, g]) => [name, g.supported / g.total]),
    );
    return {
      rate: samples.length ? supported / samples.length : null,
      byGroup,
      passed: samples.length > 0 && Object.values(byGroup).every((rate) => rate >= 0.8),
    };
  };
  const overall = accuracy();
  const stats = key.citations["with-map-mcp"];
  const citationValidityRate = stats.totalCitations
    ? stats.validCitations / stats.totalCitations
    : null;
  return {
    overall,
    byCategory: Object.fromEntries(categories.map((c) => [c, accuracy(c)])),
    deltaPP: overall.deltaPP,
    passedAccuracy: overall.deltaPP >= 20,
    stopLoss: overall.deltaPP < 10,
    citationValidityRate,
    passedCitations: citationValidityRate === 1,
    passedM1_3: overall.deltaPP >= 20 && citationValidityRate === 1,
    m1_1: support(key.flows),
    q4: support(key.pages),
  };
}
