import * as NodeServices from "@effect/platform-node/NodeServices";
import { hashNormalizedSnippet } from "@taskforge-reader/core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect, it } from "vite-plus/test";
import { git } from "../../check-changed.ts";
import { replayCommitMaintenance } from "./commitReplay.ts";

it("counts only new node transitions across 30 commits and preserves HEAD and the worktree", async () => {
  await Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const run = (args: string[]) =>
      git(root, args).pipe(Effect.map((bytes) => bytes.toString().trim()));
    const commit = Effect.fn(function* (message: string) {
      yield* run(["add", "-A"]);
      yield* run([
        "-c",
        "user.name=Reader",
        "-c",
        "user.email=reader@example.org",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--no-verify",
        "-qm",
        message,
      ]);
    });
    yield* run(["init", "-q"]);
    const snippet = "function target() { return 1; }";
    yield* fs.writeFileString(root + "/a.ts", snippet + "\n");
    yield* commit("base");
    const baseCommit = yield* run(["rev-parse", "HEAD"]);
    for (let i = 1; i <= 30; i++) {
      if (i === 2)
        yield* fs.writeFileString(root + "/a.ts", snippet.replace("return", "   return") + "\n");
      if (i === 5) yield* fs.writeFileString(root + "/a.ts", "// moved\n\n" + snippet + "\n");
      if (i === 8) yield* fs.rename(root + "/a.ts", root + "/b.ts");
      if (i === 9) yield* fs.rename(root + "/b.ts", root + "/c.ts");
      if (i === 13) yield* fs.writeFileString(root + "/c.ts", snippet.replace("1", "2") + "\n");
      if (i === 24) yield* fs.remove(root + "/c.ts");
      yield* fs.writeFileString(root + "/unrelated", String(i));
      yield* commit(String(i));
    }
    const head = yield* run(["rev-parse", "HEAD"]);
    const anchor = {
      type: "code",
      path: "a.ts",
      range: [1, 1],
      sym: "target",
      snippet,
      snippetHash: hashNormalizedSnippet(snippet, "ts"),
      rev: { commit: baseCommit, dirtyHash: null },
    } as const;
    const result = yield* replayCommitMaintenance({
      repoRoot: root,
      baseCommit,
      confirmedNodes: [{ id: "flow", status: "confirmed", anchors: [anchor, anchor] }],
    });
    expect(result).toMatchObject({
      commitsAnalyzed: 30,
      totalTriggers: 2,
      triggersPerCommit: 2 / 30,
      passedM1_4: true,
    });
    expect(result.perCommit.map(({ needsReview, stale }) => [needsReview, stale])).toEqual(
      Array.from({ length: 30 }, (_, i) => [i === 12 ? ["flow"] : [], i === 23 ? ["flow"] : []]),
    );
    expect(yield* run(["rev-parse", "HEAD"])).toBe(head);
    expect(yield* run(["status", "--porcelain=v1", "--untracked-files=all"])).toBe("");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
});
