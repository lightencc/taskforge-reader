// oxlint-disable effecttsgo/node-builtin-import -- Test fixtures write temporary legacy-encoded source files.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, test } from "vite-plus/test";
import { fallbackDeclaration, listFileDeclarations } from "./declarations.ts";
import { decodeSourceBytes, digest, inspectSourceOnDemand } from "./snapshot.ts";
import {
  buildStaticFallbackArticle,
  buildSymbolWikiPromptInput,
  decodeSymbolWikiArticle,
  type ResolvedSymbolContext,
} from "./symbolWikiArticle.ts";

test("decodes non-UTF-8 GB18030 / ISO-8859-1 C++ files and extracts qualified method declarations", async () => {
  const temp = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "reader-symwiki-test-")),
  );
  try {
    // Mix ASCII C++ source with non-UTF-8 GBK/ISO-8859-1 comment bytes (0xB2 0xE2 0xCA 0xD4 = "测试" in GBK)
    const before = Buffer.from("// ", "ascii");
    const gbkComment = Buffer.from([0xb2, 0xe2, 0xca, 0xd4]);
    const body = Buffer.from(
      [
        " slope calibration",
        "bool",
        "CheckDataInfo::CaliSlopeAndIntercept(std::list<SliceInfo*>& sliceInfoList)",
        "{",
        "    return true;",
        "}",
        "",
      ].join("\n"),
      "ascii",
    );
    const raw = Buffer.concat([before, gbkComment, body]);
    const decoded = decodeSourceBytes(raw);
    expect(decoded).not.toBeNull();
    expect(decoded?.utf8).toBe(false);
    expect(decoded?.text).toContain("CheckDataInfo::CaliSlopeAndIntercept");

    const filePath = "Features/CheckDataInfo.cpp";
    await NodeFSP.mkdir(NodePath.join(temp, "Features"), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(temp, filePath), raw);

    const inspected = await inspectSourceOnDemand(temp, filePath);
    expect(inspected).not.toBeNull();
    expect(inspected?.source.language).toBe("cpp");
    expect(inspected?.source.utf8TextHash).toBeDefined();

    const source = { ...inspected!.source, text: inspected!.text! };
    const decl = fallbackDeclaration(
      source,
      { path: filePath, line: 3, column: 16 },
      "CaliSlopeAndIntercept",
    );
    expect(decl).toBeDefined();
    expect(decl?.kind).toBe("method");
    expect(decl?.start).toBe(1);
    expect(decl?.end).toBe(6);
    expect(decl?.parameters).toBe("std::list<SliceInfo*>& sliceInfoList");
    expect(decl?.returns).toBe("bool");
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test("extracts Go function declarations with leading doc comments and sibling symbols", () => {
  const goCode = [
    "package main",
    "",
    "func listen(port int) (net.Listener, int, error) {",
    "    return nil, port, nil",
    "}",
    "",
    "// listenDaemon binds 127.0.0.1:port strictly.",
    "func listenDaemon(port int, retryFor time.Duration) (net.Listener, error) {",
    "    return nil, nil",
    "}",
  ].join("\n");
  const source = {
    path: "main.go",
    language: "go",
    hash: digest(goCode),
    fingerprint: "1",
    bytes: Buffer.byteLength(goCode),
    text: goCode,
  };
  const decl = fallbackDeclaration(source, { path: "main.go", line: 8, column: 6 }, "listenDaemon");
  expect(decl).toBeDefined();
  expect(decl?.kind).toBe("func");
  expect(decl?.start).toBe(7);
  expect(decl?.end).toBe(10);
  expect(decl?.parameters).toBe("port int, retryFor time.Duration");
  expect(decl?.returns).toBe("(net.Listener, error)");
  expect(decl?.code).toContain("// listenDaemon binds 127.0.0.1:port strictly.");

  const siblings = listFileDeclarations(source);
  expect(siblings.map((s) => ({ name: s.name, line: s.line }))).toEqual([
    { name: "listen", line: 3 },
    { name: "listenDaemon", line: 8 },
  ]);
});

test("decodes DeepWiki JSON output, verifies seeAlso coordinates, and supports static fallback", () => {
  const context: ResolvedSymbolContext = {
    symbolName: "listenDaemon",
    symbolKind: "func",
    language: "go",
    definitionPath: "main.go",
    definitionFileHash: "abc123",
    startLine: 223,
    endLine: 239,
    column: 6,
    code: "func listenDaemon(port int, retryFor time.Duration) (net.Listener, error) { return nil, nil }",
    signature: "func listenDaemon(port int, retryFor time.Duration) (net.Listener, error)",
    parameters: "port int, retryFor time.Duration",
    returns: "(net.Listener, error)",
    docComment: "listenDaemon binds 127.0.0.1:port strictly.",
    fileHeader: "package main",
    surroundingContext: "206: func listen(port int) (net.Listener, int, error) {}",
    siblings: [
      {
        name: "listen",
        kind: "func",
        line: 206,
        column: 6,
        endLine: 217,
        signature: "func listen(port int) (net.Listener, int, error)",
      },
    ],
    evidence: [],
  };

  const promptInput = buildSymbolWikiPromptInput(context, "zh");
  expect(promptInput.policy.changeRequestInstructions).toContain("Simplified Chinese");
  expect(promptInput.diffSummary).toContain("listen (line 206)");

  const rawJson = JSON.stringify({
    symbolKind: "func",
    summary:
      "listenDaemon is a Go function that binds a TCP listener to a specific localhost port.\n\nIt retries briefly on bind races.",
    params: [
      { name: "port", description: "The specific port number to bind to." },
      { name: "retryFor", description: "The duration to retry binding." },
    ],
    returns: [
      { type: "net.Listener", description: "The network listener if binding succeeds." },
      { type: "error", description: "An error if the port remains occupied." },
    ],
    sideEffects: "Binds to a network socket, sleeps for 150ms intervals during retries.",
    exampleUsages: {
      description: "Used during daemon initialization.",
      code: "listener, err := listenDaemon(8080, 2 * time.Second)",
    },
    notes: ["Unlike listen (defined at line 206), listenDaemon strictly enforces the port."],
    seeAlso: [
      {
        name: "listen",
        description: "The non-daemon counterpart function.",
      },
    ],
  });

  const article = decodeSymbolWikiArticle(
    rawJson,
    context,
    "gpt-5.4-mini",
    "2026-12-31T00:00:00.000Z",
  );
  expect(article.symbolName).toBe("listenDaemon");
  expect(article.params).toHaveLength(2);
  expect(article.returns).toHaveLength(2);
  expect(article.sideEffects).toContain("150ms");
  expect(article.seeAlso).toEqual([
    {
      name: "listen",
      description: "The non-daemon counterpart function.",
      path: "main.go",
      line: 206,
      column: 6,
    },
  ]);

  const fallback = buildStaticFallbackArticle(context, "offline", "2026-12-31T00:00:00.000Z");
  expect(fallback.degraded).toBe(true);
  expect(fallback.params.map((p) => p.name)).toEqual(["port", "retryFor"]);
  expect(fallback.seeAlso[0]?.name).toBe("listen");
});
