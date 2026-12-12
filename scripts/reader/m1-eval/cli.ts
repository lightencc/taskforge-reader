#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Command, Flag } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { gitLines } from "../../check-changed.ts";
import { createBlindedEvalPackage, unblindAndScore } from "./blindEval.ts";
import { checkCitations } from "./citationCheck.ts";
import { replayCommitMaintenance } from "./commitReplay.ts";
import { verifyJobProgressOnRepo, verifyMcpSecurityOnRepo } from "./pilotVerify.ts";

const read = Effect.fn(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file);
});
const json = (file: string) =>
  read(file).pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))));
const optionalJson = (file: Option.Option<string>) =>
  Option.match(file, { onNone: () => Effect.undefined, onSome: json });
const encode = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const opt = (name: string) => Flag.String(name).pipe(Flag.optional);
const generate = Command.make(
  "generate-blind-pack",
  {
    questions: Flag.String("questions"),
    answers: Flag.String("answers"),
    repo: Flag.String("repo"),
    out: Flag.String("out"),
    anchors: opt("anchors"),
    wikiPages: opt("wiki-pages"),
    seed: opt("seed"),
  },
  Effect.fn(function* (args) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const seed = Option.getOrUndefined(args.seed);
    const pack = yield* createBlindedEvalPackage(
      yield* json(args.questions),
      yield* json(args.answers),
      {
        repoRoot: args.repo,
        ...(seed === undefined ? {} : { seed }),
        anchors: yield* optionalJson(args.anchors),
        wikiPages: yield* optionalJson(args.wikiPages),
      },
    );
    for (const warning of pack.warnings) yield* Console.warn(warning);
    const parent = path.dirname(path.resolve(args.out));
    yield* fs.makeDirectory(parent, { recursive: true });
    const stage = yield* fs.makeTempDirectoryScoped({ directory: parent, prefix: ".m1-pack-" });
    const bundle = path.join(stage, "pack");
    yield* fs.makeDirectory(bundle);
    for (const [name, text] of Object.entries({
      ...pack.files,
      "blinding-key.json": encode(pack.key),
    })) {
      yield* fs.writeFileString(path.join(bundle, name), text, { flag: "wx", mode: 0o600 });
    }
    yield* fs.rename(bundle, args.out);
  }, Effect.scoped),
);
const score = Command.make(
  "score",
  { sheet: Flag.String("sheet"), key: Flag.String("key") },
  Effect.fn(function* ({ sheet, key }) {
    yield* Console.log(encode(unblindAndScore(yield* read(sheet), yield* json(key))));
  }),
);
const decodeTexts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ text: Schema.String })),
);
const citations = Command.make(
  "check-citations",
  { repo: Flag.String("repo"), answers: Flag.String("answers") },
  Effect.fn(function* ({ repo, answers }) {
    const data = yield* decodeTexts(yield* json(answers));
    yield* Console.log(
      encode(
        yield* checkCitations(
          repo,
          data.map((a) => a.text),
        ),
      ),
    );
  }),
);
const Code = Schema.Struct({
  type: Schema.Literal("code"),
  path: Schema.String,
  range: Schema.Tuple([Schema.Int, Schema.Int]),
  rev: Schema.Struct({ commit: Schema.String, dirtyHash: Schema.NullOr(Schema.String) }),
  sym: Schema.optionalKey(Schema.String),
  snippetHash: Schema.String,
  snippet: Schema.String,
  beforeContext: Schema.optionalKey(Schema.String),
  afterContext: Schema.optionalKey(Schema.String),
});
const Nodes = Schema.Array(
  Schema.Struct({
    id: Schema.NonEmptyString,
    status: Schema.Literal("confirmed"),
    anchors: Schema.Array(
      Schema.Union([
        Code,
        Schema.Struct({ type: Schema.Literal("doc"), path: Schema.String, section: Schema.String }),
        Schema.Struct({ type: Schema.Literal("external"), url: Schema.String }),
      ]),
    ),
  }),
);
const decodeNodes = Schema.decodeUnknownEffect(Nodes);
const replay = Command.make(
  "replay-commits",
  {
    repo: Flag.String("repo"),
    nodes: Flag.String("nodes"),
    count: Flag.Int("count").pipe(Flag.withDefault(30)),
    out: opt("out"),
  },
  Effect.fn(function* ({ repo, nodes, count, out }) {
    if (count < 1 || !Number.isSafeInteger(count))
      throw new Error("Expected positive commit count");
    const history = yield* gitLines(repo, [
      "rev-list",
      "--first-parent",
      "--max-count=" + (count + 1),
      "HEAD",
      "--",
    ]);
    if (history.length !== count + 1) throw new Error("Insufficient history");
    const report = encode(
      yield* replayCommitMaintenance({
        repoRoot: repo,
        headCommit: history[0]!,
        baseCommit: history[count]!,
        commitCount: count,
        confirmedNodes: yield* decodeNodes(yield* json(nodes)),
      }),
    );
    if (Option.isSome(out)) {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(repo);
      const parent = yield* fs.realPath(path.dirname(out.value));
      const relative = path.relative(root, path.join(parent, path.basename(out.value)));
      if (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))
        throw new Error("Save the replay report outside the target repository");
      yield* fs.writeFileString(out.value, report, { flag: "wx" });
    } else yield* Console.log(report);
  }),
);
const verifyJobs = Command.make(
  "verify-jobs",
  {
    repo: Flag.String("repo"),
    readerDir: Flag.String("reader-dir"),
    home: Flag.String("home"),
    since: opt("since"),
    out: opt("out"),
  },
  Effect.fn(function* ({ repo, readerDir, home, since, out }) {
    const sinceCommit = Option.getOrUndefined(since);
    const report = encode(
      yield* Effect.promise(() =>
        verifyJobProgressOnRepo({
          repoRoot: repo,
          readerDir,
          homeDir: home,
          ...(sinceCommit === undefined ? {} : { sinceCommit }),
        }),
      ),
    );
    if (Option.isSome(out)) {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(out.value, report);
    } else yield* Console.log(report);
  }),
);
const verifySecurity = Command.make(
  "verify-security",
  {
    repo: Flag.String("repo"),
    readerDir: Flag.String("reader-dir"),
    home: Flag.String("home"),
    out: opt("out"),
  },
  Effect.fn(function* ({ repo, readerDir, home, out }) {
    const report = encode(verifyMcpSecurityOnRepo({ repoRoot: repo, readerDir, homeDir: home }));
    if (Option.isSome(out)) {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(out.value, report);
    } else yield* Console.log(report);
  }),
);
export const command = Command.make("m1-eval").pipe(
  Command.withSubcommands([generate, score, replay, citations, verifyJobs, verifySecurity]),
);
if (import.meta.main)
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
