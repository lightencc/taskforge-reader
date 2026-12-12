#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CodexSettings, ProviderInstanceId } from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { readProjectionInput } from "@taskforge-reader/analyzer";
import { projectChanges } from "@taskforge-reader/core";
import { Command, Flag } from "effect/cli";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../../../apps/server/src/config.ts";
import { projectionNarrativeInput } from "../../../apps/server/src/reader/projectionNarrative.ts";
import { makeCodexTextGeneration } from "../../../apps/server/src/textGeneration/CodexTextGeneration.ts";
import { git, gitLines } from "../../check-changed.ts";

const decodeSettings = Schema.decodeEffect(CodexSettings);
const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));
const cohort = "73b7b452882d993d2769ff86986ca2ba9e1e8abc..4a47b47dcaa641466b0534ed4181944f768d4ec6";
export const command = Command.make(
  "replay",
  {
    repo: Flag.String("repo"),
    out: Flag.String("out"),
    readOnly: Flag.Boolean("read-only-repo"),
    model: Flag.String("codex-model").pipe(Flag.optional),
    factsOnly: Flag.Boolean("facts-only").pipe(Flag.withDefault(false)),
  },
  Effect.fn(function* ({ repo, out, readOnly, model, factsOnly }) {
    if (!readOnly) return yield* Effect.fail("Pass --read-only-repo to run the pilot.");
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(repo);
    const parent = yield* fs.realPath(path.dirname(out));
    const dir = path.join(parent, path.basename(out));
    const relative = path.relative(root, dir);
    if (!(relative.startsWith(".." + path.sep) || path.isAbsolute(relative)))
      return yield* Effect.fail("Choose a new output directory outside the pilot.");
    const history = yield* gitLines(root, [
      "--no-lazy-fetch",
      "--no-optional-locks",
      "--no-replace-objects",
      "log",
      "--first-parent",
      "--reverse",
      "--format=%H %P %s",
      cohort,
      "--",
    ]);
    if (history.length !== 14) return yield* Effect.fail("Unexpected pilot history.");
    yield* fs.makeDirectory(dir, { mode: 0o700 });
    const save = (file: string, text: string) =>
      fs.writeFileString(path.join(dir, file), text, { flag: "wx", mode: 0o600 });
    const rows = yield* Effect.forEach(
      history,
      Effect.fn(function* (line: string, i: number) {
        const match =
          /^([a-f0-9]{40}) ([a-f0-9]{40}) ([a-f0-9]{40}) Merge pull request #(\d+) /.exec(line);
        if (!match || Number(match[4]) !== 835 + i)
          return yield* Effect.fail("Unexpected PR or parent count.");
        const pr = 835 + i,
          head = match[3]!;
        const base = (yield* git(root, [
          "--no-lazy-fetch",
          "--no-optional-locks",
          "--no-replace-objects",
          "merge-base",
          match[2]!,
          head,
        ]))
          .toString()
          .trim();
        const description = (yield* git(root, [
          "--no-lazy-fetch",
          "--no-optional-locks",
          "--no-replace-objects",
          "show",
          "-s",
          "--format=%b",
          match[1]!,
        ]))
          .toString()
          .trim()
          .slice(0, 8000);
        const started = yield* Clock.currentTimeMillis;
        const data = yield* Effect.tryPromise({
          try: () => readProjectionInput(root, base, head),
          catch: () => "Could not read PR #" + pr,
        });
        const report = projectChanges(data, { ranking: !factsOnly });
        const elapsedMs = (yield* Clock.currentTimeMillis) - started;
        const patch = yield* git(root, [
          "--no-lazy-fetch",
          "--no-optional-locks",
          "--no-replace-objects",
          "--attr-source=" + base,
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          "--find-renames",
          base,
          head,
          "--",
        ]);
        yield* save(pr + ".diff", patch.toString());
        yield* Console.log({ pr, files: report.files.length, elapsedMs });
        return { pr, base, head, description, elapsedMs, report };
      }),
    );
    yield* save("replay.json", yield* encode({ rows }));
    if (!factsOnly && Option.isSome(model)) {
      const modelSelection = createModelSelection(ProviderInstanceId.make("codex"), model.value, [
        { id: "reasoningEffort", value: "low" },
        { id: "serviceTier", value: "priority" },
      ]);
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "reader-narrative-" });
      const generator = yield* makeCodexTextGeneration(yield* decodeSettings({})).pipe(
        Effect.provide(ServerConfig.ServerConfig.layerTest(temp, { prefix: "reader-replay-" })),
      );
      const times = yield* Effect.forEach(
        rows,
        Effect.fn(function* ({ pr, report, description }: (typeof rows)[number]) {
          const started = yield* Clock.currentTimeMillis;
          const result = yield* generator
            .generatePrContent({
              cwd: temp,
              modelSelection,
              ...projectionNarrativeInput(report, description),
            })
            .pipe(Effect.timeout("60 seconds"), Effect.result);
          const elapsedMs = (yield* Clock.currentTimeMillis) - started;
          const body = result._tag === "Success" ? result.success.body.trim() : null;
          yield* Console.log({ pr, elapsedMs, generated: Boolean(body) });
          yield* save(
            pr + ".narrative.json",
            yield* encode({ pr, elapsedMs, body, modelSelection }),
          );
          return !!body && elapsedMs <= 60_000;
        }),
        { concurrency: 2 },
      );
      if (times.includes(false))
        return yield* Effect.fail("Narrative acceptance failed. See local results.");
    }
    if (rows.some((row) => row.report.files.length <= 50 && row.elapsedMs > 10000))
      return yield* Effect.fail("Deterministic projection exceeded 10 seconds.");
  }),
);
if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
