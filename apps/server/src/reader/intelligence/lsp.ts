// oxlint-disable effecttsgo/node-builtin-import -- The LSP adapter owns a native stdio process and a private source staging directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import ts from "typescript";
import { familyOf, isolationTool, type Family } from "./languages.ts";
import { toolEnvironment, type Source } from "./snapshot.ts";

type Position = { line: number; character: number };
type Location = {
  callStart?: Position;
  uri?: string;
  range?: { start: Position };
  selectionRange?: { start: Position };
  targetUri?: string;
  targetSelectionRange?: { start: Position };
  name?: string;
};
type Call = { from?: Location; to?: Location; fromRanges?: { start: Position }[] };
type Method = "definition" | "references" | "typeDefinition" | "incomingCalls" | "outgoingCalls";
const methods: readonly Method[] = [
  "definition",
  "references",
  "typeDefinition",
  "incomingCalls",
  "outgoingCalls",
];

interface Message {
  id?: number | string;
  method?: string;
  params?: {
    items?: unknown[];
    type?: number;
    message?: string;
    uri?: string;
    version?: number;
    diagnostics?: { severity?: number }[];
  };
  result?: unknown;
  error?: unknown;
}

const maxFrameBytes = 16 * 1024 * 1024;
const requestTimeoutMs = 12_000;
// Keep headroom for the TypeScript graph inside the existing 512 MiB heap.
const maxTsRootBytes = 16 * 1024 * 1024;

