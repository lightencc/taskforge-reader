#!/usr/bin/env node
import * as NodeUtil from "node:util";
import { initReader } from "./store.ts";
import {
  analyzeRepository,
  compileMap,
  confirmNode,
  migrateReaderDir,
  reviewNode,
  validateRepository,
  wikiCheck,
} from "./workflow.ts";
export function runCli(argv: string[]) {
  const { values, positionals } = NodeUtil.parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      repo: { type: "string" },
      "reader-dir": { type: "string" },
      "read-only-repo": { type: "boolean" },
      json: { type: "boolean" },
      since: { type: "string" },
      "cargo-metadata": { type: "boolean" },
      node: { type: "string" },
      summary: { type: "string" },
      action: { type: "string" },
      "duration-ms": { type: "string" },
    },
  });
  const [command] = positionals;
  if (positionals.length !== 1) throw new Error("Expected one reader command");
  const options = {
    repoRoot: values.repo ?? process.cwd(),
    ...(values["reader-dir"] ? { readerDir: values["reader-dir"] } : {}),
    readOnlyRepo: values["read-only-repo"] ?? false,
  };
  let data: unknown,
    code = 0;
  switch (command) {
    case "init":
      data = initReader(options);
      break;
    case "analyze":
      data = analyzeRepository({
        ...options,
        cargoMetadata: values["cargo-metadata"] ?? false,
        ...(values.since ? { since: values.since } : {}),
        onProgress: (stage, percent) => process.stderr.write(stage + " " + percent + "%\n"),
      });
      break;
    case "check": {
      const validation = validateRepository(options);
      const drift = validation.ok ? analyzeRepository(options).drift : null;
      data = { validation, drift };
      code = validation.ok && !drift?.divergent.length ? 0 : 1;
      break;
    }
    case "validate": {
      const result = validateRepository(options);
      data = result;
      code = result.ok ? 0 : 1;
      break;
    }
    case "map":
      data = compileMap(options);
      break;
    case "wiki-check": {
      const result = wikiCheck(options);
      data = result;
      code = result.passed ? 0 : 1;
      break;
    }
    case "migrate":
      data = migrateReaderDir(options);
      break;
    case "confirm":
    case "review": {
      if (command === "review" && !values.node) {
        data = { queue: analyzeRepository(options).reviewQueue };
        break;
      }
      if (!values.node) throw new Error("Expected --node ID");
      const decision = {
        ...options,
        nodeId: values.node,
        ...(values.summary !== undefined ? { summary: values.summary } : {}),
        ...(values["duration-ms"] ? { durationMs: Number(values["duration-ms"]) } : {}),
      };
      if (command === "confirm") data = confirmNode(decision);
      else {
        const action = values.action;
        if (action !== "edit" && action !== "refresh" && action !== "dispute")
          throw new Error("Expected --action refresh, edit or dispute");
        data = reviewNode({ ...decision, action });
      }
      break;
    }
    default:
      throw new Error(
        "Commands: init, analyze, check, validate, map, wiki-check, migrate, confirm, review",
      );
  }
  process.stdout.write(
    (typeof data === "string" && !values.json
      ? data
      : JSON.stringify(data, null, values.json ? undefined : 2)) + "\n",
  );
  return code;
}
if (import.meta.main) {
  try {
    process.exitCode = runCli(process.argv.slice(2));
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
    process.exitCode = 1;
  }
}
