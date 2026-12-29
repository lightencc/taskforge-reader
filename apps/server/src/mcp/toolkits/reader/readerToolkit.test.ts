import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { computeSnippetHash, normalizeSnippet } from "@taskforge/reader-relocation";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ReaderTourResult,
  type RuntimeMode,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type Project,
} from "@t3tools/contracts";
import { T3_MCP_TOOL_NAMES } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { McpSchema, McpServer } from "effect/ai";
import type * as EffectAcpSchema from "effect-acp/compat";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProcessRunner from "../../../processRunner.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import { antigravityPermissionDisposition } from "../../../provider/acp/AntigravityAcpSupport.ts";
import * as ReaderDatabase from "../../../reader/ReaderDatabase.ts";
import * as ReaderService from "../../../reader/ReaderService.ts";
import * as ReaderMcp from "./handlers.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import { ReaderCheckAnchorsTool, type ReaderCheckAnchorsResult } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:reader-mcp-test");
const projectId = ProjectId.make("project:reader-mcp-test");
const threadId = ThreadId.make("thread:reader-mcp-test");

const threadScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "provider-session:reader-mcp-test",
  thread: {
    threadId,
    providerSessionId: "provider-session:reader-mcp-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const outsideClientScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "client:reader-mcp-test",
  thread: undefined,
  client: { sessionId: "session:reader-mcp-test", label: "External CLI", access: "read-only" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "reader-mcp-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "reader-mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

function makeReaderMcpLayer(
  workspaceRoot: string,
  runtimeMode: RuntimeMode = "approval-required",
  interactionMode: "default" | "plan" = "default",
) {
  const projectLayer = Layer.succeed(ProjectService.ProjectService, {
    getById: (id: ProjectId) =>
      Effect.succeed(
        id === projectId
          ? Option.some({
              id: projectId,
              title: "Reader MCP Test",
              workspaceRoot,
            } as unknown as Project)
          : Option.none(),
      ),
  } as unknown as ProjectService.ProjectService["Service"]);

  const threadLayer = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (id: ThreadId) =>
      Effect.succeed(
        id === threadId
          ? ({
              id: threadId,
              projectId,
              worktreePath: null,
              runtimeMode,
              interactionMode,
              activeRunId: RunId.make("reader-run"),
              providerInstanceId: ProviderInstanceId.make("codex"),
              archivedAt: null,
              deletedAt: null,
            } as unknown as OrchestrationV2ThreadShell)
          : null,
      ),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

  const readerServiceLayer = ReaderService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(projectLayer, threadLayer, ProcessRunner.layer, ReaderDatabase.layerMemory),
    ),
  );

  return McpHttpServer.toolkitRegistration(ReaderMcp.ReaderToolkit, ReaderMcp.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(readerServiceLayer),
    Layer.provideMerge(NodeServices.layer),
  );
}

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const callCheckAnchors = (
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope = threadScope,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name: "reader_check_anchors", arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

describe("ReaderToolkit", () => {
  it.effect(
    "limits temporary tours to the caller and writes YAML only when editing is allowed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const input = {
          title: "Start",
          goal: "Trace a request",
          steps: [
            {
              title: "Route",
              summary: "Entry",
              nodeId: "flow.route",
              anchors: [{ path: "src/app.ts", startLine: 1, endLine: 2 }],
              questions: ["Who calls this?"],
            },
          ],
        };
        for (const [mode, interaction, temporary] of [
          ["approval-required", "default", true],
          ["full-access", "plan", true],
          ["auto-accept-edits", "default", false],
        ] as const) {
          const root = yield* fs.makeTempDirectoryScoped();
          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            const call = (args: typeof input) =>
              server
                .callTool({ name: "reader_start_tour", arguments: args })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, threadScope),
                  Effect.provideService(McpSchema.McpServerClient, mcpClient),
                );
            const step = input.steps[0]!;
            expect(
              (yield* call({
                ...input,
                steps: [{ ...step, anchors: [{ path: "../x", startLine: 1, endLine: 2 }] }],
              })).isError,
            ).toBe(true);
            const result = yield* call(input);
            expect(result.isError).not.toBe(true);
            const { tourId, temporary: actual } = ReaderTourResult.make(
              result.structuredContent as typeof ReaderTourResult.Type,
            );
            expect(actual).toBe(temporary);
            const paths = yield* ReaderService.ReaderService;
            expect(yield* paths.listCards(threadId)).toMatchObject([
              { content: { kind: "tour", tourId } },
            ]);
            expect(yield* paths.getTour(threadId, tourId)).toEqual({
              ...input,
              schemaVersion: 1,
              id: tourId,
              createdBy: "ai",
            });
            expect(yield* fs.exists(path.join(root, ".reader"))).toBe(!temporary);
            if (temporary) {
              yield* paths.detach(threadId);
              yield* paths.getTour(threadId, tourId).pipe(Effect.flip);
            } else {
              expect(yield* fs.exists(path.join(root, ".reader", "tours", tourId + ".yaml"))).toBe(
                true,
              );
            }
          }).pipe(Effect.provide(makeReaderMcpLayer(root, mode, interaction)));
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("returns only consented, unchanged team notes from the calling thread", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceRoot = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* Effect.gen(function* () {
        const notes = yield* ReaderService.ReaderService;
        const server = yield* McpServer.McpServer;
        const list = (scope = threadScope) =>
          server
            .callTool({ name: "reader_list_notes", arguments: {} })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );
        const scope = { projectId, threadId, workspaceRoot };
        const selection = {
          kind: "page",
          nodeId: "wiki",
          quote: "Selected",
          prefix: "Do not send",
          suffix: "",
          blockHint: 11,
        } as const;
        const id = yield* notes.saveNote({ ...scope, selection, body: "Human text" });
        yield* notes.saveNote({ ...scope, selection, body: "Private" });
        const empty = { notes: [], nextOffset: null };
        expect((yield* list()).structuredContent).toEqual(empty);
        yield* notes.shareNote({ ...scope, id, action: "share" });
        expect((yield* list()).structuredContent).toEqual(empty);
        yield* notes.shareNote({ ...scope, id, action: "allowAI" });
        expect((yield* list()).structuredContent).toEqual({
          notes: [{ id, body: "Human text", quote: "Selected", nodeId: "wiki" }],
          nextOffset: null,
        });
        expect(declaredFailure(yield* list(outsideClientScope))).toMatchObject({
          code: "thread_credential_required",
        });
        yield* notes.shareNote({ ...scope, id, action: "revokeAI" });
        expect((yield* list()).structuredContent).toEqual(empty);
        yield* notes.shareNote({ ...scope, id, action: "allowAI" });
        yield* notes.saveNote({ ...scope, id, body: "Updated" });
        expect((yield* list()).structuredContent).toEqual(empty);
        yield* notes.shareNote({ ...scope, id, action: "allowAI" });
        const file = workspaceRoot + "/.reader/notes/" + id + ".yaml";
        const yaml = yield* fs.readFileString(file);
        yield* fs.writeFileString(
          file,
          yaml.replace("Updated", "Forged") + "\nsharedWithAI: true\n",
        );
        expect((yield* list()).structuredContent).toEqual(empty);
        yield* notes.deleteNote({ ...scope, id }).pipe(Effect.flip);
        const external = (yield* notes.listNotes(scope)).find((entry) => entry.id === id);
        expect(external).toMatchObject({ editable: false, sharedWithAI: false });
        yield* fs.writeFileString(file, yaml.replace("Selected", "Another quote"));
        expect((yield* notes.listNotes(scope)).some((entry) => entry.id === id)).toBe(false);
        yield* fs.writeFileString(file, yaml);
        yield* notes.shareNote({ ...scope, id, action: "withdraw" });
        expect((yield* list()).structuredContent).toEqual(empty);
      }).pipe(Effect.provide(makeReaderMcpLayer(workspaceRoot)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("binds reading tools to a live caller and rejects a stale provider", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* fs.writeFileString(`${root}/index.ts`, "export const id = 42;\n");
      yield* Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const call = (name: string, args: Record<string, unknown>, scope = threadScope) =>
          server
            .callTool({ name, arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, mcpClient),
            );
        const location = { path: "index.ts", startLine: 1 };
        const response = yield* call("reader_open_location", location);
        expect(response.structuredContent).toMatchObject({ delivered: false });
        const stale = {
          ...threadScope,
          thread: { ...threadScope.thread!, providerInstanceId: ProviderInstanceId.make("stale") },
        };
        expect((yield* call("reader_open_location", location, stale)).isError).toBe(true);
        const content = { kind: "review" };
        const card = yield* call("reader_show_card", { content });
        const events = yield* ReaderService.ReaderService;
        const saved = yield* events.listCards(threadId);
        expect(saved).toMatchObject([{ content }]);
        expect(card.structuredContent).toEqual({ cardId: saved[0]?.cardId });
      }).pipe(Effect.provide(makeReaderMcpLayer(root)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("validates exact, moved, changed, and lost anchors and rejects path traversal", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-mcp-" }),
        );
        yield* fs.makeDirectory(path.join(repoDir, "src"), { recursive: true });

        const exactSnippet = ["export function greet(name: string) {", "  return name;", "}"].join(
          "\n",
        );
        const exactHash = computeSnippetHash(normalizeSnippet(exactSnippet, "src/sample.ts"));

        const movedSnippet = [
          "export function compute(value: number) {",
          "  return value * 2;",
          "}",
        ].join("\n");
        const movedHash = computeSnippetHash(normalizeSnippet(movedSnippet, "src/sample.ts"));

        const oldChangedSnippet = [
          "export function renderBadge(label: string) {",
          "  return `[${label}]`;",
          "}",
        ].join("\n");
        const oldChangedHash = computeSnippetHash(
          normalizeSnippet(oldChangedSnippet, "src/sample.ts"),
        );

        const currentSource = [
          exactSnippet,
          "",
          "// inserted line 1",
          "// inserted line 2",
          movedSnippet,
          "",
          "export function renderBadge(label: string) {",
          "  return `(${label.trim()})`;",
          "}",
        ].join("\n");
        yield* fs.writeFileString(path.join(repoDir, "src/sample.ts"), currentSource);

        yield* Effect.gen(function* () {
          // Omit cwd to verify fallback to caller thread's workspace root.
          const checked = yield* callCheckAnchors({
            anchors: [
              {
                path: "src/sample.ts",
                startLine: 1,
                endLine: 3,
                snippetHash: exactHash,
                snippet: exactSnippet,
                sym: "greet",
              },
              {
                path: "src/sample.ts",
                startLine: 4,
                endLine: 6,
                snippetHash: movedHash,
                snippet: movedSnippet,
                sym: "compute",
              },
              {
                path: "src/sample.ts",
                startLine: 11,
                endLine: 13,
                snippetHash: oldChangedHash,
                snippet: oldChangedSnippet,
                sym: "renderBadge",
              },
              {
                path: "src/missing.ts",
                startLine: 1,
                endLine: 2,
              },
            ],
          });

          expect(checked.isError).not.toBe(true);
          const payload = checked.structuredContent as ReaderCheckAnchorsResult;
          expect(payload.results).toHaveLength(4);
          expect(payload.results[0]).toMatchObject({
            path: "src/sample.ts",
            status: "exact",
            resolvedPath: "src/sample.ts",
            resolvedRange: [1, 3],
            sym: "greet",
            nodeId: null,
          });
          expect(payload.results[1]).toMatchObject({
            path: "src/sample.ts",
            status: "moved",
            resolvedPath: "src/sample.ts",
            resolvedRange: [7, 9],
            sym: "compute",
          });
          expect(payload.results[2]).toMatchObject({
            path: "src/sample.ts",
            status: "changed",
            resolvedPath: "src/sample.ts",
            resolvedRange: [11, 13],
            sym: "renderBadge",
          });
          expect(payload.results[3]).toMatchObject({
            path: "src/missing.ts",
            status: "lost",
            resolvedRange: null,
          });
          expect(payload.results[0]).not.toHaveProperty("snippet");
          expect(payload.results[0]).not.toHaveProperty("fileContent");

          const traversal = yield* callCheckAnchors({
            anchors: [{ path: "../outside.txt", startLine: 1 }],
          });
          expect(declaredFailure(traversal)).toMatchObject({
            code: "invalid_request",
          });
        }).pipe(Effect.provide(makeReaderMcpLayer(repoDir)));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("registers nodeId and sym in Reader SQLite when register=true", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-reader-mcp-reg-" }),
        );
        yield* fs.makeDirectory(path.join(repoDir, "src"), { recursive: true });
        yield* fs.writeFileString(
          path.join(repoDir, "src/auth.ts"),
          ["export function verifyToken(token: string) {", "  return token.length > 0;", "}"].join(
            "\n",
          ),
        );

        yield* Effect.gen(function* () {
          const registered = yield* callCheckAnchors({
            register: true,
            anchors: [
              {
                path: "src/auth.ts",
                startLine: 1,
                endLine: 3,
                nodeId: "flow.auth#verify",
                linkIndex: 0,
              },
            ],
          });

          expect(registered.isError).not.toBe(true);
          const payload = registered.structuredContent as ReaderCheckAnchorsResult;
          expect(payload.results[0]).toMatchObject({
            path: "src/auth.ts",
            status: "exact",
            sym: "verifyToken",
            nodeId: "flow.auth#verify",
          });

          const readerService = yield* ReaderService.ReaderService;
          const stored = yield* readerService.getCodeRefs({ threadId });
          expect(stored.codeRefs).toHaveLength(1);
          expect(stored.codeRefs[0]).toMatchObject({
            path: "src/auth.ts",
            sym: "verifyToken",
            nodeId: "flow.auth#verify",
            linkIndex: 0,
          });

          const outsideRegister = yield* callCheckAnchors(
            {
              cwd: repoDir,
              register: true,
              anchors: [{ path: "src/auth.ts", startLine: 1, endLine: 3 }],
            },
            outsideClientScope,
          );
          expect(declaredFailure(outsideRegister)).toMatchObject({
            code: "thread_credential_required",
          });
        }).pipe(Effect.provide(makeReaderMcpLayer(repoDir)));
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect(
    "auto-approves reader_check_anchors in Antigravity and keeps it deferred behind tool_search",
    () =>
      Effect.gen(function* () {
        expect(T3_MCP_TOOL_NAMES.has("reader_check_anchors")).toBe(true);

        const request = (
          title: string,
          rawInput?: Record<string, unknown>,
        ): EffectAcpSchema.RequestPermissionRequest => ({
          sessionId: "session-reader",
          toolCall: { toolCallId: "call-reader", title, kind: "execute", rawInput },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
        });

        for (const runtimeMode of ["auto", "auto-accept-edits"] as const) {
          const policy = { runtimeMode, cwd: "/workspace" };
          expect(
            antigravityPermissionDisposition(
              policy,
              request("Run mcp_t3-code_reader_check_anchors?"),
            ),
          ).toBe("allow");
          expect(
            antigravityPermissionDisposition(
              policy,
              request("MCP Tool tool_call", {
                ServerName: "t3-code",
                ToolName: "tool_call",
                Arguments: { name: "reader_check_anchors", arguments: { anchors: [] } },
              }),
            ),
          ).toBe("allow");
        }

        const server = yield* McpServer.McpServer;
        const registered = server.tools.find(({ tool }) => tool.name === "reader_check_anchors");
        expect(registered).toBeDefined();
        expect(registered?.tool._meta?.["anthropic/alwaysLoad"]).toBeUndefined();

        const schemaBytes = new TextEncoder().encode(
          JSON.stringify(advertisedJsonSchema(ReaderCheckAnchorsTool)),
        ).byteLength;
        expect(schemaBytes).toBeLessThan(2_000);

        const exposure = McpToolExposure.make(
          () =>
            server.tools.map(({ tool }) => ({
              name: tool.name,
              description: tool.description ?? "",
              inputSchema: tool.inputSchema,
            })),
          () => Effect.void,
        );

        expect(exposure.isListed("session-1", "reader_check_anchors", "deferred")).toBe(false);
        expect(exposure.isListed("session-1", "reader_check_anchors", "deferred-proxy")).toBe(
          false,
        );

        const found = yield* exposure.search("session-1", "code anchors", {
          mode: "deferred-proxy",
        });
        expect(found.map((tool) => tool.name)).toContain("reader_check_anchors");
        expect(found[0]?.inputSchema).toBeDefined();
      }).pipe(Effect.provide(makeReaderMcpLayer(process.cwd()))),
  );
});
