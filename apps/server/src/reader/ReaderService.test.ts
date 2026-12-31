import { ReaderWikiModel } from "./jobs/ReaderWikiModel.ts";
import { classifyWikiProviderError } from "./jobs/executors.ts";
import { ProviderInstanceId, TextGenerationError } from "@t3tools/contracts";
import {
  hashNormalizedSnippet,
  parseCorrectionsJsonl,
  parseReaderYaml,
  stringifyReaderYaml,
} from "@taskforge-reader/core";
// oxlint-disable effecttsgo/node-builtin-import -- synthetic Wiki jobs run in disposable Git repositories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { git as readerGit } from "@taskforge-reader/analyzer";
import { ReaderSqliteStore } from "@taskforge-reader/mcp";
import { computeSnippetHash, normalizeSnippet } from "@taskforge/reader-relocation";
import {
  AuthAccessReadScope,
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationReadScope,
  type ReaderJobSnapshot,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  READER_WS_METHODS,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type Project,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Stream from "effect/Stream";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { rpcInstrumentationLayer } from "../observability/RpcInstrumentation.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ReaderDatabase from "./ReaderDatabase.ts";
import * as ReaderRpc from "./ReaderRpcHandlers.ts";
import * as ProjectionService from "./ProjectionService.ts";
import * as ReaderService from "./ReaderService.ts";
import { extractMarkdownCodeRefLinks, resolveMessageCodeRefs } from "./RefResolver.ts";
import * as RefResolverReactor from "./RefResolverReactor.ts";

const GIT_TEST_ENV: NodeJS.ProcessEnv = {
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
};

const runGit = Effect.fn("ReaderServiceTest.runGit")(function* (
  cwd: string,
  args: ReadonlyArray<string>,
) {
  const runner = yield* ProcessRunner.ProcessRunner;
  const output = yield* runner.run({
    command: "git",
    args,
    cwd,
    env: GIT_TEST_ENV,
    timeout: "15 seconds",
  });
  assert.strictEqual(output.code, 0, `git ${args.join(" ")} failed: ${output.stderr}`);
  return output.stdout.trim();
});

const initGitRepo = Effect.fn("ReaderServiceTest.initGitRepo")(function* (cwd: string) {
  yield* runGit(cwd, ["init"]);
  yield* runGit(cwd, ["config", "user.name", "Reader Test"]);
  yield* runGit(cwd, ["config", "user.email", "reader@test.local"]);
});

const commitAll = Effect.fn("ReaderServiceTest.commitAll")(function* (
  cwd: string,
  message: string,
) {
  yield* runGit(cwd, ["add", "-A"]);
  yield* runGit(cwd, ["commit", "-m", message]);
  return yield* runGit(cwd, ["rev-parse", "HEAD"]);
});

const projectionFor = (root: string) =>
  ProjectionService.make(
    () => Effect.succeed(root),
    () => Effect.die("Unsolicited model invocation"),
  );
function makeTestLayer(input: {
  readonly workspaceRoot: string;
  readonly wiki?: ReaderWikiModel["Service"];
  readonly projectId?: ProjectId;
  readonly threadId?: ThreadId;
  readonly dbPath?: string;
  readonly messagesByRun?: ReadonlyMap<RunId, ReadonlyArray<OrchestrationV2ConversationMessage>>;
}) {
  const projectId = input.projectId ?? ProjectId.make("project:reader-test");
  const threadId = input.threadId ?? ThreadId.make("thread:reader-test");
  const dbLayer =
    input.dbPath === undefined
      ? ReaderDatabase.layerMemory
      : ReaderDatabase.layerFromPath(input.dbPath);

  const projectServiceLayer = Layer.succeed(ProjectService.ProjectService, {
    getById: (id: ProjectId) =>
      Effect.succeed(
        id === projectId
          ? Option.some({
              id: projectId,
              title: "Reader Test",
              workspaceRoot: input.workspaceRoot,
            } as unknown as Project)
          : Option.none(),
      ),
  } as unknown as ProjectService.ProjectService["Service"]);

  const threadManagementLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (id: ThreadId) =>
      Effect.succeed(
        id === threadId
          ? ({
              id: threadId,
              projectId,
              worktreePath: null,
            } as unknown as OrchestrationV2ThreadShell)
          : null,
      ),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

  const orchestratorLayer = Layer.succeed(Orchestrator.OrchestratorV2, {
    streamDomainEvents: Stream.empty,
  } as unknown as Orchestrator.OrchestratorV2["Service"]);

  const projectionStoreLayer = Layer.succeed(ProjectionStore.ProjectionStoreV2, {
    getThreadRecords: ((
      _id: ThreadId,
      _fields: ReadonlyArray<string>,
      filter?: {
        readonly messageRunIds?: ReadonlyArray<RunId>;
      },
    ) => {
      const runId = filter?.messageRunIds?.[0];
      const messages = runId === undefined ? [] : (input.messagesByRun?.get(runId) ?? []);
      return Effect.succeed({
        thread: { id: threadId, projectId } as unknown as OrchestrationV2AppThread,
        messages,
      });
    }) as ProjectionStore.ProjectionStoreV2["Service"]["getThreadRecords"],
  } as unknown as ProjectionStore.ProjectionStoreV2["Service"]);

  const baseDeps = Layer.mergeAll(
    input.wiki ? Layer.succeed(ReaderWikiModel, input.wiki) : Layer.empty,
    projectServiceLayer,
    threadManagementLayer,
    orchestratorLayer,
    projectionStoreLayer,
    ProcessRunner.layer,
    dbLayer,
  );

  const readerServiceLayer = ReaderService.layer.pipe(Layer.provideMerge(baseDeps));
  const reactorLayer = RefResolverReactor.layer.pipe(Layer.provideMerge(readerServiceLayer));
  return reactorLayer.pipe(Layer.provideMerge(NodeServices.layer));
}

describe("ProjectionService", () => {
  it.live("flags a forbidden dependency and an invariant touch on independent PR heads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "reader-projection-" }),
      );
      const projectId = ProjectId.make("project:projection");
      const write = (file: string, source: string) =>
        fs.writeFileString(path.join(root, file), source + "\n");
      yield* initGitRepo(root);
      for (const dir of ["ui", "api", ".reader/structure", ".reader/intent"]) {
        yield* fs.makeDirectory(path.join(root, dir), { recursive: true });
      }
      yield* write(
        ".reader/structure/architecture.yaml",
        `modules:
  - {id: ui, paths: ["ui/**"]}
  - {id: api, paths: ["api/**"]}
rules: [{forbid: "ui -> api"}]`,
      );
      yield* write(
        ".reader/intent/invariants.yaml",
        `- id: invariant.owner
  title: Single owner
  anchors: [{type: code, path: api/owner.ts}]`,
      );
      yield* write("api/owner.ts", "export const owner = 1;");
      yield* write("ui/start.ts", "export const version = 1;");
      const base = yield* commitAll(root, "base");
      yield* runGit(root, ["switch", "-c", "forbidden"]);
      yield* write("ui/start.ts", 'import { owner } from "../api/owner";');
      const forbidden = yield* commitAll(root, "add forbidden import");
      yield* runGit(root, ["switch", "-c", "touch", base]);
      yield* write("api/owner.ts", "export const owner = 2;");
      const head = yield* commitAll(root, "change owner");
      yield* write("api/owner.ts", "export const owner = 3;");
      const service = yield* projectionFor(root);
      const violation = yield* service.get({
        projectId,
        base,
        head: "forbidden",
        mergeBase: true,
      });
      assert.strictEqual(violation.head, forbidden);
      assert.strictEqual(violation.added.length, 1);
      assert.isTrue(!!violation.added[0]?.violatedRule);
      assert.deepStrictEqual(violation.added[0]?.paths, ["ui/start.ts"]);
      assert.isEmpty(violation.invariants);
      assert.strictEqual(yield* service.risk({ projectId, base, head: forbidden }), "high");
      const touch = yield* service.get({ projectId, base: "", head, ranking: false });
      assert.strictEqual(touch.base, base);
      yield* runGit(root, ["tag", "v1", base]);
      const previous = yield* service.get({ projectId, base: "HEAD^", head: "touch" });
      assert.strictEqual(previous.base, base);
      assert.strictEqual(previous.head, head);
      const tagged = yield* service.get({ projectId, base: "v1", head: head.slice(0, 10) });
      assert.deepStrictEqual(tagged, previous);
      assert.isEmpty(touch.added);
      assert.deepStrictEqual(touch.invariants, [
        { id: "invariant.owner", title: "Single owner", paths: ["api/owner.ts"] },
      ]);
      assert.isNull(touch.level);
      assert.isNull(touch.files[0]?.score);
      const patch = yield* service.diff({ projectId, base, head, path: "api/owner.ts" });
      assert.include(patch, "+export const owner = 2;");
      assert.notInclude(patch, "owner = 3");
      assert.strictEqual(
        (yield* service.diff({ projectId, base, head, path: "../escape" }).pipe(Effect.flip)).code,
        "invalid_path",
      );
      assert.strictEqual(
        (yield* service.get({ projectId, base, head: "--help" }).pipe(Effect.flip)).code,
        "invalid_revision",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
  );
});

describe("extractMarkdownCodeRefLinks", () => {
  it("extracts markdown, inline code, #L, and file:// links in exact order while skipping fences and traversal", () => {
    const cwd = "/repo";
    const markdown = [
      "Look at `src/a.ts:10-20` and [b](src/b.ts#L5-L8).",
      "Also [`src/c.ts:3`](src/c.ts:3) and [d](file:///repo/src/d.ts#L2-L4).",
      "Skip [escape](../../etc/passwd:1) and fenced blocks:",
      "```ts",
      "// `src/ignored.ts:1-2` and [nope](src/ignored.ts:3)",
      "```",
      "Finally `src/e.ts:7`.",
      "And label ranges [`ws.ts:1226-1233`](apps/server/src/ws.ts) and [L10–20](src/f.ts).",
    ].join("\n");

    const links = extractMarkdownCodeRefLinks(markdown, cwd, cwd);
    assert.deepStrictEqual(links, [
      { linkIndex: 0, path: "src/a.ts", startLine: 10, endLine: 20 },
      { linkIndex: 1, path: "src/b.ts", startLine: 5, endLine: 8 },
      { linkIndex: 2, path: "src/c.ts", startLine: 3, endLine: 3 },
      { linkIndex: 3, path: "src/d.ts", startLine: 2, endLine: 4 },
      { linkIndex: 4, path: "src/e.ts", startLine: 7, endLine: 7 },
      { linkIndex: 5, path: "apps/server/src/ws.ts", startLine: 1226, endLine: 1233 },
      { linkIndex: 6, path: "src/f.ts", startLine: 10, endLine: 20 },
    ]);
  });
});

describe("RefResolver & ReaderService", () => {
  it.effect("resolves clean git commits, dirty working tree edits, and non-git directories", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const gitDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-git-" }),
      );
      const plainDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-plain-" }),
      );

      yield* fs.makeDirectory(path.join(gitDir, "src"), { recursive: true });
      const fileSource = [
        "export function alpha(value: number) {",
        "  const doubled = value * 2;",
        "  return doubled + 1;",
        "}",
      ].join("\n");
      yield* fs.writeFileString(path.join(gitDir, "src/math.ts"), fileSource);

      yield* fs.makeDirectory(path.join(plainDir, "src"), { recursive: true });
      yield* fs.writeFileString(path.join(plainDir, "src/plain.ts"), fileSource);

      const threadId = ThreadId.make("thread:resolver-states");
      const msgClean = MessageId.make("msg:clean");
      const msgDirty = MessageId.make("msg:dirty");
      const msgPlain = MessageId.make("msg:plain");

      yield* Effect.gen(function* () {
        yield* initGitRepo(gitDir);
        const headSha = yield* commitAll(gitDir, "initial");

        const cleanRefs = yield* resolveMessageCodeRefs({
          threadId,
          messageId: msgClean,
          markdown: "See [alpha](src/math.ts:1-4).",
          cwd: gitDir,
        });
        assert.strictEqual(cleanRefs.length, 1);
        assert.strictEqual(cleanRefs[0]!.commitSha, headSha);
        assert.strictEqual(cleanRefs[0]!.dirtyHash, null);
        assert.strictEqual(cleanRefs[0]!.sym, "alpha");
        assert.strictEqual(cleanRefs[0]!.linkIndex, 0);

        yield* fs.writeFileString(
          path.join(gitDir, "src/math.ts"),
          `${fileSource}\n// dirty uncommitted comment\n`,
        );
        const dirtyRefs = yield* resolveMessageCodeRefs({
          threadId,
          messageId: msgDirty,
          markdown: "Modified `src/math.ts:2-3`.",
          cwd: gitDir,
        });
        assert.strictEqual(dirtyRefs.length, 1);
        assert.strictEqual(dirtyRefs[0]!.commitSha, headSha);
        assert.isNotNull(dirtyRefs[0]!.dirtyHash);
        assert.strictEqual(dirtyRefs[0]!.sym, "alpha");

        const plainRefs = yield* resolveMessageCodeRefs({
          threadId,
          messageId: msgPlain,
          markdown: "Non-git `src/plain.ts#L1-L4`.",
          cwd: plainDir,
        });
        assert.strictEqual(plainRefs.length, 1);
        assert.strictEqual(plainRefs[0]!.commitSha, null);
        assert.strictEqual(plainRefs[0]!.dirtyHash, null);
        assert.strictEqual(plainRefs[0]!.sym, "alpha");

        const db = yield* ReaderDatabase.ReaderDatabase;
        const stored = yield* db.listCodeRefs(threadId, [msgClean, msgDirty]);
        assert.strictEqual(stored.length, 2);
      }).pipe(Effect.provide(makeTestLayer({ workspaceRoot: gitDir, threadId })));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "resolveCodeRef reports exact, moved (line shift & rename), changed with oldSnippet, and lost (unreachable commit & out-of-bounds)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-reloc-" }),
        );
        yield* fs.makeDirectory(path.join(repoDir, "src"), { recursive: true });

        const v1 = [
          "export function computeTotal(price: number, tax: number) {",
          "  const subtotal = price * 100;",
          "  return subtotal + tax;",
          "}",
          "",
          "export function helper() {",
          "  return 42;",
          "}",
        ].join("\n");
        yield* fs.writeFileString(path.join(repoDir, "src/billing.ts"), v1);

        const originalSnippet = [
          "export function computeTotal(price: number, tax: number) {",
          "  const subtotal = price * 100;",
          "  return subtotal + tax;",
          "}",
        ].join("\n");
        const originalHash = computeSnippetHash(
          normalizeSnippet(originalSnippet, "src/billing.ts"),
        );

        yield* Effect.gen(function* () {
          yield* initGitRepo(repoDir);
          const commit1 = yield* commitAll(repoDir, "v1");
          const service = yield* ReaderService.ReaderService;

          // 1. exact
          const exact = yield* service.resolveCodeRef({
            cwd: repoDir,
            path: "src/billing.ts",
            startLine: 1,
            endLine: 4,
            rev: { commit: commit1, dirtyHash: null },
            snippetHash: originalHash,
            snippet: originalSnippet,
            sym: "computeTotal",
          });
          assert.strictEqual(exact.codeRef.status, "exact");
          assert.deepStrictEqual(exact.codeRef.resolvedRange, [1, 4]);
          assert.strictEqual(exact.oldSnippet, null);
          assert.strictEqual(exact.language, "typescript");
          assert.strictEqual(exact.totalLines, 8);

          // 2a. moved (shifted lines)
          const v2Moved = ["// header 1", "// header 2", "// header 3", v1].join("\n");
          yield* fs.writeFileString(path.join(repoDir, "src/billing.ts"), v2Moved);
          const moved = yield* service.resolveCodeRef({
            cwd: repoDir,
            path: "src/billing.ts",
            startLine: 1,
            endLine: 4,
            rev: { commit: commit1, dirtyHash: null },
            snippetHash: originalHash,
            snippet: originalSnippet,
            sym: "computeTotal",
          });
          assert.strictEqual(moved.codeRef.status, "moved");
          assert.deepStrictEqual(moved.codeRef.resolvedRange, [4, 7]);
          assert.strictEqual(moved.oldSnippet, null);

          // 2b. changed (same symbol, different body) -> oldSnippet recovered from commit1
          const v3Changed = [
            "export function computeTotal(price: number, tax: number) {",
            "  const discounted = price * 90;",
            "  return discounted + tax;",
            "}",
            "",
            "export function helper() {",
            "  return 42;",
            "}",
          ].join("\n");
          yield* fs.writeFileString(path.join(repoDir, "src/billing.ts"), v3Changed);
          const changed = yield* service.resolveCodeRef({
            cwd: repoDir,
            path: "src/billing.ts",
            startLine: 1,
            endLine: 4,
            rev: { commit: commit1, dirtyHash: null },
            snippetHash: originalHash,
            snippet: originalSnippet,
            sym: "computeTotal",
          });
          assert.strictEqual(changed.codeRef.status, "changed");
          assert.deepStrictEqual(changed.codeRef.resolvedRange, [1, 4]);
          assert.strictEqual(changed.oldSnippet, originalSnippet);

          // 2c. moved via git rename
          yield* fs.writeFileString(path.join(repoDir, "src/billing.ts"), v1);
          yield* runGit(repoDir, ["mv", "src/billing.ts", "src/pricing.ts"]);
          yield* commitAll(repoDir, "rename billing to pricing");
          const renamed = yield* service.resolveCodeRef({
            cwd: repoDir,
            path: "src/billing.ts",
            startLine: 1,
            endLine: 4,
            rev: { commit: commit1, dirtyHash: null },
            snippetHash: originalHash,
            snippet: originalSnippet,
            sym: "computeTotal",
          });
          assert.strictEqual(renamed.codeRef.status, "moved");
          assert.strictEqual(renamed.codeRef.resolvedPath, "src/pricing.ts");
          assert.deepStrictEqual(renamed.codeRef.resolvedRange, [1, 4]);
          assert.strictEqual(renamed.fileContent, v1);

          // 3a. lost with unreachable commit -> commitUnreachable: true + fallback oldSnippet
          const unreachableSha = "deadbeef".repeat(5);
          const unreachable = yield* service.resolveCodeRef({
            cwd: repoDir,
            path: "src/nonexistent.ts",
            startLine: 1,
            endLine: 2,
            rev: { commit: unreachableSha, dirtyHash: null },
            snippetHash: originalHash,
            snippet: originalSnippet,
          });
          assert.strictEqual(unreachable.codeRef.status, "lost");
          assert.strictEqual(unreachable.codeRef.commitUnreachable, true);
          assert.strictEqual(unreachable.codeRef.resolvedRange, null);
          assert.strictEqual(unreachable.oldSnippet, originalSnippet);

          // 3b. lost with out-of-bounds line range (never clamped even when file has blank lines)
          const outOfBounds = yield* service.resolveCodeRef({
            cwd: repoDir,
            path: "src/pricing.ts",
            startLine: 99,
            endLine: 105,
          });
          assert.strictEqual(outOfBounds.codeRef.status, "lost");
          assert.strictEqual(outOfBounds.codeRef.reason, "out-of-bounds");
          assert.strictEqual(outOfBounds.codeRef.resolvedRange, null);
        }).pipe(Effect.provide(makeTestLayer({ workspaceRoot: repoDir })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rejects path traversal and invalid revision refs in resolveCodeRef and checkAnchors",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-sec-" }),
        );

        yield* Effect.gen(function* () {
          const service = yield* ReaderService.ReaderService;

          const traversalErr = yield* service
            .resolveCodeRef({
              cwd: repoDir,
              path: "../outside.txt",
              startLine: 1,
            })
            .pipe(Effect.flip);
          assert.strictEqual(traversalErr._tag, "ReaderRpcError");
          assert.strictEqual(traversalErr.code, "invalid_path");

          const badRevErr = yield* service
            .resolveCodeRef({
              cwd: repoDir,
              path: "src/index.ts",
              startLine: 1,
              rev: { commit: "--upload-pack=evil", dirtyHash: null },
            })
            .pipe(Effect.flip);
          assert.strictEqual(badRevErr._tag, "ReaderRpcError");
          assert.strictEqual(badRevErr.code, "invalid_revision");

          const batchTraversalErr = yield* service
            .checkAnchors({
              cwd: repoDir,
              anchors: [{ path: "../../secret.txt", startLine: 1 }],
            })
            .pipe(Effect.flip);
          assert.strictEqual(batchTraversalErr.code, "invalid_path");

          const batchBadRevErr = yield* service
            .checkAnchors({
              cwd: repoDir,
              anchors: [
                {
                  path: "src/index.ts",
                  startLine: 1,
                  rev: { commit: "--upload-pack=evil", dirtyHash: null },
                },
              ],
            })
            .pipe(Effect.flip);
          assert.strictEqual(batchBadRevErr.code, "invalid_revision");
        }).pipe(Effect.provide(makeTestLayer({ workspaceRoot: repoDir })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "checkAnchors validates batches, registers nodeId/sym, and streams monotonic subscribeCodeRefs updates",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-sub-" }),
        );
        yield* fs.makeDirectory(path.join(repoDir, "src"), { recursive: true });
        yield* fs.writeFileString(
          path.join(repoDir, "src/task.ts"),
          [
            "export function createTask(name: string) {",
            "  return { name, done: false };",
            "}",
          ].join("\n"),
        );

        const threadId = ThreadId.make("thread:sub-test");
        const otherThreadId = ThreadId.make("thread:other");
        const messageId = MessageId.make("msg:anchors");

        yield* Effect.gen(function* () {
          const service = yield* ReaderService.ReaderService;
          const { latest, changes } = yield* service.subscribeCodeRefs({ threadId });
          assert.strictEqual(latest.threadId, threadId);
          assert.strictEqual(latest.sequence, 0);
          assert.deepStrictEqual(latest.codeRefs, []);

          const updatesFiber = yield* changes.pipe(
            Stream.take(2),
            Stream.runCollect,
            Effect.forkScoped,
          );

          // Updates for another thread must not leak into this thread's subscription.
          yield* service.publishThreadUpdate(otherThreadId);

          const batch = yield* service.checkAnchors({
            cwd: repoDir,
            threadId,
            messageId,
            register: true,
            anchors: [
              {
                path: "src/task.ts",
                startLine: 1,
                endLine: 3,
                nodeId: "flow.task-create#1",
                linkIndex: 0,
              },
              {
                path: "src/missing.ts",
                startLine: 1,
                endLine: 2,
                linkIndex: 1,
              },
            ],
          });
          assert.strictEqual(batch.results.length, 2);
          assert.strictEqual(batch.results[0]!.status, "exact");
          assert.strictEqual(batch.results[0]!.sym, "createTask");
          assert.strictEqual(batch.results[0]!.nodeId, "flow.task-create#1");
          assert.strictEqual(batch.results[1]!.status, "lost");

          yield* service.publishThreadUpdate(threadId);

          const updates = yield* Fiber.join(updatesFiber);
          assert.strictEqual(updates.length, 2);
          assert.strictEqual(updates[0]!.sequence, 1);
          assert.strictEqual(updates[1]!.sequence, 2);
          assert.strictEqual(updates[0]!.codeRefs[0]!.nodeId, "flow.task-create#1");
          assert.strictEqual(updates[0]!.codeRefs[0]!.sym, "createTask");

          const listed = yield* service.getCodeRefs({ threadId });
          assert.strictEqual(listed.codeRefs.length, 2);
          assert.strictEqual(listed.codeRefs[0]!.nodeId, "flow.task-create#1");
        }).pipe(Effect.scoped, Effect.provide(makeTestLayer({ workspaceRoot: repoDir, threadId })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "RefResolverReactor resolves on checkpoint/turn-item events, cleans up on thread delete, and persists to isolated reader.sqlite",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-reactor-" }),
        );
        const stateDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-state-" }),
        );
        const readerDbPath = path.join(stateDir, "reader.sqlite");

        yield* fs.makeDirectory(path.join(repoDir, "src"), { recursive: true });
        yield* fs.writeFileString(
          path.join(repoDir, "src/app.ts"),
          ["export function boot() {", "  return true;", "}"].join("\n"),
        );

        const threadId = ThreadId.make("thread:reactor");
        const runId = RunId.make("run:1");
        const msg1 = MessageId.make("msg:turn-item");
        const msg2 = MessageId.make("msg:checkpoint");
        const now = DateTime.makeUnsafe("2026-12-12T00:00:00.000Z");

        const checkpointMessage = {
          id: msg2,
          threadId,
          runId,
          nodeId: null,
          role: "assistant",
          text: "Checkpoint ref: [boot](src/app.ts:1-3).",
          attachments: [],
          streaming: false,
          createdBy: "agent",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
        } as unknown as OrchestrationV2ConversationMessage;

        const messagesByRun = new Map<RunId, ReadonlyArray<OrchestrationV2ConversationMessage>>([
          [runId, [checkpointMessage]],
        ]);

        yield* Effect.gen(function* () {
          yield* initGitRepo(repoDir);
          const headSha = yield* commitAll(repoDir, "init");
          const checkpointRef = CheckpointRef.make(
            "refs/t3/orchestration-v2/checkpoints/test/ordinal/1",
          );
          yield* runGit(repoDir, ["update-ref", checkpointRef, headSha]);

          const reactor = yield* RefResolverReactor.RefResolverReactor;
          const service = yield* ReaderService.ReaderService;

          // Fallback trigger: completed assistant_message turn-item
          yield* reactor.handle({
            id: EventId.make("event:1"),
            threadId,
            runId,
            occurredAt: now,
            type: "turn-item.updated",
            payload: {
              id: TurnItemId.make("item:1"),
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 0,
              status: "completed",
              title: null,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "assistant_message",
              messageId: msg1,
              text: "Fallback ref: `src/app.ts:1-2`.",
              streaming: false,
            },
          } as unknown as OrchestrationV2DomainEvent);

          // Primary trigger: checkpoint.captured
          yield* reactor.handle({
            id: EventId.make("event:2"),
            threadId,
            runId,
            occurredAt: now,
            type: "checkpoint.captured",
            payload: {
              id: CheckpointId.make("cp:1"),
              threadId,
              scopeId: CheckpointScopeId.make("scope:1"),
              runId,
              nodeId: NodeId.make("node:1"),
              parentCheckpointId: null,
              ordinalWithinScope: 1,
              appRunOrdinal: 1,
              ref: checkpointRef,
              status: "ready",
              files: [],
              capturedAt: now,
            },
          } as unknown as OrchestrationV2DomainEvent);

          const afterCapture = yield* service.getCodeRefs({ threadId });
          assert.strictEqual(afterCapture.codeRefs.length, 2);
          assert.strictEqual(yield* fs.exists(readerDbPath), true);

          // Cleanup trigger: thread.deleted
          yield* reactor.handle({
            id: EventId.make("event:3"),
            threadId,
            occurredAt: now,
            type: "thread.deleted",
            payload: { id: threadId } as unknown as OrchestrationV2AppThread,
          } as unknown as OrchestrationV2DomainEvent);

          const afterDelete = yield* service.getCodeRefs({ threadId });
          assert.deepStrictEqual(afterDelete.codeRefs, []);
        }).pipe(
          Effect.provide(
            makeTestLayer({
              workspaceRoot: repoDir,
              threadId,
              dbPath: readerDbPath,
              messagesByRun,
            }),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "reads only indexed HEAD files and publishes only explicit, immutable memory revisions",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "reader-atlas-" }),
        );
        const input = {
          workspaceRoot: root,
          projectId: ProjectId.make("atlas-project"),
          threadId: ThreadId.make("atlas-thread"),
        };
        yield* Effect.gen(function* () {
          const service = yield* ReaderService.ReaderService;
          yield* initGitRepo(root);
          const source = path.join(root, "run.ts");
          yield* fs.writeFileString(source, "export const revision = 1;");
          const head = yield* commitAll(root, "initial");
          yield* fs.writeFileString(source, "export const revision = 2;");
          const folder = path.join(root, ".taskforge-reader");
          const snapshot = yield* service.getAtlas(input);
          assert.strictEqual(snapshot.atlas.head, head);
          assert.strictEqual(yield* fs.exists(folder), false);
          assert.strictEqual(
            yield* service.getAtlasSource({ ...input, head, path: "run.ts" }),
            "export const revision = 1;",
          );
          yield* service.getAtlasSource({ ...input, head, path: "../run.ts" }).pipe(Effect.flip);
          yield* service
            .getAtlas({ ...input, projectId: ProjectId.make("another") })
            .pipe(Effect.flip);
          const item = {
            id: "review",
            head,
            title: "Read path",
            body: "A question",
            kind: "question",
            createdAt: 1,
          } as const;
          yield* service
            .publishMemory({ ...input, item: { ...item, head: "0".repeat(40) } })
            .pipe(Effect.flip);
          const other = path.join(root, "draft");
          yield* fs.makeDirectory(other);
          const draft = { projectId: input.projectId, workspaceRoot: other };
          yield* service.getAtlas(draft).pipe(Effect.flip);
          yield* service.publishMemory({ ...draft, item }).pipe(Effect.flip);
          yield* runGit(root, ["worktree", "add", "--detach", other, head]);
          yield* service.getAtlas({ ...input, workspaceRoot: other }).pipe(Effect.flip);
          assert.strictEqual((yield* service.getAtlas(draft)).atlas.head, head);
          yield* service.publishMemory({ ...draft, item });
          assert.strictEqual(yield* fs.exists(folder), false);
          assert.deepEqual((yield* service.getAtlas(draft)).shared, [item]);
          yield* service.publishMemory({ ...input, item });
          yield* service
            .publishMemory({ ...input, item: { ...item, body: "overwrite" } })
            .pipe(Effect.flip);
          assert.deepEqual((yield* service.getAtlas(input)).shared, [item]);
          for (let i = 0; i < 4; i++)
            yield* fs.writeFileString(path.join(folder, "memory", i + ".json"), " ".repeat(500000));
          yield* service
            .publishMemory({ ...input, item: { ...item, id: "over-capacity" } })
            .pipe(Effect.flip);
          assert.strictEqual(
            yield* fs.exists(path.join(folder, "memory", "over-capacity.json")),
            false,
          );
          yield* fs.remove(folder, { recursive: true });
          yield* fs.symlink(root, folder);
          yield* service.publishMemory({ ...input, item }).pipe(Effect.flip);
          assert.strictEqual(yield* fs.exists(path.join(root, "memory")), false);
        }).pipe(Effect.provide(makeTestLayer(input)));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refreshes only reviewed M1 evidence and refuses stale edits or another project", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "reader-model-" }),
      );
      const input = {
        projectId: ProjectId.make("model-project"),
        threadId: ThreadId.make("model-thread"),
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        yield* initGitRepo(root);
        const snippet = "export function run() { return 1; }";
        const source = path.join(root, "run.ts");
        yield* fs.writeFileString(source, snippet);
        const rev = { commit: yield* commitAll(root, "initial"), dirtyHash: null };
        const anchor = {
          type: "code",
          path: "run.ts",
          sym: "run",
          range: [1, 1],
          snippet,
          rev,
          snippetHash: hashNormalizedSnippet(snippet, "ts"),
        };
        const node = {
          id: "flow.run",
          kind: "flow",
          layer: "L3",
          schemaVersion: 1,
          title: "Run",
          summary: "Runs",
          body: {
            steps: [{ from: "ui", to: "app", action: "Run", anchors: [structuredClone(anchor)] }],
          },
          aliases: [],
          refs: {},
          provenance: { author: "ai", atRevision: { ...rev } },
          status: "confirmed",
          anchors: [anchor],
        };
        const dir = path.join(root, ".reader");
        const flow = path.join(dir, "behavior/flows/run.yaml");
        yield* fs.makeDirectory(path.dirname(flow), { recursive: true });
        yield* fs.writeFileString(flow, stringifyReaderYaml(node));
        const current = snippet.replace("1", "2");
        yield* fs.writeFileString(source, current);
        const denied = yield* service
          .getModel({ ...input, projectId: ProjectId.make("other") })
          .pipe(Effect.flip);
        assert.strictEqual(denied.code, "workspace_not_found");
        const model = yield* service.getModel(input);
        assert.strictEqual(model.nodes[0]?.status, "needs-review");
        const detail = yield* service.getModelNode({
          ...input,
          snapshot: model.snapshot,
          nodeId: node.id,
        });
        assert.strictEqual(detail.evidence[0]?.current, current);
        assert.strictEqual(detail.evidence[1]?.step, 0);
        const review = {
          ...input,
          nodeId: node.id,
          version: detail.version,
          action: "refresh" as const,
        };
        yield* fs.writeFileString(source, snippet.replace("1", "3"));
        yield* service.reviewModelNode(review).pipe(Effect.flip);
        assert.strictEqual(yield* fs.exists(path.join(dir, "corrections.jsonl")), false);
        yield* fs.writeFileString(source, current);
        yield* service.reviewModelNode(review);
        assert.isTrue(yield* fs.exists(path.join(dir, ".cache", "MAP.md")));
        assert.strictEqual(
          yield* runGit(root, ["status", "--porcelain", "--", ".reader/.cache"]),
          "",
        );
        const updated = parseReaderYaml(yield* fs.readFileString(flow)) as typeof node;
        assert.strictEqual(updated.anchors[0]?.snippetHash, hashNormalizedSnippet(current, "ts"));
        assert.ok(updated.anchors[0]?.rev.dirtyHash);
        assert.strictEqual(updated.body.steps[0]?.anchors[0]?.snippet, current);
        const log = parseCorrectionsJsonl(
          yield* fs.readFileString(path.join(dir, "corrections.jsonl")),
        );
        assert.strictEqual(log.length, 1);
        assert.strictEqual(log[0]?.nodeId, node.id);
        const refreshed = yield* service.getModel(input);
        assert.strictEqual(refreshed.nodes[0]?.status, "confirmed");
        yield* service.reviewModelNode(review).pipe(Effect.flip);
        const fresh = yield* service.getModelNode({
          ...input,
          snapshot: refreshed.snapshot,
          nodeId: node.id,
        });
        const amend = { ...review, version: fresh.version, action: "amend" as const };
        const evidence = {
          kind: "code",
          path: "check.ts",
          range: [1, 1],
          snippet: "check();",
        } as const;
        yield* service.reviewModelNode({ ...amend, evidence }).pipe(Effect.flip);
        yield* fs.writeFileString(path.join(root, "check.ts"), evidence.snippet);
        yield* service.reviewModelNode({ ...amend, evidence });
        const readNode = Effect.gen(function* () {
          const index = yield* service.getModel(input);
          return yield* service.getModelNode({
            ...input,
            snapshot: index.snapshot,
            nodeId: node.id,
          });
        });
        const withEvidence = yield* readNode;
        assert.strictEqual(withEvidence.evidence[1]?.current, evidence.snippet);
        yield* service.reviewModelNode({ ...amend, summary: "New description" }).pipe(Effect.flip);
        yield* service.reviewModelNode({
          ...amend,
          version: withEvidence.version,
          summary: "New description",
        });
        const amended = yield* readNode;
        assert.strictEqual(amended.summary, "New description");
        assert.strictEqual(amended.status, "confirmed");
        yield* service.reviewModelNode({ ...review, version: amended.version, action: "dispute" });
        assert.strictEqual((yield* service.getModel(input)).nodes[0]?.status, "disputed");
      }).pipe(Effect.provide(makeTestLayer({ workspaceRoot: root, ...input })));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps imported drafts private to their repository and requires individual decisions",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "reader-import-" }),
        );
        const input = {
          projectId: ProjectId.make("draft-project"),
          threadId: ThreadId.make("draft-thread"),
        };
        yield* Effect.gen(function* () {
          const service = yield* ReaderService.ReaderService;
          yield* initGitRepo(root);
          yield* fs.writeFileString(path.join(root, "rules.md"), "# Rules\n- Rule");
          const rev = { commit: yield* commitAll(root, "initial"), dirtyHash: null };
          const dir = path.join(root, ".reader");
          yield* fs.makeDirectory(path.join(dir, ".cache"), { recursive: true });
          const drafts = ["one", "two", "three"].map((id) => ({
            id,
            kind: "invariant",
            layer: "L1",
            schemaVersion: 1,
            title: id,
            summary: id,
            body: "description",
            aliases: [],
            refs: {},
            provenance: { author: "human", atRevision: rev },
            status: "draft",
            anchors: [{ type: "doc", path: "rules.md", section: "Rules" }],
          }));
          yield* fs.writeFileString(
            path.join(dir, ".cache/facts.json"),
            JSON.stringify({ drafts }),
          );
          const decide = Effect.fnUntraced(function* (
            nodeId: string,
            action: "edit" | "reject" | "confirm",
          ) {
            const model = yield* service.getModel(input);
            const detail = yield* service.getModelNode({
              ...input,
              nodeId,
              snapshot: model.snapshot,
            });
            yield* service.reviewModelNode({
              ...input,
              nodeId,
              action,
              version: detail.version,
              ...(action === "edit" ? { summary: "edited" } : {}),
            });
          });
          yield* decide("one", "edit");
          assert.strictEqual(
            (yield* service.getModel(input)).nodes.find((n) => n.id === "one")?.status,
            "draft",
          );
          yield* decide("two", "reject");
          yield* decide("one", "confirm");
          const model = yield* service.getModel(input);
          assert.deepStrictEqual(
            model.nodes.map((n) => [n.id, n.summary, n.status]),
            [
              ["one", "edited", "confirmed"],
              ["three", "three", "draft"],
            ],
          );
          const outside = path.join(root, "outside");
          yield* fs.makeDirectory(outside);
          yield* fs.symlink(outside, path.join(dir, "pages"));
          assert.strictEqual(
            (yield* service.getModel(input).pipe(Effect.flip)).code,
            "invalid_path",
          );
        }).pipe(Effect.provide(makeTestLayer({ workspaceRoot: root, ...input })));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "retains cards on reconnect but never replays a code reveal or delivers it across threads",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "reader-events-" }),
        );
        yield* fs.writeFileString(path.join(root, "index.ts"), "export const id = 42;\n");
        const threadId = ThreadId.make("reader:active");
        const other = ThreadId.make("reader:other");
        const location = { path: "index.ts", startLine: 1 };
        yield* Effect.gen(function* () {
          const events = yield* ReaderService.ReaderService;
          const unseen = yield* events.openLocation(threadId, location);
          assert.isFalse(unseen.delivered);
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* Effect.asVoid(events.subscribeUiCommands(other));
              assert.isFalse((yield* events.openLocation(threadId, location)).delivered);
              const live = yield* events.subscribeUiCommands(threadId);
              const visible = yield* events.openLocation(threadId, location);
              assert.isTrue(visible.delivered);
              assert.deepStrictEqual(
                yield* Stream.runHead(live),
                Option.some({ ...location, endLine: 1, requestId: visible.requestId }),
              );
            }),
          );
          assert.isFalse((yield* events.openLocation(threadId, location)).delivered);
          const initial = yield* events.subscribeCards(threadId);
          const content = { kind: "wiki-page", nodeId: "flow.checkout" } as const;
          const { cardId } = yield* events.showCard(threadId, content, true);
          const snapshots = yield* initial.pipe(Stream.take(2), Stream.runCollect);
          assert.isTrue(snapshots[1]!.expand);
          const saved = snapshots[1]!.cards[0]!;
          assert.strictEqual(saved.cardId, cardId);
          yield* events.saveCard(threadId, saved);
          const reconnect = yield* events.subscribeCards(threadId);
          assert.deepStrictEqual(
            yield* Stream.runHead(reconnect),
            Option.some({ cards: [saved], expand: false }),
          );
          assert.deepStrictEqual(yield* events.listCards(other), []);
          assert.strictEqual(
            (yield* Effect.flip(events.saveCard(other, saved))).code,
            "workspace_not_found",
          );
          const db = yield* ReaderDatabase.ReaderDatabase;
          const layout = {
            reading: { cardId, stack: [content], index: 0 },
            tabs: [
              { id: "reader:page:flow", kind: "reader", subkind: "page", tabMode: "kept", content },
            ],
            active: "reader:page:flow",
            open: true,
            maximized: false,
          } as const;
          yield* events.saveLayout(threadId, "client", layout);
          assert.isNull(yield* events.getLayout(other, "client"));
          assert.isNull(yield* events.getLayout(threadId, "other"));
          yield* db.deleteThreadData(threadId, "thread.archived");
          assert.deepStrictEqual(yield* events.listCards(threadId), [saved]);
          assert.deepStrictEqual(yield* events.getLayout(threadId, "client"), layout);
          yield* db.deleteThreadData(threadId, "thread.deleted");
          assert.isNull(yield* events.getLayout(threadId, "client"));
          assert.deepStrictEqual(yield* events.listCards(threadId), []);
        }).pipe(Effect.provide(makeTestLayer({ workspaceRoot: root, threadId })));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps personal notes outside Git and revalidates their original code across edits and branch changes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const workspaceRoot = root + "/repo";
        yield* fs.makeDirectory(workspaceRoot);
        yield* initGitRepo(workspaceRoot);
        const file = workspaceRoot + "/sum.ts";
        const snippet = "function sum() {\n  return 1;\n}";
        yield* fs.writeFileString(file, snippet + "\n// outside selection");
        yield* commitAll(workspaceRoot, "base");
        const threadId = ThreadId.make("note-test");
        const projectId = ProjectId.make("note-project");
        const scope = { threadId, projectId, workspaceRoot };
        const dbPath = root + "/reader.sqlite";
        const id = yield* Effect.gen(function* () {
          const notes = yield* ReaderService.ReaderService;
          const selection = { kind: "code", path: "sum.ts", range: [1, 3], snippet } as const;
          const input = { ...scope, body: "private text", selection };
          yield* notes.saveNote({ ...input, projectId: ProjectId.make("other") }).pipe(Effect.flip);
          yield* notes.saveNote({ ...input, workspaceRoot: root }).pipe(Effect.flip);
          yield* notes
            .saveNote({ ...input, selection: { ...selection, path: "../outside.ts" } })
            .pipe(Effect.flip);
          const id = yield* notes.saveNote(input);
          assert.strictEqual((yield* notes.listNotes(scope))[0]?.status, "exact");
          assert.strictEqual(yield* runGit(workspaceRoot, ["status", "--porcelain"]), "");
          yield* notes.shareNote({ ...scope, id, action: "allowAI" }).pipe(Effect.flip);
          yield* fs.symlink(root, workspaceRoot + "/.reader");
          yield* notes.shareNote({ ...scope, id, action: "share" }).pipe(Effect.flip);
          assert.isFalse(yield* fs.exists(root + "/notes"));
          yield* fs.remove(workspaceRoot + "/.reader");
          yield* notes.shareNote({ ...scope, id, action: "share" });
          const yaml = yield* fs.readFileString(workspaceRoot + "/.reader/notes/" + id + ".yaml");
          assert.notInclude(yaml, "outside selection");
          yield* notes.shareNote({ ...scope, id, action: "withdraw" });
          return id;
        }).pipe(Effect.provide(makeTestLayer({ ...scope, dbPath })));
        yield* runGit(workspaceRoot, ["checkout", "-b", "move"]);
        yield* Effect.gen(function* () {
          const notes = yield* ReaderService.ReaderService;
          const read = () => notes.listNotes(scope).pipe(Effect.map((entries) => entries[0]!));
          yield* fs.writeFileString(file, "const before = 0;\n" + snippet);
          const moved = yield* read();
          assert.strictEqual(moved.status, "moved");
          assert.deepStrictEqual(moved.resolvedRange, [2, 4]);
          yield* fs.writeFileString(file, snippet.replace("1", "2"));
          assert.strictEqual((yield* read()).status, "changed");
          yield* fs.writeFileString(file, snippet + "\n" + snippet);
          const ambiguous = yield* read();
          assert.strictEqual(ambiguous.status, "lost");
          assert.strictEqual(ambiguous.resolvedRange, undefined);
          assert.strictEqual(ambiguous.anchor.kind === "code" && ambiguous.anchor.snippet, snippet);
          yield* notes.saveNote({
            ...scope,
            id,
            body: "edited",
            selection: {
              kind: "page",
              nodeId: "sum",
              quote: "original",
              blockHint: 0,
              prefix: "",
              suffix: "",
            },
          });
          yield* notes.shareNote({ ...scope, id, action: "share" });
          assert.include(
            yield* runGit(workspaceRoot, ["status", "--porcelain", "-uall"]),
            ".reader/notes/" + id + ".yaml",
          );
          yield* notes.shareNote({ ...scope, id, action: "withdraw" });
          assert.isFalse(yield* fs.exists(workspaceRoot + "/.reader/notes/" + id + ".yaml"));
          assert.strictEqual((yield* read()).body, "edited");
          yield* notes.deleteNote({ ...scope, id });
          assert.deepStrictEqual(yield* notes.listNotes(scope), []);
        }).pipe(Effect.provide(makeTestLayer({ ...scope, dbPath })));
      }).pipe(
        Effect.scoped,
        Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      ),
  );

  it.effect(
    "stores only explicit actions, links questions once, and detaches archived threads without losing the path",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const threadId = ThreadId.make("reading");
        const nodeId = "flow.route";
        const dbPath = path.join(root, "reader.sqlite");
        const layer = () => makeTestLayer({ workspaceRoot: root, threadId, dbPath });
        yield* Effect.gen(function* () {
          const paths = yield* ReaderService.ReaderService;
          yield* paths.editPath({ threadId, action: { kind: "link", nodeId } });
          assert.deepStrictEqual(yield* paths.getPath(threadId), []);
          yield* paths.editPath({ threadId, action: { kind: "unlink", nodeId } });
          assert.deepStrictEqual(yield* paths.nodeThreads(threadId, nodeId), []);
          for (const kind of ["add", "ask", "ask", "note"] as const)
            yield* paths.editPath({ threadId, action: { kind, nodeId } });
        }).pipe(Effect.provide(layer()));
        yield* Effect.gen(function* () {
          const paths = yield* ReaderService.ReaderService;
          assert.deepStrictEqual(yield* paths.nodeThreads(threadId, nodeId), [threadId]);
          const entries = yield* paths.getPath(threadId);
          assert.deepStrictEqual(
            entries.map((item) => item.kind),
            ["add", "ask", "ask", "note"],
          );
          yield* paths.editPath({ threadId, action: { kind: "remove", id: entries[1]!.id } });
          const reactor = yield* RefResolverReactor.RefResolverReactor;
          yield* reactor.handle({
            type: "thread.archived",
            threadId,
          } as OrchestrationV2DomainEvent);
          assert.deepStrictEqual(yield* paths.nodeThreads(threadId, nodeId), []);
          assert.deepStrictEqual(
            (yield* paths.getPath(threadId)).map((item) => item.threadId),
            [null, null, null],
          );
          const outside = yield* fs.makeTempDirectoryScoped();
          yield* fs.symlink(outside, path.join(root, ".reader"));
          yield* paths
            .saveTour(
              threadId,
              {
                title: "Start",
                goal: "Trace",
                steps: [{ title: "Entry", summary: "", anchors: [] }],
              },
              "human",
            )
            .pipe(Effect.flip);
          assert.deepStrictEqual(yield* fs.readDirectory(outside), []);
        }).pipe(Effect.provide(layer()));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("enforces AuthOrchestrationReadScope across ReaderServerRpcGroup handlers", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoDir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-rpc-" }),
      );
      yield* fs.writeFileString(path.join(repoDir, "hello.ts"), "export const x = 1;\n");

      const threadId = ThreadId.make("thread:rpc-auth");
      const baseLayer = makeTestLayer({ workspaceRoot: repoDir, threadId });
      const handlerLayer = ReaderRpc.layerReaderRpcHandlers.pipe(
        Layer.provide(Layer.effect(ProjectionService.ProjectionService, projectionFor(repoDir))),
        Layer.provide(baseLayer),
      );

      const unauthorizedLayer = Layer.mergeAll(
        handlerLayer,
        RpcAuthorization.layer([AuthAccessReadScope]),
        rpcInstrumentationLayer,
      );
      yield* Effect.gen(function* () {
        const unauthorizedClient = yield* RpcTest.makeClient(ReaderRpc.ReaderServerRpcGroup);
        const projectId = ProjectId.make("project:rpc-auth");
        const pinned = { projectId, base: "a".repeat(40), head: "b".repeat(40) };
        const projection = yield* unauthorizedClient[READER_WS_METHODS.getProjection](pinned).pipe(
          Effect.flip,
        );
        assert.strictEqual(projection._tag, "EnvironmentAuthorizationError");
        if (projection._tag === "EnvironmentAuthorizationError")
          assert.strictEqual(projection.requiredPermission, AuthFilesystemReadScope);
        const narration = yield* unauthorizedClient[READER_WS_METHODS.narrateProjection]({
          ...pinned,
          description: "",
        }).pipe(Effect.flip);
        assert.strictEqual(narration._tag, "EnvironmentAuthorizationError");
        if (narration._tag === "EnvironmentAuthorizationError")
          assert.strictEqual(narration.requiredPermission, AuthOrchestrationOperateScope);
        const deniedWrite = yield* unauthorizedClient[READER_WS_METHODS.reviewModelNode]({
          threadId,
          projectId: ProjectId.make("project:reader-test"),
          nodeId: "draft",
          version: "v1",
          action: "confirm",
        }).pipe(Effect.flip);
        assert.strictEqual(deniedWrite._tag, "EnvironmentAuthorizationError");
        if (deniedWrite._tag === "EnvironmentAuthorizationError")
          assert.strictEqual(deniedWrite.requiredPermission, AuthFilesystemWriteScope);
        const denied = yield* unauthorizedClient[READER_WS_METHODS.getCodeRefs]({ threadId }).pipe(
          Effect.flip,
        );
        assert.strictEqual(denied._tag, "EnvironmentAuthorizationError");
        if (denied._tag === "EnvironmentAuthorizationError") {
          assert.strictEqual(denied.requiredPermission, AuthOrchestrationReadScope);
        }
      }).pipe(Effect.scoped, Effect.provide(unauthorizedLayer));

      const authorizedLayer = Layer.mergeAll(
        handlerLayer,
        RpcAuthorization.layer([AuthOrchestrationReadScope]),
        rpcInstrumentationLayer,
      );
      yield* Effect.gen(function* () {
        const authorizedClient = yield* RpcTest.makeClient(ReaderRpc.ReaderServerRpcGroup);
        const denied = yield* authorizedClient[READER_WS_METHODS.saveCard]({
          threadId,
          card: {
            cardId: "blocked",
            createdAt: "2026-12-12T00:00:00Z",
            content: { kind: "review" },
          },
        }).pipe(Effect.flip);
        assert.strictEqual(denied._tag, "EnvironmentAuthorizationError");
        const jobDenied = yield* authorizedClient[READER_WS_METHODS.startJob]({
          projectId: ProjectId.make("project:reader-test"),
          workspaceRoot: repoDir,
          kind: "wiki-full",
        }).pipe(Effect.flip);
        assert.strictEqual(jobDenied._tag, "EnvironmentAuthorizationError");
        if (jobDenied._tag === "EnvironmentAuthorizationError")
          assert.strictEqual(jobDenied.requiredPermission, AuthOrchestrationOperateScope);
        const scope = {
          projectId: ProjectId.make("project:reader-test"),
          threadId,
          workspaceRoot: repoDir,
        };
        const noteDenied = yield* authorizedClient[READER_WS_METHODS.saveNote]({
          ...scope,
          body: "hidden",
        }).pipe(Effect.flip);
        assert.strictEqual(noteDenied._tag, "EnvironmentAuthorizationError");
        const readDenied = yield* authorizedClient[READER_WS_METHODS.listNotes](scope).pipe(
          Effect.flip,
        );
        assert.strictEqual(readDenied._tag, "EnvironmentAuthorizationError");
        const resolved = yield* authorizedClient[READER_WS_METHODS.resolveCodeRef]({
          cwd: repoDir,
          path: "hello.ts",
          startLine: 1,
        });
        assert.strictEqual(resolved.codeRef.status, "exact");
        assert.strictEqual(resolved.language, "typescript");

        const snapshots = yield* authorizedClient[READER_WS_METHODS.subscribeCodeRefs]({
          threadId,
        }).pipe(Stream.take(1), Stream.runCollect);
        assert.strictEqual(snapshots.length, 1);
        assert.strictEqual(snapshots[0]!.threadId, threadId);
        assert.strictEqual(snapshots[0]!.sequence, 0);
      }).pipe(Effect.scoped, Effect.provide(authorizedLayer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "hashes full untruncated range for spans longer than the 4000-char display snippet",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-long-" }),
        );
        const longLines = Array.from(
          { length: 140 },
          (_, i) => `export const lineValue${i + 1} = "payload_${String(i + 1).padStart(4, "0")}";`,
        );
        yield* fs.writeFileString(path.join(repoDir, "long.ts"), `${longLines.join("\n")}\n`);

        const threadId = ThreadId.make("thread:long-span");
        const messageId = MessageId.make("msg:long-span");
        const layer = makeTestLayer({ workspaceRoot: repoDir, threadId });

        yield* Effect.gen(function* () {
          const stored = yield* resolveMessageCodeRefs({
            threadId,
            messageId,
            markdown: "See [long span](long.ts:1-140).",
            cwd: repoDir,
          });
          assert.strictEqual(stored.length, 1);
          assert.strictEqual(stored[0]!.snippet.length, 4000);

          const service = yield* ReaderService.ReaderService;
          const listed = yield* service.getCodeRefs({ threadId });
          assert.strictEqual(listed.codeRefs.length, 1);
          assert.strictEqual(listed.codeRefs[0]!.status, "exact");
          assert.deepStrictEqual(listed.codeRefs[0]!.resolvedRange, [1, 140]);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("Reader Wiki jobs", () => {
  const projectId = ProjectId.make("reader:test");
  function fixture() {
    const calls: string[] = [];
    const defaultModel = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "codex-test",
      options: [{ id: "reasoningEffort", value: "medium" }],
    };
    const wiki: ReaderWikiModel["Service"] = {
      select: (_, saved) =>
        Effect.succeed(
          saved ?? { simple: defaultModel, standard: defaultModel, complex: defaultModel },
        ),
      write: async (_, request) => {
        const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
        calls.push(data.current?.key ?? request.task);
        if (request.task === "plan")
          return {
            system: "权限校验",
            glossary: [],
            pages: [
              ["overview", "overview", "api/index.ts", ""],
              ["architecture", "architecture", "api/index.ts", ""],
              ["api", "module", "api/index.ts", "architecture"],
              ["lib", "module", "lib/index.ts", "architecture"],
              ["permissions", "intent", "invariants.md", "overview"],
              ["start", "tour", "api/index.ts", "overview"],
            ].map(([key, kind, file, parent]) => ({
              key,
              kind,
              title: key,
              goal: "理解调用边界",
              parent,
              files: [file],
              keywords: [],
            })),
          };
        if (request.task === "audit") {
          for (const page of data.group ?? []) {
            const row = page.checks.find(
              (c: { text: string }) => c.text === "身份 所有者，操作 批准",
            );
            assert.isNotEmpty(row?.evidence[0].excerpt);
          }
          return { issues: [] };
        }
        return {
          summary: "服务端会检查调用者身份。",
          sections: [
            {
              heading: "审批条件",
              paragraphs: [[{ text: "只有所有者可以批准请求。", sources: [1] }]],
              steps: [],
              table: {
                headers: ["身份", "操作"],
                rows: [{ cells: ["所有者", "批准"], sources: [1] }],
              },
              code: null,
              diagram: {
                type: "flowchart",
                title: "批准路径",
                legend: "箭头表示提交",
                caption: "服务端检查身份后执行审批。",
                nodes: ["所有者", "请求"],
                groups: [],
                edges: [{ from: 1, to: 2, label: "批准", style: "solid", sources: [1] }],
              },
            },
          ],
          related: [],
        };
      },
    };
    const dir = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "wiki-jobs-")),
    );
    const root = NodePath.join(dir, "repo");
    const home = NodePath.join(dir, "state");
    NodeFS.mkdirSync(root);
    const git = (...args: string[]) => readerGit(root, args).trim();
    const write = (path: string, text: string) => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, path), text);
    };
    const commit = () => {
      git("add", "-A");
      git(
        "-c",
        "user.name=Reader",
        "-c",
        "user.email=test@example.test",
        "commit",
        "-qm",
        "fixture",
      );
      return git("rev-parse", "HEAD");
    };
    git("init", "-q");
    write("invariants.md", "# Constraints\n- Only the owner can approve.\n");
    write(
      ".vercel/output/functions/__server.func/_chunks/vendor.mjs",
      "export function lazyService() {}",
    );
    write("api/index.ts", "export function run() { return 1; }\n");
    write("lib/index.ts", "export function unchanged() { return 2; }\n");
    const head = commit();
    const deps = makeTestLayer({
      projectId,
      workspaceRoot: root,
      dbPath: NodePath.join(home, "reader.sqlite"),
      wiki,
    });
    const db = new ReaderSqliteStore({ homeDir: home });
    return {
      db,
      calls,
      wiki,
      deps,
      root,
      home,
      write,
      commit,
      head,
      input: { projectId, workspaceRoot: root, ai: true },
      [Symbol.dispose]() {
        db.close();
        NodeFS.rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  const waitFor = (
    stream: Stream.Stream<ReaderJobSnapshot | null, Error>,
    phase: ReaderJobSnapshot["phase"],
  ) =>
    stream.pipe(
      Stream.filter((s): s is ReaderJobSnapshot => s?.phase === phase || s?.phase === "failed"),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );

  it.live("混合恢复的传输重试也计费，断点继续不能超过已确认上限", () =>
    Effect.gen(function* () {
      using f = fixture();
      const respond = f.wiki.write;
      const medium = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
        options: [{ id: "reasoningEffort", value: "medium" }],
      };
      f.wiki.select = (_, saved) =>
        Effect.succeed(saved ?? { simple: medium, standard: medium, complex: medium });
      let calls = 0;
      f.wiki.write = async (model, request, signal) => {
        if (model.options?.[0]?.value === "high") {
          calls++;
          throw new TextGenerationError({ operation: "generateWiki", detail: "503" });
        }
        if (request.task === "audit")
          throw new TextGenerationError({ operation: "generateWiki", detail: "quota" });
        return respond(model, request, signal);
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        const start = yield* service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        yield* waitFor(watch, "failed");
        const retry = service[READER_WS_METHODS.retryJob];
        const target = { ...f.input, jobId: start.jobId };
        const result = yield* retry({ ...target, mode: "preflight" });
        const pre = ("preflight" in result ? result.preflight : undefined)!;
        assert.strictEqual(pre.budget, 3);
        const next = yield* retry({
          ...target,
          mode: "hybrid",
          approval: {
            receipt: pre.receipt,
            budget: 3,
            model: { ...medium, options: [{ id: "reasoningEffort", value: "high" }] },
          },
        });
        assert.strictEqual((yield* waitFor(watch, "failed")).currentStep, "transient");
        yield* retry({ ...target, jobId: next.jobId, mode: "from-failed" });
        assert.strictEqual((yield* waitFor(watch, "failed")).currentStep, "review-budget");
        assert.strictEqual(calls, 3);
        assert.isEmpty(f.db.listDrafts(f.root));
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live("混合预检不写源任务，确认后只补写缺页和祖先并以 High 全书重审", () =>
    Effect.gen(function* () {
      using f = fixture();
      const respond = f.wiki.write;
      const medium = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
        options: [{ id: "reasoningEffort", value: "medium" }],
      };
      const high = { ...medium, options: [{ id: "reasoningEffort", value: "high" }] };
      f.wiki.select = (_, saved) =>
        Effect.succeed(saved ?? { simple: medium, standard: medium, complex: medium });
      f.wiki.write = async (model, request, signal) => {
        const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
        if (model.options?.[0]?.value === "medium" && data.current?.key === "api")
          throw new TextGenerationError({ operation: "generateWiki", detail: "quota" });
        const result = await respond(model, request, signal);
        if (data.group?.some((p: { key: string }) => p.key === "lib"))
          return { issues: [{ key: "lib", reason: "应补充守卫" }] };
        return result;
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        const start = yield* service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        const source = yield* waitFor(watch, "failed");
        assert.strictEqual(source.currentStep, "quota");
        const calls = f.calls.length;
        const retry = service[READER_WS_METHODS.retryJob];
        const target = { ...f.input, jobId: start.jobId };
        const result = yield* retry({ ...target, mode: "preflight" });
        const pre = ("preflight" in result ? result.preflight : undefined)!;
        assert.isDefined(pre);
        assert.sameMembers([...pre.reusable], ["start", "permissions", "lib"]);
        assert.deepStrictEqual(pre.invalid, ["api"]);
        assert.deepStrictEqual(pre.unknown, ["architecture", "overview"]);
        assert.strictEqual(pre.budget, 6);
        const approval = { receipt: pre.receipt, budget: 6, model: high };
        for (const bad of [
          { ...approval, budget: 7 },
          { ...approval, receipt: "stale" },
          { ...approval, model: medium },
        ])
          yield* retry({ ...target, mode: "hybrid", approval: bad }).pipe(Effect.flip);
        assert.strictEqual(f.calls.length, calls);
        assert.deepStrictEqual(f.db.getJob(start.jobId)?.snapshot, source);
        assert.isEmpty(f.db.listDrafts(f.root));
        const next = yield* retry({ ...target, mode: "hybrid", approval });
        assert.notEqual(next.jobId, start.jobId);
        assert.deepStrictEqual(next.wikiModel, high);
        const partial = yield* waitFor(watch, "partial");
        assert.strictEqual(partial.phase, "partial", JSON.stringify(partial));
        assert.deepStrictEqual(f.calls.slice(calls), [
          "api",
          "architecture",
          "overview",
          "audit",
          "audit",
          "audit",
        ]);
        assert.strictEqual(f.db.getStage(next.jobId, "data:cost")?.result_json, "6");
        assert.deepStrictEqual(f.db.getJob(start.jobId)?.snapshot, source);
        assert.lengthOf(f.db.listDrafts(f.root), 6);
        assert.include(
          f.db.listDrafts(f.root).find((p) => p.id === "lib")?.provenance.model,
          "medium",
        );
        yield* retry({ ...target, mode: "hybrid", approval }).pipe(Effect.flip);
        yield* retry({ ...target, jobId: next.jobId, mode: "recheck" });
        const checked = yield* waitFor(watch, "partial");
        assert.strictEqual(checked.phase, "partial", JSON.stringify(checked));
        assert.deepStrictEqual(f.calls.slice(calls + 6), ["lib", "audit", "audit"]);
        assert.strictEqual(f.db.getStage(next.jobId, "data:recheck-cost")?.result_json, "3");
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live("旧目录 A/B 改成 A/C 后，C 待复核时 B 只保留在历史中", () =>
    Effect.gen(function* () {
      using f = fixture();
      const respond = f.wiki.write;
      let replace = false;
      f.wiki.write = async (model, request, signal) => {
        const result = await respond(model, request, signal);
        if (request.task === "plan") {
          const plan = result as { pages: { key: string }[] };
          return {
            ...plan,
            pages: plan.pages
              .filter((p) => p.key === "overview" || p.key === (replace ? "lib" : "api"))
              .map((p) => ({ ...p, parent: p.key === "overview" ? "" : "overview" })),
          };
        }
        if (
          request.task === "audit" &&
          replace &&
          JSON.parse(request.prompt.split("\n输入材料\n")[1]!).group
        )
          return { issues: [{ key: "lib", reason: "缺少条件" }] };
        return result;
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        const start = () => service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        yield* start();
        assert.strictEqual((yield* waitFor(watch, "done")).phase, "done");
        const model = yield* service.getModel(f.input);
        const old = yield* service.getModelNode({
          ...f.input,
          nodeId: "api",
          snapshot: model.snapshot,
        });
        const original = f.db.listDrafts(f.root).find((p) => p.id === "api")!;
        replace = true;
        yield* start();
        const partial = yield* waitFor(watch, "partial");
        assert.strictEqual(partial.phase, "partial", JSON.stringify(partial));
        assert.sameMembers(
          f.db.listDrafts(f.root).map((p) => p.id),
          ["overview", "lib"],
        );
        assert.isFalse((yield* service.getModel(f.input)).nodes.some((p) => p.id === "api"));
        yield* service
          .reviewModelNode({ ...f.input, nodeId: "api", version: old.version, action: "confirm" })
          .pipe(Effect.flip);
        const history = JSON.parse(
          String(f.db.getStage(partial.jobId, "data:superseded")?.result_json),
        );
        assert.deepStrictEqual(JSON.parse(history[0].page_json), original);
        assert.deepStrictEqual(partial.review?.superseded, ["api"]);
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live("已确认章节以核实过的只读内容参加全书审校，关联冲突阻止整理", () =>
    Effect.gen(function* () {
      using f = fixture();
      const respond = f.wiki.write;
      let mixed = false;
      let seen = false;
      f.wiki.write = async (model, request, signal) => {
        const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
        if (mixed && data.book) {
          const entry = data.book.find((p: { key: string }) => p.key === "api");
          seen = Boolean(
            entry?.body?.includes("只有所有者") && entry.summary && !data.editable.includes("api"),
          );
          return { issues: [{ key: "api", reason: "与新章节矛盾" }] };
        }
        return respond(model, request, signal);
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        const start = () => service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        yield* start();
        assert.strictEqual((yield* waitFor(watch, "done")).phase, "done");
        const model = yield* service.getModel(f.input);
        const page = yield* service.getModelNode({
          ...f.input,
          nodeId: "api",
          snapshot: model.snapshot,
        });
        yield* service.reviewModelNode({
          ...f.input,
          nodeId: "api",
          version: page.version,
          action: "confirm",
        });
        const before = f.db.listDrafts(f.root);
        mixed = true;
        yield* start();
        const failure = yield* waitFor(watch, "done");
        assert.isTrue(seen, JSON.stringify(failure));
        assert.strictEqual(failure.currentStep, "validation:audit");
        assert.deepStrictEqual(f.db.listDrafts(f.root), before);
        f.write("api/index.ts", "export const altered = true;\n");
        seen = false;
        yield* start();
        const stale = yield* waitFor(watch, "done");
        assert.strictEqual(stale.currentStep, "changed");
        assert.isFalse(seen);
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live(
    "首篇等待期间更改下一篇的源码，发送下一次请求前停止，改回后重启也不能沿用旧文件身份",
    () =>
      Effect.gen(function* () {
        using f = fixture();
        const respond = f.wiki.write;
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const prompts: string[] = [];
        f.wiki.write = async (model, request, signal) => {
          prompts.push(request.prompt);
          if (request.task === "plan") {
            f.calls.push("plan");
            // Chain overview -> permissions -> start so only `start` is runnable before `permissions`
            // even under default DAG concurrency, eliminating cross-process race on `invariants.md`.
            return {
              system: "Chain fixture",
              glossary: [],
              pages: [
                {
                  key: "overview",
                  kind: "overview",
                  title: "总览",
                  goal: "系统总览",
                  parent: "",
                  files: ["api/index.ts"],
                  keywords: [],
                },
                {
                  key: "permissions",
                  kind: "intent",
                  title: "权限边界",
                  goal: "权限与不变性约束",
                  parent: "overview",
                  files: ["invariants.md"],
                  keywords: [],
                },
                {
                  key: "start",
                  kind: "tour",
                  title: "快速开始",
                  goal: "入口引导",
                  parent: "permissions",
                  files: ["api/index.ts"],
                  keywords: [],
                },
              ],
            };
          }
          if (request.task === "article" && f.calls.length === 1) {
            entered.resolve();
            await release.promise;
          }
          return respond(model, request, signal);
        };
        const target = yield* Effect.gen(function* () {
          const service = yield* ReaderService.ReaderService;
          const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
          const job = yield* service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
          yield* Effect.raceFirst(
            Effect.promise(() => entered.promise),
            waitFor(watch, "done"),
          );
          f.write("invariants.md", "# NOT_APPROVED_FOR_WIKI\n");
          release.resolve();
          const failed = yield* waitFor(watch, "done");
          assert.deepStrictEqual(f.calls, ["plan", "start"]);
          assert.isFalse(prompts.some((p) => p.includes("NOT_APPROVED_FOR_WIKI")));
          assert.strictEqual(failed.currentStep, "changed");
          assert.strictEqual(f.db.getStage(job.jobId, "data:cost")?.result_json, "2");
          assert.isEmpty(f.db.listDrafts(f.root));
          return { ...f.input, jobId: job.jobId };
        }).pipe(Effect.scoped, Effect.provide(f.deps));
        f.write("replacement.md", "# Constraints\n- Only the owner can approve.\n");
        NodeFS.renameSync(
          NodePath.join(f.root, "replacement.md"),
          NodePath.join(f.root, "invariants.md"),
        );
        yield* Effect.gen(function* () {
          const service = yield* ReaderService.ReaderService;
          yield* service[READER_WS_METHODS.retryJob]({ ...target, mode: "from-failed" });
          const failed = yield* waitFor(service[READER_WS_METHODS.subscribeJobs](f.input), "done");
          assert.strictEqual(failed.currentStep, "changed");
          assert.strictEqual(prompts.length, 2);
          assert.isEmpty(f.db.listDrafts(f.root));
        }).pipe(Effect.scoped, Effect.provide(f.deps));
      }),
  );

  it.live("已获准的脏文件在临时传输错误后被修改，禁止重发和重复扣减", () =>
    Effect.gen(function* () {
      using f = fixture();
      f.write("api/index.ts", "export const approvedDirty = 1;\n");
      const respond = f.wiki.write;
      let attempts = 0;
      f.wiki.write = async (model, request, signal) => {
        if (request.task === "plan") {
          f.calls.push("plan");
          // Single leaf under overview guarantees only `start` (citing dirty `api/index.ts`) runs first.
          return {
            system: "Dirty file fixture",
            glossary: [],
            pages: [
              {
                key: "overview",
                kind: "overview",
                title: "总览",
                goal: "系统总览",
                parent: "",
                files: ["api/index.ts"],
                keywords: [],
              },
              {
                key: "start",
                kind: "tour",
                title: "快速开始",
                goal: "入口引导",
                parent: "overview",
                files: ["api/index.ts"],
                keywords: [],
              },
            ],
          };
        }
        if (request.task === "article") {
          attempts++;
          assert.include(request.prompt, "approvedDirty");
          f.write("api/index.ts", "export const replaced = 2;\n");
          throw new TextGenerationError({ operation: "generateWiki", detail: "503" });
        }
        return respond(model, request, signal);
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const job = yield* service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        const failed = yield* waitFor(service[READER_WS_METHODS.subscribeJobs](f.input), "done");
        assert.strictEqual(attempts, 1);
        assert.strictEqual(failed.currentStep, "changed");
        assert.strictEqual(f.db.getStage(job.jobId, "data:cost")?.result_json, "2");
        assert.isEmpty(f.db.listDrafts(f.root));
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live("混合补写过程中新增忽略规则，后续祖先、全书及分组请求全部停止", () =>
    Effect.gen(function* () {
      using f = fixture();
      const respond = f.wiki.write;
      const medium = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
        options: [{ id: "reasoningEffort", value: "medium" }],
      };
      f.wiki.select = (_, saved) =>
        Effect.succeed(saved ?? { simple: medium, standard: medium, complex: medium });
      let highCalls = 0;
      f.wiki.write = async (model, request, signal) => {
        const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
        if (model.options?.[0]?.value === "high") {
          highCalls++;
          f.write(".reader/reader.yaml", "ignore: [lib/index.ts]\n");
        } else if (data.current?.key === "api") {
          throw new TextGenerationError({ operation: "generateWiki", detail: "quota" });
        }
        return respond(model, request, signal);
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        const source = yield* service[READER_WS_METHODS.startJob]({
          ...f.input,
          kind: "wiki-full",
        });
        const original = yield* waitFor(watch, "failed");
        const target = { ...f.input, jobId: source.jobId };
        const retry = service[READER_WS_METHODS.retryJob];
        const result = yield* retry({ ...target, mode: "preflight" });
        const pre = ("preflight" in result ? result.preflight : undefined)!;
        const next = yield* retry({
          ...target,
          mode: "hybrid",
          approval: {
            receipt: pre.receipt,
            budget: pre.budget,
            model: { ...medium, options: [{ id: "reasoningEffort", value: "high" }] },
          },
        });
        const failure = yield* waitFor(watch, "done");
        assert.strictEqual(failure.currentStep, "changed");
        assert.strictEqual(highCalls, 1);
        assert.strictEqual(f.db.getStage(next.jobId, "data:cost")?.result_json, "1");
        assert.deepStrictEqual(f.db.getJob(source.jobId)?.snapshot, original);
        assert.isEmpty(f.db.listDrafts(f.root));
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live.each([
    { cacheOnly: true, title: "纯缓存恢复拒绝已被链接替换的来源且零新增调用" },
    { cacheOnly: false, title: "定向修订开始后替换来源，禁止发送缓存的全书和分组材料" },
  ])("$title", ({ cacheOnly }) =>
    Effect.gen(function* () {
      using f = fixture();
      const respond = f.wiki.write;
      let books = 0;
      let rechecking = false;
      const replace = () => {
        const path = NodePath.join(f.root, "lib/index.ts");
        NodeFS.unlinkSync(path);
        NodeFS.linkSync(NodePath.join(f.root, "api/index.ts"), path);
      };
      f.wiki.write = async (model, request, signal) => {
        const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
        if (data.book) books++;
        if (cacheOnly && books === 3 && data.group)
          throw new TextGenerationError({ operation: "generateWiki", detail: "quota" });
        const value = await respond(model, request, signal);
        if (rechecking && request.task === "article") replace();
        if (data.group?.some((p: { key: string }) => p.key === "api"))
          return { issues: [{ key: "api", reason: "请补充边界" }] };
        return value;
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        const source = yield* service[READER_WS_METHODS.startJob]({
          ...f.input,
          kind: "wiki-full",
        });
        const first = yield* waitFor(watch, "partial");
        assert.strictEqual(first.phase, cacheOnly ? "failed" : "partial");
        const drafts = f.db.listDrafts(f.root);
        const calls = f.calls.length;
        const cost = f.db.getStage(source.jobId, "data:cost")?.result_json;
        if (cacheOnly) replace();
        else rechecking = true;
        yield* service[READER_WS_METHODS.retryJob]({
          ...f.input,
          jobId: source.jobId,
          mode: cacheOnly ? "recover" : "recheck",
        });
        const failure = yield* waitFor(watch, "partial");
        assert.strictEqual(failure.currentStep, "changed");
        assert.deepStrictEqual(f.calls.slice(calls), cacheOnly ? [] : ["api"]);
        assert.strictEqual(f.db.getStage(source.jobId, "data:cost")?.result_json, cost);
        assert.strictEqual(
          f.db.getStage(source.jobId, "data:recheck-cost")?.result_json,
          cacheOnly ? undefined : "1",
        );
        assert.deepStrictEqual(f.db.listDrafts(f.root), drafts);
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live("目录只发送已过滤的导览，原有超限文件不入正文，等待时改动再写回仍停止", () =>
    Effect.gen(function* () {
      using f = fixture();
      const guide = "# PINNED_GUIDE\napi_key=DEMO_REDACTION_MARKER_ONLY\n";
      f.write("README.md", guide);
      f.write("architecture.md", "OVERSIZED_MARKER" + "x".repeat(2 * 1024 * 1024));
      f.write("credentials.json", "EXCLUDED_MARKER");
      f.commit();
      const respond = f.wiki.write;
      const prompts: string[] = [];
      f.wiki.write = async (model, request, signal) => {
        prompts.push(request.prompt);
        const value = await respond(model, request, signal);
        if (request.task === "plan") {
          f.write("README.md", "temporary");
          f.write("README.md", guide);
        }
        return value;
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const job = yield* service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        const failure = yield* waitFor(service[READER_WS_METHODS.subscribeJobs](f.input), "done");
        assert.strictEqual(failure.currentStep, "changed");
        assert.deepStrictEqual(f.calls, ["plan"]);
        assert.include(prompts[0], "PINNED_GUIDE");
        assert.notMatch(
          prompts[0]!,
          /DEMO_REDACTION_MARKER_ONLY|OVERSIZED_MARKER|EXCLUDED_MARKER|credentials\.json/,
        );
        assert.strictEqual(f.db.getStage(job.jobId, "data:cost")?.result_json, "1");
        assert.isEmpty(f.db.listDrafts(f.root));
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live("扫描后源码被替换，即使新内容的位置匹配也不能沿用原提交", () =>
    Effect.gen(function* () {
      using f = fixture();
      const respond = f.wiki.write;
      f.wiki.write = async (model, request, signal) => {
        const result = await respond(model, request, signal);
        if (request.task === "plan")
          f.write("api/index.ts", "export function run() { return 99; }\n");
        return result;
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        yield* service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        const result = yield* waitFor(watch, "done");
        assert.strictEqual(result.phase, "failed");
        assert.strictEqual(result.currentStep, "changed");
        assert.deepStrictEqual(f.calls, ["plan"]);
        assert.isEmpty(f.db.listDrafts(f.root));
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live("残余问题保留为草稿，服务端拒绝确认，显式重审只修订问题页一次", () =>
    Effect.gen(function* () {
      using f = fixture();
      const respond = f.wiki.write;
      const flagged = ["api", "lib", "permissions", "start"];
      const names = ["审批系统总览", "服务架构", "审批接口", "权限判断", "审批条件", "快速上手"];
      f.write("api/index.ts", "export function approve(owner: boolean) { return owner; }\n");
      f.write("lib/index.ts", "export function canApprove(owner: boolean) { return owner; }\n");
      f.commit();
      f.wiki.write = async (model, request, signal) => {
        const value = await respond(model, request, signal);
        const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
        if (request.task === "plan") {
          const base = (value as { pages: readonly object[] }).pages;
          return {
            system: "审批样例",
            glossary: [],
            pages: [
              ...base.map((page, i) => ({ ...page, title: names[i] })),
              ...Array.from({ length: 41 }, (_, i) => ({
                ...base[2],
                key: "example-" + i,
                title: "审批示例 " + (i + 1),
              })),
            ],
          };
        }
        if (request.task !== "audit" || !data.group) return value;
        return {
          issues: flagged
            .filter((key) => data.group.some((item: { key: string }) => item.key === key))
            .map((key) => ({ key, reason: "遗漏审批前提" })),
        };
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        const started = yield* service[READER_WS_METHODS.startJob]({
          ...f.input,
          kind: "wiki-full",
        });
        const result = yield* waitFor(watch, "partial");
        assert.strictEqual(result.phase, "partial", JSON.stringify(result));
        assert.isBelow(result.percent, 100);
        assert.strictEqual(result.review?.ready, 43);
        assert.sameMembers([...(result.review?.keys ?? [])], flagged);
        assert.lengthOf(f.db.listDrafts(f.root), 47);
        const model = yield* service.getModel(f.input);
        for (const nodeId of flagged) {
          const detail = yield* service.getModelNode({
            ...f.input,
            snapshot: model.snapshot,
            nodeId,
          });
          assert.strictEqual(detail.auditStatus, "blocked");
          assert.isTrue(detail.qualityIssues?.some((s) => s.includes("遗漏审批前提")));
          for (const action of ["confirm", "refresh", "edit", "amend"] as const) {
            yield* service
              .reviewModelNode({
                ...f.input,
                nodeId,
                version: detail.version,
                action,
                summary: "试图绕过复核",
              })
              .pipe(Effect.flip);
          }
        }
        assert.isFalse(NodeFS.existsSync(NodePath.join(f.root, ".reader/pages")));
        const clean = yield* service.getModel(f.input);
        const overview = yield* service.getModelNode({
          ...f.input,
          nodeId: "overview",
          snapshot: clean.snapshot,
        });
        assert.strictEqual(overview.auditStatus, "ready");
        yield* service.reviewModelNode({
          ...f.input,
          nodeId: "overview",
          version: overview.version,
          action: "confirm",
        });
        const recheck = { ...f.input, jobId: started.jobId, mode: "recheck" as const };
        const before = f.calls.length;
        yield* service[READER_WS_METHODS.retryJob](recheck);
        yield* service[READER_WS_METHODS.retryJob](recheck).pipe(Effect.flip);
        const again = yield* waitFor(watch, "partial");
        assert.strictEqual(again.phase, "partial", JSON.stringify(again));
        assert.isTrue(again.recheck);
        assert.sameMembers(f.calls.slice(before), [...flagged, "audit", "audit"]);
        assert.strictEqual(f.db.getStage(started.jobId, "data:recheck-cost")?.result_json, "6");
        yield* service[READER_WS_METHODS.retryJob](recheck).pipe(Effect.flip);
        assert.strictEqual(
          (yield* service.getModel(f.input)).nodes.find((n) => n.id === "overview")?.status,
          "confirmed",
        );
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live("runs real analysis, streams scoped snapshots and republishes only affected drafts", () =>
    Effect.gen(function* () {
      using f = fixture();
      yield* Effect.gen(function* () {
        const jobs = yield* ReaderService.ReaderService;
        const watch = jobs[READER_WS_METHODS.subscribeJobs](f.input);
        assert.deepStrictEqual(yield* Stream.runHead(watch), Option.some(null));
        const start = yield* jobs[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        const denied = yield* jobs[READER_WS_METHODS.getJob]({
          ...f.input,
          workspaceRoot: f.home,
          jobId: start.jobId,
        }).pipe(Effect.flip);
        assert.strictEqual(denied.code, "workspace");
        const concurrent = yield* jobs[READER_WS_METHODS.startJob]({
          ...f.input,
          kind: "wiki-full",
        }).pipe(Effect.flip);
        assert.strictEqual(concurrent.code, "active");
        const snapshots = yield* watch.pipe(
          Stream.takeUntil((s) => s?.phase === "done" || s?.phase === "failed"),
          Stream.runCollect,
        );
        const done = snapshots.at(-1)!;
        assert.strictEqual(done.phase, "done", JSON.stringify(done));
        for (let i = 1; i < snapshots.length; i++) {
          assert.isAbove(snapshots[i]!.sequence, snapshots[i - 1]!.sequence);
          assert.isAtLeast(snapshots[i]!.percent, snapshots[i - 1]!.percent);
        }
        assert.strictEqual(done.stages.find((s) => s.id === "behavior")?.status, "done");
        assert.strictEqual(done.percent, 100);
        assert.deepStrictEqual(yield* Stream.runHead(watch), Option.some(done));
        const drafts = f.db.listDrafts(f.root);
        assert.includeMembers(
          drafts.map((d) => d.kind),
          ["overview", "module", "architecture", "tour"],
        );
        assert.isTrue(
          drafts.every(
            (d) =>
              d.provenance.author === "ai" &&
              !d.relevantFiles?.some((file) => file.startsWith(".vercel/")),
          ),
        );
        assert.isTrue(drafts.some((d) => d.title === "api"));
        const model = yield* jobs.getModel({ projectId: f.input.projectId });
        assert.isTrue(model.inferred);
        assert.isAtLeast(model.modules.length, 2);
        const overview = yield* jobs.getModelNode({
          projectId: f.input.projectId,
          snapshot: model.snapshot,
          nodeId: "overview",
        });
        assert.isEmpty(overview.qualityIssues ?? []);
        assert.strictEqual(start.wikiModel?.options?.[0]?.value, "medium");
        assert.deepStrictEqual(f.calls, [
          "plan",
          "start",
          "permissions",
          "lib",
          "api",
          "architecture",
          "overview",
          "audit",
          "audit",
          "audit",
        ]);
        assert.deepStrictEqual(
          model.nodes.filter((n) => n.wikiOrder !== undefined).map((n) => n.id),
          ["overview", "architecture", "api", "lib", "permissions", "start"],
        );
        assert.isTrue(overview.evidence.every((e) => e.status === "exact"));
        assert.sameMembers(
          model.nodes.filter((n) => n.status === "draft").map((n) => n.id),
          drafts.map((d) => d.id),
        );
        assert.isFalse(NodeFS.existsSync(NodePath.join(f.root, ".reader")));
        const intent = drafts.find((d) => d.layer === "L1")!;
        const edited = {
          ...intent,
          body: "Edited by the reader",
          provenance: { ...intent.provenance, author: "human" as const },
        };
        f.db.saveDraft(f.root, edited, { passed: true, rules: [], violations: [] });
        f.write("invariants.md", "# Constraints\n- Only the owner can approve.\n\nMore context.\n");
        f.write("api/index.ts", "export function updated() { return 3; }\n");
        f.commit();
        yield* jobs[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-incremental" });
        const updated = yield* waitFor(watch, "done");
        assert.strictEqual(updated.phase, "done", JSON.stringify(updated));
        assert.deepStrictEqual(updated.scope, { sinceCommit: f.head, changedFiles: 2 });
        const next = f.db.listDrafts(f.root);
        assert.deepStrictEqual(
          next.find((d) => d.id === intent.id),
          edited,
        );
        assert.deepStrictEqual(
          next.find((d) => d.title === "lib"),
          drafts.find((d) => d.title === "lib"),
        );
        assert.isTrue(
          next
            .find((d) => d.title === "api")
            ?.anchors.some((a) => a.type === "code" && a.snippet.includes("updated")),
        );
        assert.isFalse(next.some((d) => d.summary === "updated"));
        yield* jobs[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-incremental" });
        const unchanged = yield* waitFor(watch, "done");
        assert.strictEqual(unchanged.scope?.changedFiles, 0);
        assert.deepStrictEqual(f.db.listDrafts(f.root), next);
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live(
    "rechecks saved Swift and Kotlin Wiki citations and keeps unrelated quality warnings",
    () =>
      Effect.gen(function* () {
        using f = fixture();
        const files = ["main.swift", "Test.kt"];
        const snippets = ["struct Main { // entry", "class Test { // entry"];
        files.forEach((path, i) =>
          f.write(path, "// don't parse this as a quote\n" + snippets[i] + "\n}\n"),
        );
        const rev = { commit: f.commit(), dirtyHash: null };
        const anchors = files.map((path, i) => ({
          type: "code" as const,
          path,
          range: [2, 2] as const,
          rev,
          snippet: snippets[i]!,
          snippetHash: hashNormalizedSnippet(snippets[i]!),
        }));
        f.db.saveDraft(
          f.root,
          {
            schemaVersion: 1,
            id: "architecture",
            aliases: [],
            kind: "architecture",
            layer: "L2",
            title: "Architecture",
            summary: "Fixture",
            status: "draft",
            provenance: { author: "analyzer", atRevision: rev },
            anchors,
            refs: {},
            body: "Fixture。[^1][^2]",
          },
          {
            passed: false,
            rules: [],
            violations: [
              { rule: "Q3", pageId: "architecture", message: "Unresolved citation 1" },
              {
                rule: "Q8",
                pageId: "architecture",
                message: "Length outside the recommended range",
              },
            ],
          },
        );
        yield* Effect.gen(function* () {
          const service = yield* ReaderService.ReaderService;
          const read = () =>
            Effect.gen(function* () {
              const model = yield* service.getModel({ projectId });
              return yield* service.getModelNode({
                projectId,
                snapshot: model.snapshot,
                nodeId: "architecture",
              });
            });
          const page = yield* read();
          assert.deepStrictEqual(
            page.evidence.map((e) => e.status),
            ["exact", "exact"],
          );
          assert.deepStrictEqual(page.qualityIssues, ["正文篇幅未达到建议范围"]);
          for (const anchor of anchors) {
            const ref = yield* service.resolveCodeRef({
              cwd: f.root,
              path: anchor.path,
              startLine: 2,
              endLine: 2,
              rev,
              snippetHash: anchor.snippetHash,
              snippet: anchor.snippet,
            });
            assert.strictEqual(ref.codeRef.status, "exact");
            assert.deepStrictEqual(ref.codeRef.resolvedRange, [2, 2]);
          }
          f.write("main.swift", "// changed\nstruct Different {\n}\n");
          const changed = yield* read();
          assert.strictEqual(changed.evidence[0]?.status, "lost");
          assert.include(changed.qualityIssues ?? [], "部分引用无法核实");
        }).pipe(Effect.scoped, Effect.provide(f.deps));
      }),
  );

  it.live("publishes a local outline without selecting or invoking a model", () =>
    Effect.gen(function* () {
      using f = fixture();
      const withoutModel = makeTestLayer({
        projectId,
        workspaceRoot: f.root,
        dbPath: NodePath.join(f.home, "reader.sqlite"),
      });
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const refused = yield* service[READER_WS_METHODS.startJob]({
          ...f.input,
          kind: "wiki-full",
        }).pipe(Effect.flip);
        assert.strictEqual(refused.code, "model");
        assert.isEmpty(f.db.listJobs(projectId, f.root));
        const job = yield* service[READER_WS_METHODS.startJob]({
          ...f.input,
          ai: false,
          kind: "wiki-full",
        });
        assert.isUndefined(job.wikiModel);
        const done = yield* waitFor(service[READER_WS_METHODS.subscribeJobs](f.input), "done");
        assert.strictEqual(done.phase, "done", JSON.stringify(done.stages));
        assert.isNotEmpty(f.db.listDrafts(f.root));
        assert.isTrue(
          f.db.listDrafts(f.root).every((page) => page.provenance.author === "analyzer"),
        );
        f.write("api/index.ts", "export function run() { return 3; }\n");
        f.commit();
        yield* service[READER_WS_METHODS.startJob]({
          ...f.input,
          ai: false,
          kind: "wiki-incremental",
        });
        const updated = yield* waitFor(service[READER_WS_METHODS.subscribeJobs](f.input), "done");
        assert.strictEqual(updated.phase, "done", JSON.stringify(updated.stages));
        assert.strictEqual(updated.scope?.changedFiles, 1);
      }).pipe(Effect.scoped, Effect.provide(withoutModel));
    }),
  );

  it.live("resumes after a provider failure without publishing partial drafts", () =>
    Effect.gen(function* () {
      using f = fixture();
      const respond = f.wiki.write;
      let offline = true;
      f.wiki.write = async (model, request, signal) => {
        if (offline && request.task === "article" && f.calls.includes("lib"))
          throw new TextGenerationError({ operation: "generateWiki", detail: "quota" });
        return respond(model, request, signal);
      };
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        const job = yield* service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        const failed = yield* waitFor(watch, "failed");
        assert.strictEqual(failed.stages.find((s) => s.id === "behavior")?.error, "quota");
        assert.isEmpty(f.db.listDrafts(f.root));
        offline = false;
        yield* service[READER_WS_METHODS.retryJob]({
          ...f.input,
          jobId: job.jobId,
          mode: "from-failed",
        });
        const done = yield* waitFor(watch, "done");
        assert.strictEqual(done.phase, "done");
        assert.strictEqual(f.calls.filter((id) => id === "lib").length, 1);
        assert.lengthOf(f.db.listDrafts(f.root), 6);
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live.each([
    "valid",
    "legacy",
    "missing",
    "incompatible",
    "diagnostic",
    "conflict",
    "repeat",
  ] as const)("resumes a rejected revision with %s prerequisites", (variant) =>
    Effect.gen(function* () {
      using f = fixture();
      yield* Effect.gen(function* () {
        const jobs = yield* ReaderService.ReaderService;
        const watch = jobs[READER_WS_METHODS.subscribeJobs](f.input);
        yield* jobs[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full", ai: false });
        assert.strictEqual((yield* waitFor(watch, "done")).phase, "done");
        const prior = f.db.listDrafts(f.root);
        assert.isNotEmpty(prior);
        const respond = f.wiki.write;
        const corrections: string[] = [];
        let invalid = true,
          books = 0,
          revisionCalls = 0;
        f.wiki.write = async (model, request, signal) => {
          const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
          const answer = await respond(model, request, signal);
          if (data.book && ++books === 1) return { issues: [{ key: "api", reason: "补充边界" }] };
          if (data.current?.key === "api" && data.previous) {
            corrections.push(data.correction);
            revisionCalls++;
            if (invalid) return { ...(answer as object), summary: "禁止换行\nPRIVATE_FIXTURE" };
          }
          return answer;
        };
        const job = yield* jobs[READER_WS_METHODS.startJob]({
          ...f.input,
          kind: "wiki-full",
          ai: true,
        });
        const failure = yield* waitFor(watch, "failed");
        assert.strictEqual(failure.phase, "failed");
        assert.match(failure.currentStep, /^validation:api:render/);
        assert.strictEqual(revisionCalls, 2);
        assert.deepStrictEqual(f.db.listDrafts(f.root), prior);
        const cached = (k: string) => f.db.getStage(job.jobId, "data:" + k)?.result_json;
        const cost = Number(cached("cost"));
        const diagnosticKey = "wiki-diagnostic:revision:0:api";
        const original = JSON.parse(String(cached(diagnosticKey)));
        if (variant === "legacy") {
          delete original.renderIssue;
          f.db.cacheStage(job.jobId, "data:" + diagnosticKey, original);
        }
        if (variant === "diagnostic") f.db.cacheStage(job.jobId, "data:" + diagnosticKey, null);
        if (variant === "conflict")
          f.db.cacheStage(job.jobId, "data:" + diagnosticKey, {
            ...original,
            inputFingerprint: "0".repeat(64),
          });
        const diagnostic = cached(diagnosticKey);
        assert.strictEqual(original.attempt, 3);
        assert.notInclude(String(diagnostic), "PRIVATE_FIXTURE");
        const page = cached("page:api"),
          book = cached("audit:book:0");
        if (variant === "missing") f.db.cacheStage(job.jobId, "data:audit:book:0", null);
        if (variant === "incompatible")
          f.db.cacheStage(job.jobId, "data:page:api", {
            ...JSON.parse(String(page)),
            version: 99,
          });
        const before = f.calls.length;
        invalid = variant === "repeat";
        const target = { ...f.input, jobId: job.jobId, mode: "from-failed" as const };
        yield* jobs[READER_WS_METHODS.retryJob](target);
        yield* jobs[READER_WS_METHODS.retryJob](target).pipe(Effect.flip);
        const result = yield* waitFor(watch, "done");
        if (variant === "repeat") {
          assert.strictEqual(result.phase, "failed");
          const n = f.calls.length;
          yield* jobs[READER_WS_METHODS.retryJob](target);
          const blocked = yield* waitFor(watch, "done");
          assert.match(blocked.currentStep, /^checkpoint/);
          assert.strictEqual(f.calls.length, n);
          assert.deepStrictEqual(f.db.listDrafts(f.root), prior);
        } else if (variant === "valid" || variant === "legacy") {
          assert.notInclude(corrections.slice(2), corrections[0]!);
          assert.notInclude(corrections.slice(2), corrections[1]!);
          assert.notInclude(corrections.slice(2).join(""), "PRIVATE_FIXTURE");
          assert.include(corrections[2]!, variant === "legacy" ? "具体字段未知" : "单行");
          assert.strictEqual(result.phase, "done", JSON.stringify(result));
          assert.strictEqual(revisionCalls, 3);
          assert.strictEqual(cached("page:api"), page);
          assert.strictEqual(cached("audit:book:0"), book);
          assert.strictEqual(cached("wiki-diagnostic:revision:0:api"), diagnostic);
          assert.deepStrictEqual(
            f.calls.slice(before).filter((c) => c !== "audit"),
            ["api"],
          );
          assert.strictEqual(Number(cached("cost")) - cost, f.calls.length - before);
        } else {
          assert.match(result.currentStep, /^checkpoint/);
          assert.strictEqual(f.calls.length, before);
          assert.strictEqual(Number(cached("cost")), cost);
          assert.deepStrictEqual(f.db.listDrafts(f.root), prior);
        }
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live("keeps the last book when a page fails its initial draft and two repairs", () =>
    Effect.gen(function* () {
      using f = fixture();
      yield* Effect.gen(function* () {
        const service = yield* ReaderService.ReaderService;
        const watch = service[READER_WS_METHODS.subscribeJobs](f.input);
        const start = () => service[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
        yield* start();
        assert.strictEqual((yield* waitFor(watch, "done")).phase, "done");
        const prior = f.db.listDrafts(f.root);
        assert.lengthOf(prior, 6);
        const respond = f.wiki.write;
        let attempts = 0;
        f.wiki.write = async (model, request, signal) => {
          const answer = await respond(model, request, signal);
          if (f.calls.at(-1) !== "start") return answer;
          attempts++;
          return { summary: "", sections: [], related: [] };
        };
        yield* start();
        const failure = yield* waitFor(watch, "failed");
        assert.strictEqual(
          failure.stages.find((s) => s.id === "behavior")?.error,
          "validation:start:render:body",
        );
        assert.strictEqual(attempts, 3);
        assert.deepStrictEqual(f.db.listDrafts(f.root), prior);
      }).pipe(Effect.scoped, Effect.provide(f.deps));
    }),
  );

  it.live(
    "cancels, restores interruption and retries a real parse failure at its cached stage",
    () =>
      Effect.gen(function* () {
        using f = fixture();
        f.write(".reader/structure/architecture.yaml", "modules: [");
        const target = yield* Effect.gen(function* () {
          const jobs = yield* ReaderService.ReaderService;
          const started = yield* jobs[READER_WS_METHODS.startJob]({
            ...f.input,
            kind: "wiki-full",
          });
          const input = { ...f.input, jobId: started.jobId };
          const cancelled = yield* jobs[READER_WS_METHODS.cancelJob](input);
          assert.strictEqual(cancelled.phase, "cancelled");
          assert.isEmpty(f.db.listDrafts(f.root));
          yield* jobs[READER_WS_METHODS.retryJob]({ ...input, mode: "from-failed" });
          const failure = yield* waitFor(jobs[READER_WS_METHODS.subscribeJobs](input), "failed");
          assert.strictEqual(failure.currentStage, "dependencies", JSON.stringify(failure));
          f.write(".reader/structure/architecture.yaml", "modules: []\nrules: []\n");
          const retried = yield* jobs[READER_WS_METHODS.retryJob]({
            ...input,
            mode: "from-failed",
          });
          assert.strictEqual(retried.currentStage, "dependencies");
          assert.deepStrictEqual(retried.stages[0], failure.stages[0]);
          return input;
        }).pipe(Effect.scoped, Effect.provide(f.deps));
        yield* Effect.gen(function* () {
          const jobs = yield* ReaderService.ReaderService;
          const interrupted = yield* jobs[READER_WS_METHODS.getJob](target);
          assert.strictEqual(interrupted.phase, "interrupted");
          yield* jobs[READER_WS_METHODS.retryJob]({ ...target, mode: "resume" });
          const result = yield* waitFor(jobs[READER_WS_METHODS.subscribeJobs](target), "done");
          assert.strictEqual(result.phase, "done", JSON.stringify(result));
          assert.deepStrictEqual(result.stages[0], interrupted.stages[0]);
        }).pipe(Effect.scoped, Effect.provide(f.deps));
      }),
  );

  it("classifies provider errors without silently retrying cancellation, interruption, auth, quota, safety, or unknown errors", () => {
    assert.strictEqual(classifyWikiProviderError(new Error("anything"), true), "interrupted");
    assert.strictEqual(
      classifyWikiProviderError(
        new TextGenerationError({ operation: "generateWiki", detail: "turn interrupted" }),
        false,
      ),
      "interrupted",
    );
    assert.strictEqual(
      classifyWikiProviderError(new Error("request refused by safety policy"), false),
      "safety",
    );
    assert.strictEqual(
      classifyWikiProviderError(new Error("401 Unauthorized login required"), false),
      "login",
    );
    assert.strictEqual(classifyWikiProviderError(new Error("429 quota exhausted"), false), "quota");
    assert.strictEqual(
      classifyWikiProviderError(
        new Error(
          'WARNING: pass --config approval_policy="never". ERROR: You’ve hit your usage limit.',
        ),
        false,
      ),
      "quota",
    );
    assert.strictEqual(
      classifyWikiProviderError(new Error("503 Service Unavailable"), false),
      "transient",
    );
    assert.strictEqual(
      classifyWikiProviderError(new Error("socket hang up ECONNRESET"), false),
      "transient",
    );
    assert.strictEqual(
      classifyWikiProviderError(new Error("Invalid structured output from model"), false),
      "invalid-structured-output",
    );
    assert.strictEqual(
      classifyWikiProviderError(new Error("Codex CLI failed with exit code 1"), false),
      "model",
    );
  });

  it.live(
    "preserves uninterrupted equivalence across audit interruption, invalidates stale checkpoints, and retries only documented transient errors",
    () =>
      Effect.gen(function* () {
        // 1. Baseline uninterrupted run with a round-0 revision of `api`
        using baseline = fixture();
        const baselineRespond = baseline.wiki.write;
        let baselineBookAudits = 0;
        baseline.wiki.write = async (model, request, signal) => {
          const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
          if (request.task === "audit" && data.book) {
            baselineBookAudits++;
            return {
              issues:
                baselineBookAudits === 1 ? [{ key: "api", reason: "请补充审批边界说明。" }] : [],
            };
          }
          const result = await baselineRespond(model, request, signal);
          if (request.task === "article" && data.current?.key === "api" && data.correction) {
            return {
              ...(result as Record<string, unknown>),
              summary: "服务端会检查调用者身份并记录审批边界。",
            };
          }
          return result;
        };
        const expectedDrafts = yield* Effect.gen(function* () {
          const jobs = yield* ReaderService.ReaderService;
          const watch = jobs[READER_WS_METHODS.subscribeJobs](baseline.input);
          yield* jobs[READER_WS_METHODS.startJob]({ ...baseline.input, kind: "wiki-full" });
          const done = yield* waitFor(watch, "done");
          assert.strictEqual(done.phase, "done", JSON.stringify(done));
          return baseline.db.listDrafts(baseline.root);
        }).pipe(Effect.scoped, Effect.provide(baseline.deps));
        assert.lengthOf(expectedDrafts, 6);
        assert.strictEqual(
          expectedDrafts.find((d) => d.id === "api")?.summary,
          "服务端会检查调用者身份并记录审批边界。",
        );

        // 2. Interrupted run: transient 503 succeeds on bounded retry, then group audit #2 fails with "turn interrupted"
        using resumed = fixture();
        const resumedRespond = resumed.wiki.write;
        let transientCount = 0;
        let bookAuditCalls = 0;
        let groupAuditCalls = 0;
        let failGroupTwo = true;
        resumed.wiki.write = async (model, request, signal) => {
          const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
          if (request.task === "audit" && data.book) {
            if (transientCount < 2) {
              transientCount++;
              throw new TextGenerationError({
                operation: "generateWiki",
                detail: "503 Service Unavailable",
              });
            }
            bookAuditCalls++;
            return {
              issues: bookAuditCalls === 1 ? [{ key: "api", reason: "请补充审批边界说明。" }] : [],
            };
          }
          if (request.task === "audit" && data.group) {
            groupAuditCalls++;
            if (failGroupTwo && groupAuditCalls === 2) {
              throw new TextGenerationError({
                operation: "generateWiki",
                detail: "turn interrupted",
              });
            }
            return { issues: [] };
          }
          const result = await resumedRespond(model, request, signal);
          if (request.task === "article" && data.current?.key === "api" && data.correction) {
            return {
              ...(result as Record<string, unknown>),
              summary: "服务端会检查调用者身份并记录审批边界。",
            };
          }
          return result;
        };

        yield* Effect.gen(function* () {
          const jobs = yield* ReaderService.ReaderService;
          const watch = jobs[READER_WS_METHODS.subscribeJobs](resumed.input);
          const started = yield* jobs[READER_WS_METHODS.startJob]({
            ...resumed.input,
            kind: "wiki-full",
          });
          const failed = yield* waitFor(watch, "failed");
          const behavior = failed.stages.find((s) => s.id === "behavior")!;
          assert.strictEqual(behavior.error, "interrupted");
          assert.match(behavior.detail ?? "", /^group-audit:1:[01]\/2$/);
          assert.strictEqual(transientCount, 2);
          // "turn interrupted" must NOT be silently retried
          assert.strictEqual(groupAuditCalls, 2);
          // Fail-closed: no partial drafts published
          assert.isEmpty(resumed.db.listDrafts(resumed.root));

          // Tamper one page checkpoint fingerprint to verify stale cache is rejected
          resumed.db.cacheStage(started.jobId, "data:page:lib", {
            version: 1,
            fingerprint: "stale-fingerprint",
            value: { page: { id: "lib" }, article: {} },
          });

          const callsBeforeResume = resumed.calls.length;
          failGroupTwo = false;
          yield* jobs[READER_WS_METHODS.retryJob]({
            ...resumed.input,
            jobId: started.jobId,
            mode: "from-failed",
          });
          const done = yield* waitFor(watch, "done");
          assert.strictEqual(done.phase, "done", JSON.stringify(done));
          const callsAfterResume = resumed.calls.slice(callsBeforeResume);
          // Only `lib` (tampered) was re-drafted; the other 5 pages were reused from valid checkpoints!
          assert.strictEqual(callsAfterResume.filter((c) => c === "lib").length, 1);
          assert.strictEqual(
            callsAfterResume.filter((c) => c === "start" || c === "permissions" || c === "overview")
              .length,
            0,
          );
          // Round-0 book audit and group-0 audit were reused from valid checkpoints!
          assert.strictEqual(bookAuditCalls, 2); // 1 from before resume + 1 for round 1 after revision

          const actualDrafts = resumed.db.listDrafts(resumed.root);
          assert.lengthOf(actualDrafts, 6);
          // Normalize dynamic revision metadata (atRevision commit differs between temp repos)
          const stripRev = (pages: typeof actualDrafts) =>
            pages.map((p) => ({
              id: p.id,
              title: p.title,
              kind: p.kind,
              summary: p.summary,
              body: p.body,
              provenance: { author: p.provenance.author, model: p.provenance.model },
            }));
          assert.deepStrictEqual(stripRev(actualDrafts), stripRev(expectedDrafts));
        }).pipe(Effect.scoped, Effect.provide(resumed.deps));
      }),
  );

  it.live(
    "classifies malformed audit schema as validation:audit and propagates cancellation during audit",
    () =>
      Effect.gen(function* () {
        using f = fixture();
        const respond = f.wiki.write;
        let badAuditCalls = 0;
        f.wiki.write = async (model, request, signal) => {
          if (request.task === "audit") {
            badAuditCalls++;
            return { malformed: true };
          }
          return respond(model, request, signal);
        };
        yield* Effect.gen(function* () {
          const jobs = yield* ReaderService.ReaderService;
          const watch = jobs[READER_WS_METHODS.subscribeJobs](f.input);
          yield* jobs[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
          const failed = yield* waitFor(watch, "failed");
          assert.strictEqual(
            failed.stages.find((s) => s.id === "behavior")?.error,
            "validation:audit",
          );
          assert.strictEqual(badAuditCalls, 3);
          assert.isEmpty(f.db.listDrafts(f.root));
        }).pipe(Effect.scoped, Effect.provide(f.deps));

        // Cancellation during audit propagates AbortSignal and publishes nothing
        using f2 = fixture();
        const respond2 = f2.wiki.write;
        const enteredAudit = Promise.withResolvers<AbortSignal>();
        f2.wiki.write = async (model, request, signal) => {
          if (request.task === "audit") {
            enteredAudit.resolve(signal);
            await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
            throw new TextGenerationError({ operation: "generateWiki", detail: "aborted" });
          }
          return respond2(model, request, signal);
        };
        yield* Effect.gen(function* () {
          const jobs = yield* ReaderService.ReaderService;
          const started = yield* jobs[READER_WS_METHODS.startJob]({
            ...f2.input,
            kind: "wiki-full",
          });
          const signal = yield* Effect.promise(() => enteredAudit.promise);
          const cancelled = yield* jobs[READER_WS_METHODS.cancelJob]({
            ...f2.input,
            jobId: started.jobId,
          });
          assert.strictEqual(cancelled.phase, "cancelled");
          assert.isTrue(signal.aborted);
          assert.isEmpty(f2.db.listDrafts(f2.root));
        }).pipe(Effect.scoped, Effect.provide(f2.deps));
      }),
  );

  it.live(
    "recovers a 36-page Wiki job interrupted during group evidence review after drafting without re-drafting or false 94% completion",
    () =>
      Effect.gen(function* () {
        using f = fixture();
        const moduleKeys = Array.from(
          { length: 34 },
          (_, i) => `mod-${String(i + 1).padStart(2, "0")}`,
        );
        for (const key of moduleKeys) {
          f.write(
            `src/${key}.ts`,
            `export function run_${key.replace("-", "_")}() { return "${key}"; }\n`,
          );
        }
        f.commit();

        const planPages = [
          {
            key: "overview",
            kind: "overview",
            title: "Overview",
            goal: "Understand system",
            parent: "",
            files: ["api/index.ts"],
            keywords: [],
          },
          {
            key: "architecture",
            kind: "architecture",
            title: "Architecture",
            goal: "Understand modules",
            parent: "overview",
            files: ["api/index.ts"],
            keywords: [],
          },
          ...moduleKeys.map((key) => ({
            key,
            kind: "module",
            title: key,
            goal: `Understand ${key}`,
            parent: "architecture",
            files: [`src/${key}.ts`],
            keywords: [],
          })),
        ];
        assert.lengthOf(planPages, 36);

        let bookAudits = 0;
        let groupAudits = 0;
        let articleDrafts = 0;
        let failAtFourthGroup = true;
        const respond = f.wiki.write;
        f.wiki.write = async (model, request, signal) => {
          const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
          if (request.task === "plan") {
            return { system: "Synthetic 36-page Alma fixture", glossary: [], pages: planPages };
          }
          if (request.task === "article") {
            articleDrafts++;
            return respond(model, request, signal);
          }
          if (request.task === "audit" && data.book) {
            bookAudits++;
            return { issues: [] };
          }
          if (request.task === "audit" && data.group) {
            groupAudits++;
            if (failAtFourthGroup && groupAudits === 4) {
              throw new TextGenerationError({
                operation: "generateWiki",
                detail: "turn interrupted",
              });
            }
            return { issues: [] };
          }
          return respond(model, request, signal);
        };

        yield* Effect.gen(function* () {
          const jobs = yield* ReaderService.ReaderService;
          const watch = jobs[READER_WS_METHODS.subscribeJobs](f.input);
          const started = yield* jobs[READER_WS_METHODS.startJob]({
            ...f.input,
            kind: "wiki-full",
          });
          const failed = yield* waitFor(watch, "failed");
          const behavior = failed.stages.find((s) => s.id === "behavior")!;
          assert.strictEqual(failed.phase, "failed");
          assert.strictEqual(behavior.error, "interrupted");
          // Stopped mid group-audit (NOT falsely "36/36" at 94% or "9/9" completed).
          assert.match(behavior.detail ?? "", /^group-audit:1:[3-8]\/9$/);
          assert.isBelow(failed.percent, 94);
          assert.strictEqual(articleDrafts, 36);
          assert.strictEqual(bookAudits, 1);
          assert.isAtLeast(groupAudits, 4);
          assert.isBelow(groupAudits, 10);
          assert.isEmpty(f.db.listDrafts(f.root));

          // Explicit resume: 0 pages re-drafted, 0 book audits re-run, only interrupted/unrun groups run!
          failAtFourthGroup = false;
          yield* jobs[READER_WS_METHODS.retryJob]({
            ...f.input,
            jobId: started.jobId,
            mode: "from-failed",
          });
          const done = yield* waitFor(watch, "done");
          assert.strictEqual(done.phase, "done", JSON.stringify(done));
          assert.strictEqual(articleDrafts, 36);
          assert.strictEqual(bookAudits, 1);
          assert.strictEqual(groupAudits, 10); // 9 unique groups + 1 interrupted attempt = 10 total calls (0 duplicate work)
          assert.lengthOf(f.db.listDrafts(f.root), 36);
        }).pipe(Effect.scoped, Effect.provide(f.deps));
      }),
  );

  it.live(
    "multiplexes out-of-order concurrent worker IPC responses across multiple pages without misrouting",
    () =>
      Effect.gen(function* () {
        using f = fixture();
        const leafKeys = ["alpha", "beta", "gamma", "delta"];
        for (const key of leafKeys) {
          f.write(`src/${key}.ts`, `export function run_${key}() { return "${key}"; }\n`);
        }
        f.commit();
        const planPages = [
          {
            key: "overview",
            kind: "overview",
            title: "Overview",
            goal: "Understand system",
            parent: "",
            files: ["api/index.ts"],
            keywords: [],
          },
          ...leafKeys.map((key) => ({
            key,
            kind: "module",
            title: key,
            goal: `Understand ${key}`,
            parent: "overview",
            files: [`src/${key}.ts`],
            keywords: [],
          })),
        ];
        // Hold all 4 leaf requests until all 4 are simultaneously in-flight, then release out-of-order!
        const releaseOrder = ["delta", "beta", "gamma", "alpha"];
        const gates = new Map(leafKeys.map((k) => [k, Promise.withResolvers<void>()]));
        let inFlight = 0;
        let peakInFlight = 0;
        const respond = f.wiki.write;
        f.wiki.write = async (model, request, signal) => {
          const data = JSON.parse(request.prompt.split("\n输入材料\n")[1]!);
          if (request.task === "plan") {
            return { system: "Out-of-order IPC fixture", glossary: [], pages: planPages };
          }
          if (request.task === "article" && data.current) {
            const key = String(data.current.key);
            inFlight++;
            peakInFlight = Math.max(peakInFlight, inFlight);
            const gate = gates.get(key);
            if (gate) {
              if (inFlight === leafKeys.length) {
                // Release leaf responses strictly in reverse/staggered order, one step at a time
                gates.get(releaseOrder[0]!)!.resolve();
              }
              await gate.promise;
            }
            const article = (await respond(model, request, signal)) as { summary: string };
            inFlight--;
            const nextIdx = releaseOrder.indexOf(key) + 1;
            if (nextIdx > 0 && nextIdx < releaseOrder.length) {
              gates.get(releaseOrder[nextIdx]!)!.resolve();
            }
            return { ...article, summary: `页面标识_${key}_摘要说明` };
          }
          if (request.task === "audit") return { issues: [] };
          return respond(model, request, signal);
        };

        yield* Effect.gen(function* () {
          const jobs = yield* ReaderService.ReaderService;
          const watch = jobs[READER_WS_METHODS.subscribeJobs](f.input);
          yield* jobs[READER_WS_METHODS.startJob]({ ...f.input, kind: "wiki-full" });
          const done = yield* waitFor(watch, "done");
          assert.strictEqual(done.phase, "done", JSON.stringify(done));
          assert.strictEqual(peakInFlight, 4);
          const drafts = f.db.listDrafts(f.root);
          assert.lengthOf(drafts, 5);
          for (const key of ["overview", "alpha", "beta", "gamma", "delta"]) {
            const page = drafts.find((d) => d.id === key);
            assert.isDefined(page);
            assert.strictEqual(page!.summary, `页面标识_${key}_摘要说明`);
          }
        }).pipe(Effect.scoped, Effect.provide(f.deps));
      }),
  );
});
