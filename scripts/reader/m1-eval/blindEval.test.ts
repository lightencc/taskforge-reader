import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command } from "effect/cli";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect, it } from "vite-plus/test";
import { createBlindedEvalPackage, unblindAndScore } from "./blindEval.ts";
import { command } from "./cli.ts";

const questions = Array.from({ length: 20 }, (_, i) => ({
  id: "reader-mcp-" + i,
  category: i < 5 ? "trap" : ["location", "flow", "invariant"][i % 3],
  text: "Where is feature " + i + "?",
}));
const answers = questions.flatMap((q) =>
  [1, 2, 3].flatMap((run) =>
    ["no-map", "with-map-mcp"].map((condition) => ({
      questionId: q.id,
      condition,
      run,
      text: "See sample.ts:1",
      source: "MAP.md",
      model: "private-eval-model",
    })),
  ),
);
const samples = [
  {
    name: "Signup",
    anchors: Array.from({ length: 6 }, (_, i) => ({
      claim: "claim " + i,
      anchor: "sample.ts:1",
      summary: "excerpt",
    })),
  },
];
const pack = (q: unknown, a: unknown) =>
  createBlindedEvalPackage(q, a, { repoRoot: ".", seed: "test" }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.runPromise,
  );

it("requires 20 distinct questions, five traps, category coverage and one answer per trial", async () => {
  await expect(pack(questions.slice(1), answers)).rejects.toThrow("20 unique");
  await expect(
    pack(
      questions.map((q, i) => (i === 0 ? { ...q, category: "flow" } : q)),
      answers,
    ),
  ).rejects.toThrow("5 traps");
  await expect(
    pack(
      questions.map((q) => (q.category === "location" ? { ...q, category: "flow" } : q)),
      answers,
    ),
  ).rejects.toThrow("all categories");
  await expect(pack(questions, answers.slice(1))).rejects.toThrow("120 answers");
  await expect(pack(questions, [answers[1], ...answers.slice(1)])).rejects.toThrow(
    "Missing answer",
  );
});

it("generates a balanced repeatable review pack and scores only completed human grades", async () => {
  await Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(dir + "/sample.ts", "return true;\n");
    const options = { repoRoot: dir, anchors: samples, wikiPages: samples, seed: "blind" };
    const result = yield* createBlindedEvalPackage(questions, answers, options);
    const { key, files } = result;
    expect((yield* createBlindedEvalPackage(questions, answers, options)).key).toEqual(key);
    expect(
      (yield* createBlindedEvalPackage(questions, answers, { ...options, seed: "different" })).key
        .assignments,
    ).not.toEqual(key.assignments);
    expect(key.assignments).toHaveLength(120);
    const candidateA = key.assignments.filter((row) => row.candidate === "Candidate A");
    for (const q of questions)
      expect(
        new Set(candidateA.filter((row) => row.questionId === q.id).map((row) => row.condition))
          .size,
      ).toBe(2);
    for (const run of [1, 2, 3])
      expect(
        candidateA.filter((row) => row.run === run && row.condition === "no-map"),
      ).toHaveLength(10);
    expect(Object.values(files).join("\n")).not.toMatch(
      /no-map|with-map|MAP\.md|reader-mcp|private-eval-model/,
    );
    expect(key.citations["with-map-mcp"]).toMatchObject({ totalCitations: 60, validityRate: 1 });
    expect(key.flows).toHaveLength(5);
    expect(key.pages).toHaveLength(5);
    const sheet = files["grading-sheet.md"];
    expect(() => unblindAndScore(sheet, key)).toThrow("Expected 0 or 1");
    const graded = (extraCorrect: number) => {
      let i = 0;
      let filled = sheet;
      for (const row of key.assignments) {
        const value = Number(row.condition === "with-map-mcp" && i++ < extraCorrect);
        filled = filled.replace("| " + row.id + " |  |", "| " + row.id + " | " + value + " |");
      }
      return filled.replace(
        /^\| ([FW])1\.(\d)( .*?) \|  \|  \|$/gm,
        (_line, kind, n, body) =>
          "| " +
          kind +
          "1." +
          n +
          body +
          " | " +
          (Number(n) <= (kind === "W" ? 3 : 4) ? "支持" : "不支持") +
          " |  |",
      );
    };
    expect(unblindAndScore(graded(12), key)).toMatchObject({
      overall: { "no-map": 0, "with-map-mcp": 0.2 },
      byCategory: { trap: { "with-map-mcp": 0.8 } },
      deltaPP: 20,
      passedM1_3: true,
      stopLoss: false,
      citationValidityRate: 1,
      m1_1: { rate: 0.8, passed: true },
      q4: { rate: 0.6, passed: false },
    });
    expect(unblindAndScore(graded(6), key).stopLoss).toBe(false);
    expect(unblindAndScore(graded(5), key).stopLoss).toBe(true);
    const leaky = yield* createBlindedEvalPackage(
      questions,
      [{ ...answers[0], text: "I used reader-mcp." }, ...answers.slice(1)],
      options,
    );
    expect(leaky.warnings).toHaveLength(1);
    expect(leaky.files["blind-answers.md"]).toContain("I used reader-mcp.");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
});

it("writes a separate key and four reviewer files through the CLI", async () => {
  const questionJson = JSON.stringify(questions);
  const answerJson = JSON.stringify(answers);
  await Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    yield* fs.writeFileString(dir + "/questions.json", questionJson);
    yield* fs.writeFileString(dir + "/answers.json", answerJson);
    yield* Command.runWith(command, { version: "1" })([
      "generate-blind-pack",
      "--questions",
      dir + "/questions.json",
      "--answers",
      dir + "/answers.json",
      "--repo",
      dir,
      "--out",
      dir + "/pack",
    ]);
    expect((yield* fs.readDirectory(dir + "/pack")).toSorted()).toEqual([
      "README.md",
      "blind-answers.md",
      "blinding-key.json",
      "grading-sheet.md",
      "questions.md",
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
});
