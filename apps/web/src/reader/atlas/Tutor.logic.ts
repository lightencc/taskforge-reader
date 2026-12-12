import * as Schema from "effect/Schema";

export const diagnostic = ["purpose", "flow", "boundary"] as const;
const Skill = Schema.Literals([...diagnostic, "transfer"]);
export type Skill = typeof Skill.Type;
export const levels = [0, 1, 2, 3, 4, 5] as const;
const Reflection = Schema.Struct({
  skill: Skill,
  question: Schema.String,
  answer: Schema.String,
  level: Schema.Literals(levels),
  head: Schema.String,
  at: Schema.Int,
});

export const Lesson = Schema.Struct({
  paused: Schema.Boolean,
  mode: Schema.Literals(["diagnostic", "review", "mixed"]),
  queue: Schema.Array(Skill),
  draft: Schema.String,
  narrow: Schema.Boolean,
  reflections: Schema.Array(Reflection),
});
export type Lesson = typeof Lesson.Type;

export function lessonKey(scope: string, path: string) {
  return "reader.tutor.v1:" + JSON.stringify([scope, path]);
}

export const initialLesson: Lesson = {
  paused: false,
  mode: "diagnostic",
  queue: diagnostic,
  draft: "",
  narrow: false,
  reflections: [],
};

export function advance(
  lesson: Lesson,
  response?: Omit<typeof Reflection.Type, "skill" | "answer">,
): Lesson {
  const [skill, ...queue] = lesson.queue;
  const answer = lesson.draft.trim();
  const reflections =
    response && skill && answer
      ? [
          { ...response, skill, answer },
          ...lesson.reflections.filter((entry) => entry.skill !== skill),
        ]
      : lesson.reflections;
  return { ...lesson, queue, draft: "", narrow: false, reflections };
}

export function reviewPlan(lesson: Lesson, head: string, now: number) {
  const skills: readonly Skill[] = lesson.reflections.some((entry) => entry.skill === "transfer")
    ? [...diagnostic, "transfer"]
    : diagnostic;
  return skills
    .map((skill) => {
      const last = lesson.reflections.find((entry) => entry.skill === skill);
      const days = last && last.level >= 4 ? 7 : 1;
      const due = !!last && (last.head !== head || now >= last.at + days * 86_400_000);
      return { skill, last, due };
    })
    .sort((a, b) => Number(b.due) - Number(a.due) || (a.last?.level ?? -1) - (b.last?.level ?? -1));
}
