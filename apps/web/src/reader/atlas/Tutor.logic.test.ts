import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { advance, initialLesson, Lesson, lessonKey, reviewPlan } from "./Tutor.logic";

it("restores a private draft only for the original scope and file", () => {
  const codec = Schema.fromJsonString(Lesson);
  const paused = { ...initialLesson, paused: true, draft: "private reasoning" };
  const saved = new Map([[lessonKey("one:two", "main"), Schema.encodeSync(codec)(paused)]]);
  expect(saved.get(lessonKey("one", "two:main"))).toBeUndefined();
  expect(saved.get(lessonKey("one:two", "other"))).toBeUndefined();
  expect(Schema.decodeUnknownSync(codec)(saved.get(lessonKey("one:two", "main")))).toEqual(paused);
});

it("skips without grading and retains earlier answers when a review is skipped", () => {
  const response = { level: 0, question: "Why?", head: "a", at: 0 } as const;
  const next = advance({ ...initialLesson, draft: "Not sure" }, response);
  expect(next.queue).toEqual(["flow", "boundary"]);
  expect(next.draft).toBe("");
  const skipped = advance({ ...next, mode: "review", queue: ["purpose"], draft: "partial" });
  expect(skipped.reflections).toEqual([{ ...response, skill: "purpose", answer: "Not sure" }]);
  expect(reviewPlan(skipped, "a", 86_400_000)[0]).toMatchObject({ skill: "purpose", due: true });
  expect(reviewPlan(skipped, "b", 1)[0]).toMatchObject({ skill: "purpose", due: true });
});