function lspText(source: Source & { text: string }) {
  // Keep UTF-16 positions while excluding type directives and host/dependency paths.
  const text = source.text.replace(/^\s*\/\/\/\s*<reference\b[^\r\n]*/gm, (line) =>
    line.replace(/[^\r\n]/g, " "),
  );
  const file = ts.createSourceFile(source.path, text, ts.ScriptTarget.Latest, true);
  const edits: { start: number; end: number }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) {
      const parent = node.parent;
      const moduleSpecifier =
        ((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
          parent.moduleSpecifier === node) ||
        ts.isExternalModuleReference(parent) ||
        (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
        (ts.isCallExpression(parent) &&
          parent.arguments[0] === node &&
          (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(parent.expression) && parent.expression.text === "require")));
      if (moduleSpecifier) {
        const resolved = NodePath.posix.normalize(
          NodePath.posix.join(NodePath.posix.dirname(source.path), node.text),
        );
        if (
          (!node.text.startsWith("./") && !node.text.startsWith("../")) ||
          node.text.includes("\\") ||
          node.text.includes(":") ||
          resolved === ".." ||
          resolved.startsWith("../")
        ) {
          edits.push({ start: node.getStart(file) + 1, end: node.getEnd() - 1 });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  let offset = 0;
  const segments = [];
  for (const { start, end } of edits) {
    segments.push(text.slice(offset, start), text.slice(start, end).replace(/[^\r\n]/g, "\0"));
    offset = end;
  }
  return segments.join("") + text.slice(offset);
}

export async function stageSources(
  sources: Iterable<Source & { text: string }>,
  signal: AbortSignal,
  family?: Family,
  entry?: string,
) {
  const root = await NodeFSP.mkdtemp(
    NodePath.join(await NodeFSP.realpath(NodeOS.tmpdir()), "reader-code-"),
  );
  const close = () => NodeFSP.rm(root, { recursive: true, force: true });
  try {
    const folder = family === "typescript" && entry ? NodePath.posix.dirname(entry) : undefined;
    const siblings: string[] = [];
    let total = 0;
    let local = 0;
    for (const source of sources) {
      signal.throwIfAborted();
      if (family && familyOf(source.language) !== family) continue;
      if (folder) {
        total += source.bytes;
        if (NodePath.posix.dirname(source.path) === folder) {
          local += source.bytes;
          siblings.push(source.path);
        }
      }
      const file = NodePath.join(root, source.path);
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
      await NodeFSP.writeFile(file, family === "typescript" ? lspText(source) : source.text, {
        mode: 0o600,
      });
    }
    // All indexed sources remain available for imports. Limit only the initial
    // program roots, and expose that boundary on every affected result.
    const project =
      folder && entry && total > maxTsRootBytes
        ? local > maxTsRootBytes
          ? { scope: entry, files: [entry] }
          : { scope: folder + "/*", files: siblings }
        : undefined;
    return { root, close, project };
  } catch (error) {
    await close();
    throw error;
  }
}

// Never expose the real project, host home, network, plugins or build manifests to native servers.
function isolatedLaunch(command: string, args: string[], root: string) {
  const tool = isolationTool();
  if (!tool) throw new Error("lsp-no-isolation");

  if (tool.endsWith("bwrap")) {
    const mounts = ["/usr", "/bin", "/lib", "/lib64", command].flatMap((dir) => [
      "--ro-bind-try",
      dir,
      dir,
    ]);
    return [
      tool,
      [
        "--unshare-all",
        "--die-with-parent",
        ...mounts,
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        "--bind",
        root,
        root,
        "--chdir",
        root,
        command,
        ...args,
      ],
    ] as const;
  }
  const paths = ["/System", "/usr", "/Library/Developer", "/dev", root]
    .map((dir) => "(subpath " + JSON.stringify(dir) + ")")
    .join(" ");
  const profile = `(version 1)(deny default)(import "dyld-support.sb")(allow process-exec process-fork sysctl-read)
    (allow file-read-metadata)(allow file-read-data file-map-executable ${paths} (literal ${JSON.stringify(command)}))
    (allow file-write* (subpath ${JSON.stringify(root)}) (literal "/dev/null"))`;
  return [tool, ["-p", profile, command, ...args]] as const;
}

class Connection {
  private child: NodeChildProcess.ChildProcessWithoutNullStreams;
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private nextId = 0;
  document: { uri: string; version: number; incomplete: boolean } | undefined;
  readonly disconnected = new AbortController();
  private pending = new Map<
    number,
    {
      resolve: (response: unknown) => void;
      reject: (error: Error) => void;
    }
  >();

  constructor(command: string, root: string, family: Family) {
    // Invoke a Node entry point so Windows does not need shell or .cmd execution.
    const configuredNode = process.env.T3_READER_NODE;
    const executable =
      configuredNode && NodePath.isAbsolute(configuredNode)
        ? configuredNode
        : /^node(?:\.exe)?$/i.test(NodePath.basename(process.execPath))
          ? process.execPath
          : "node";
    const flags =
      family === "python"
        ? ["--stdio"]
        : family === "cpp"
          ? ["--enable-config=0", "--background-index=0", "--clang-tidy=0", "--fallback-style=none"]
          : family === "java"
            ? ["-data", NodePath.join(root, ".jdt")]
            : family === "csharp"
              ? ["server", "--stdio"]
              : [];
    const [program, args] =
      family === "typescript"
        ? ([executable, [command, "--stdio"]] as const)
        : isolatedLaunch(command, flags, root);
    this.child = NodeChildProcess.spawn(program, args, {
      cwd: root,
      env: {
        ...toolEnvironment(root),
        ELECTRON_RUN_AS_NODE: "1",
        // A surviving tsserver can otherwise recreate the removed stage as it flushes its cache.
        ...(family === "typescript"
          ? { NODE_DISABLE_COMPILE_CACHE: "1" }
          : {
              PATH: [NodePath.dirname(command), "/usr/bin", "/bin"].join(NodePath.delimiter),
              TMPDIR: root,
              GOTOOLCHAIN: "local",
              GOPROXY: "off",
              GOSUMDB: "off",
              CGO_ENABLED: "0",
              GOENV: "off",
              CARGO_NET_OFFLINE: "true",
              DOTNET_CLI_TELEMETRY_OPTOUT: "1",
              DOTNET_NOLOGO: "1",
            }),
      },
      windowsHide: true,
    });
    this.child.on("error", this.close);
    this.child.on("exit", this.close);
    this.child.stdin.on("error", this.close);
    this.child.stderr.resume();
    this.child.stdout.on("data", (data: Buffer) => {
      try {
        this.receive(data);
      } catch {
        this.close();
      }
    });
  }

  private send(message: object) {
    if (this.disconnected.signal.aborted) throw new Error("lsp-closed");
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    this.child.stdin.write(
      Buffer.concat([Buffer.from("Content-Length: " + body.length + "\r\n\r\n"), body]),
    );
  }

  notify(method: string, params?: object) {
    this.send({ method, params });
  }

  private receive(data: Buffer) {
    this.buffer = Buffer.concat([this.buffer, data]);
    while (this.buffer.length) {
      if (this.buffer.length > maxFrameBytes + 4096) throw new Error("lsp-frame");
      const boundary = this.buffer.indexOf("\r\n\r\n");
      if (boundary < 0 && this.buffer.length <= 4096) return;
      const length = Number(
        /^Content-Length: (\d+)\r?$/im.exec(this.buffer.toString("ascii", 0, boundary))?.[1],
      );
      if (!Number.isSafeInteger(length) || length <= 0 || length > maxFrameBytes)
        throw new Error("lsp-frame");
      const start = boundary + 4;
      if (this.buffer.length < start + length) return;
      const message: Message = JSON.parse(this.buffer.toString("utf8", start, start + length));
      this.buffer = this.buffer.subarray(start + length);
      if (message.id === undefined) {
        const doc = this.document;
        const params = message.params;
        if (
          message.method === "textDocument/publishDiagnostics" &&
          doc &&
          params?.uri === doc.uri &&
          params.version === doc.version &&
          Array.isArray(params.diagnostics)
        )
          doc.incomplete = params.diagnostics.some((item) => item?.severity === 1);
        // typescript-language-server can outlive its worker and reply with null.
        if (
          message.method === "window/logMessage" &&
          message.params?.type === 1 &&
          /^\[lspserver\] \[tsclient\] \[tsserver\] Exited\./.test(message.params.message ?? "")
        )
          return this.close();
        continue;
      }
      if (message.method !== undefined) {
        if (message.method === "workspace/configuration") {
          this.send({
            id: message.id,
            result: Array.isArray(message.params?.items)
              ? message.params.items.map(() => null)
              : [],
          });
        } else {
          this.send({
            id: message.id,
            error: { code: -32601, message: "Unsupported client request" },
          });
        }
      } else if (typeof message.id === "number") {
        const request = this.pending.get(message.id);
        if (message.error === undefined) request?.resolve(message.result);
        else request?.reject(new Error("lsp-request"));
      }
    }
  }

  async request(method: string, params: object | undefined, signal: AbortSignal) {
    const id = ++this.nextId;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]);
    const abort = () => {
      try {
        this.notify("$/cancelRequest", { id });
      } catch {
        // Nothing remains to cancel once the process has closed.
      }
      this.close();
    };
    try {
      return await new Promise<unknown>((resolve, reject) => {
        deadline.throwIfAborted();
        this.pending.set(id, { resolve, reject });
        deadline.addEventListener("abort", abort, { once: true });
        this.send({ id, method, params });
      });
    } finally {
      deadline.removeEventListener("abort", abort);
      this.pending.delete(id);
    }
  }

  close = () => {
    if (this.disconnected.signal.aborted) return;
    this.disconnected.abort();
    for (const pending of this.pending.values()) pending.reject(new Error("lsp-unavailable"));
    this.pending.clear();
    this.child.kill("SIGKILL");
  };
}

export async function startLanguageServer(
  stage: Awaited<ReturnType<typeof stageSources>>,
  signal: AbortSignal,
  command: string,
  family: Family,
) {
  let connection: Connection;
  try {
    if (family === "go")
      await NodeFSP.writeFile(
        NodePath.join(stage.root, "go.mod"),
        "module reader.invalid/snapshot\n",
        { mode: 0o600 },
      );
    if (family === "typescript")
      await NodeFSP.writeFile(
        NodePath.join(stage.root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            allowJs: true,
            noEmit: true,
            noLib: true,
            types: [],
            skipLibCheck: true,
            // Resolve relative imports independently of any package.json above the stage.
            module: "ESNext",
            moduleResolution: "Bundler",
            jsx: "preserve",
          },
          typeAcquisition: { enable: false },
          ...(stage.project
            ? { files: stage.project.files }
            : {
                include: [
                  "**/*.ts",
                  "**/*.tsx",
                  "**/*.mts",
                  "**/*.cts",
                  "**/*.js",
                  "**/*.jsx",
                  "**/*.mjs",
                  "**/*.cjs",
                ],
              }),
        }),
        { mode: 0o600 },
      );
    connection = new Connection(
      family === "typescript" ? command : await NodeFSP.realpath(command),
      stage.root,
      family,
    );
  } catch (error) {
    await stage.close();
    throw error;
  }
  const rootUri = NodeURL.pathToFileURL(stage.root).href;
  try {
    const initialized = (await connection.request(
      "initialize",
      {
        processId: process.pid,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: "snapshot" }],
        capabilities: {
          general: { positionEncodings: ["utf-16"] },
          textDocument: { callHierarchy: { dynamicRegistration: false } },
        },
        initializationOptions:
          family === "typescript"
            ? {
                disableAutomaticTypingAcquisition: true,
                maxTsServerMemory: 512,
                // During project load the syntax server can return the import as a definition.
                tsserver: { useSyntaxServer: "never" },
              }
            : family === "rust"
              ? {
                  cargo: { buildScripts: { enable: false }, sysroot: null },
                  procMacro: { enable: false },
                  checkOnSave: false,
                }
              : family === "java"
                ? {
                    settings: {
                      java: {
                        autobuild: { enabled: false },
                        import: { gradle: { enabled: false }, maven: { enabled: false } },
                      },
                    },
                  }
                : {},
      },
      signal,
    )) as {
      capabilities?: Record<string, unknown>;
      serverInfo?: { name: string; version?: string };
    } | null;
    const capabilities = initialized?.capabilities;
    if (
      !capabilities ||
      (capabilities.positionEncoding && capabilities.positionEncoding !== "utf-16")
    )
      throw new Error("lsp-capabilities");
    connection.notify("initialized", {});
    const supported = methods.filter(
      (method) =>
        capabilities[method.endsWith("Calls") ? "callHierarchyProvider" : method + "Provider"],
    );
    if (!supported.length) throw new Error("lsp-capabilities");
    let version = 0;
    const navigate = async (
      method: Method,
      source: Source & { text: string },
      line: number,
      column: number,
      signal: AbortSignal,
      onIncomplete?: () => void,
    ) => {
      const uri = NodeURL.pathToFileURL(NodePath.join(stage.root, source.path)).href;
      const lines = source.text.split(/\r\n?|\n/);
      if (
        line < 1 ||
        line > lines.length ||
        column < 1 ||
        column > (lines[line - 1]?.length ?? 0) + 1
      )
        return;
      const document = { textDocument: { uri } };
      const position = { ...document, position: { line: line - 1, character: column - 1 } };
      // A late or unversioned close notification must not clear the next open's diagnostics.
      const analysis = {
        uri,
        version: family === "cpp" ? ++version : 1,
        incomplete: family === "cpp",
      };
      if (family === "cpp") connection.document = analysis;
      connection.notify("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: source.language,
          version: analysis.version,
          text: family === "typescript" ? lspText(source) : source.text,
        },
      });
      let values: Location[] = [];
      try {
        if (method === "incomingCalls" || method === "outgoingCalls") {
          const hierarchy = await connection.request(
            "textDocument/prepareCallHierarchy",
            position,
            signal,
          );
          for (const item of Array.isArray(hierarchy) ? hierarchy.slice(0, 3) : []) {
            const selected = (item as Location).selectionRange?.start;
            if (
              item.uri !== uri ||
              selected?.line !== line - 1 ||
              selected.character !== column - 1
            )
              continue;
            const calls = (await connection.request(
              "callHierarchy/" + method,
              { item },
              signal,
            )) as Call[] | null;
            for (const call of calls ?? []) {
              if (method === "outgoingCalls" && call.to) {
                const target = call.to.selectionRange
                  ? { ...call.to, range: call.to.selectionRange }
                  : call.to;
                const before = values.length;
                for (const range of call.fromRanges ?? []) {
                  const { line, character } = range.start;
                  if (
                    Number.isSafeInteger(line) &&
                    Number.isSafeInteger(character) &&
                    line >= 0 &&
                    line < lines.length &&
                    character >= 0 &&
                    character < lines[line]!.length
                  )
                    values.push({ ...target, callStart: range.start });
                }
                if (values.length === before) values.push(target);
              }
              if (method === "incomingCalls" && call.from) {
                for (const range of call.fromRanges ?? []) values.push({ ...call.from, range });
              }
            }
          }
        } else {
          const result = await connection.request(
            "textDocument/" + method,
            {
              ...position,
              ...(method === "references" ? { context: { includeDeclaration: false } } : {}),
            },
            signal,
          );
          values = (Array.isArray(result) ? result : result ? [result] : []) as Location[];
        }
      } finally {
        connection.document = undefined;
        try {
          connection.notify("textDocument/didClose", document);
        } catch {
          /* exited */
        }
      }
      if (analysis.incomplete) onIncomplete?.();
      return values.slice(0, 500).flatMap((location) => {
        const target = location.targetUri ?? location.uri;
        const start = (location.targetSelectionRange ?? location.range)?.start;
        if (
          !target?.startsWith("file:") ||
          !start ||
          !Number.isSafeInteger(start.line) ||
          !Number.isSafeInteger(start.character) ||
          start.line < 0 ||
          start.character < 0
        )
          return [];
        try {
          const path = NodePath.relative(stage.root, NodeURL.fileURLToPath(target));
          if (NodePath.isAbsolute(path) || path.split(NodePath.sep)[0] === "..") return [];
          return [
            {
              path: path.replaceAll("\\", "/"),
              line: start.line + 1,
              column: start.character + 1,
              name: location.name ?? "",
              ...(location.callStart
                ? {
                    callSite: {
                      path: source.path,
                      line: location.callStart.line + 1,
                      column: location.callStart.character + 1,
                    },
                  }
                : {}),
            },
          ];
        } catch {
          return [];
        }
      });
    };
    return {
      server: initialized?.serverInfo?.name ?? family,
      version: initialized?.serverInfo?.version ?? null,
      supported,
      scope: stage.project?.scope,
      disconnected: connection.disconnected.signal,
      navigate,
      close: async () => {
        try {
          await connection.request("shutdown", undefined, AbortSignal.timeout(500));
          connection.notify("exit");
        } catch {
          /* force cleanup below */
        }
        connection.close();
        await stage.close();
      },
    };
  } catch (error) {
    connection.close();
    await stage.close();
    throw error;
  }
}
