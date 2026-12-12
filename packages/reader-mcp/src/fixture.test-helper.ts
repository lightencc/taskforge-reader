/* oxlint-disable effecttsgo/node-builtin-import -- standalone Node MCP server without Effect runtime */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { ReaderSqliteStore } from "./sqliteStore.ts";
import { ReaderWorkspace } from "./workspace.ts";

export const page = {
  id: "guide",
  aliases: [],
  schemaVersion: 1,
  status: "draft",
  kind: "flow",
  title: "Flow",
  summary: "Overview",
  layer: "L3",
  anchors: [],
  refs: {},
  body: "内容",
  relevantFiles: ["index.ts"],
  provenance: { author: "ai", model: "test" },
};
function safeTempRoot() {
  const candidate = NodeOS.tmpdir();
  const live = NodePath.join(NodeOS.homedir(), ".t3", "userdata");
  const rel = NodePath.relative(live.toLowerCase(), NodePath.resolve(candidate).toLowerCase());
  const overlapsLive =
    !rel || (!rel.startsWith(".." + NodePath.sep) && rel !== ".." && !NodePath.isAbsolute(rel));
  return overlapsLive ? "/tmp" : candidate;
}

export function fixture() {
  const dir = NodeFS.mkdtempSync(NodePath.join(safeTempRoot(), "reader-mcp-"));
  const repo = NodePath.join(dir, "repo"),
    homeDir = NodePath.join(dir, "home"),
    readerDir = NodePath.join(repo, ".reader");
  NodeFS.mkdirSync(readerDir, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(repo, "index.ts"), "const value = 1;\n");
  const modelFile = NodePath.join(readerDir, "model.yaml");
  NodeFS.writeFileSync(
    modelFile,
    JSON.stringify({ ...page, status: "confirmed", id: "published" }),
  );
  const store = new ReaderSqliteStore({ homeDir });
  return {
    dir,
    repo,
    homeDir,
    readerDir,
    modelFile,
    store,
    ctx: {
      workspace: new ReaderWorkspace(repo),
      store,
      permissionMode: "workspace-write",
      trustedRepo: true,
    } as const,
    [Symbol.dispose]() {
      store.close();
      NodeFS.rmSync(dir, { recursive: true, force: true });
    },
  };
}
