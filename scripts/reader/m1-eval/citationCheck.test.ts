import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { expect, it } from "vite-plus/test";
import { checkCitations } from "./citationCheck.ts";

it("checks each occurrence against real files and physical lines in the repository", async () => {
  await Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const repo = dir + "/repo";
    yield* fs.makeDirectory(repo);
    yield* fs.writeFileString(repo + "/a.ts", "line\r\n".repeat(201));
    yield* fs.writeFileString(dir + "/outside.ts", "outside");
    yield* fs.symlink(dir + "/outside.ts", repo + "/link.ts");
    const result = yield* checkCitations(repo, [
      "a.ts:1-200 a.ts#L1-L5 a.ts 1-5 a.ts:201",
      "a.ts:202 a.ts:0 a.ts:5-1 a.ts:1-201 missing.ts:1 ../outside.ts:1 link.ts:1",
    ]);
    expect(result).toMatchObject({
      totalCitations: 11,
      validCitations: 4,
      invalidCitations: 7,
      validityRate: 4 / 11,
    });
    expect(result.perAnswer.map((r) => r.validityRate)).toEqual([1, 0]);
    expect(result.details.slice(4).map((c) => c.error)).toEqual([
      "Outside line bounds",
      "Outside line bounds",
      "Outside line bounds",
      "Span exceeds 200 lines",
      "Missing or unreadable file",
      "Unsafe repository path",
      "Outside repository",
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.runPromise);
});
