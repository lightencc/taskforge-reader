#!/usr/bin/env node
import * as NodeUtil from "node:util";
import { ReaderSqliteStore } from "./sqliteStore.ts";
import { ReaderWorkspace } from "./workspace.ts";
import { serveReaderStdio } from "./stdioServer.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    repo: { type: "string", default: process.cwd() },
    "reader-dir": { type: "string" },
    home: { type: "string" },
    "permission-mode": { type: "string", default: "read-only" },
    untrusted: { type: "boolean", default: false },
  },
});
const permissionMode = values["permission-mode"];
if (
  permissionMode !== "read-only" &&
  permissionMode !== "workspace-write" &&
  permissionMode !== "full-access"
)
  throw new Error("Invalid permission mode");
const workspace = new ReaderWorkspace(values.repo, values["reader-dir"]);
const store = new ReaderSqliteStore(values.home !== undefined ? { homeDir: values.home } : {});
try {
  await serveReaderStdio({ workspace, store, permissionMode, trustedRepo: !values.untrusted });
} finally {
  store.close();
}
