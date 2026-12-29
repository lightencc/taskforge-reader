// oxlint-disable effecttsgo/node-builtin-import -- The LSP adapter owns a native stdio process and a private source staging directory.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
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
  error?: { code?: number; message?: string } | unknown;
}

const maxFrameBytes = 16 * 1024 * 1024;
const requestTimeoutMs = 12_000;
const initializeTimeoutMs = 20_000;
const warmupRetryDelayMs = 300;
const maxWarmupRetries = 25;
// Keep headroom for the TypeScript graph inside the existing 512 MiB heap.
const maxTsRootBytes = 16 * 1024 * 1024;

export interface StageManifest {
  path: string;
  text: string;
}

export function isFamilyManifest(file: string, family: Family): boolean {
  const base = NodePath.posix.basename(file);
  switch (family) {
    case "rust":
      return base === "Cargo.toml";
    case "go":
      return base === "go.mod" || base === "go.sum";
    case "python":
      return base === "pyrightconfig.json" || base === "pyproject.toml";
    case "java":
      return base === "pom.xml" || base === "build.gradle" || base === "build.gradle.kts";
    case "csharp":
      return base.endsWith(".csproj") || base.endsWith(".sln") || base === "Directory.Build.props";
    case "cpp":
      return base === "compile_commands.json" || base === "compile_flags.txt";
    case "typescript":
      // TypeScript uses a synthetic tsconfig.json and must never stage package.json.
      return false;
  }
}

function safeStagePath(file: string): boolean {
  return (
    file.length > 0 &&
    file.length <= 1024 &&
    !NodePath.posix.isAbsolute(file) &&
    !/[\\:\u0000-\u001f\ufffd]/.test(file) &&
    file.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function inferJavaSourceRoot(file: string, text: string): string {
  const dir = NodePath.posix.dirname(file);
  const pkgMatch = /^\s*package\s+([A-Za-z_][\w.]*)\s*;/m.exec(text);
  if (!pkgMatch) return dir === "." ? "" : dir;
  const pkgSuffix = pkgMatch[1]!.replaceAll(".", "/");
  if (dir === pkgSuffix) return "";
  if (dir.endsWith("/" + pkgSuffix)) return dir.slice(0, -(pkgSuffix.length + 1));
  return dir === "." ? "" : dir;
}

function minimalJavaSourceRoots(roots: Iterable<string>): string[] {
  const unique = [...new Set(roots)].sort((a, b) => a.length - b.length || a.localeCompare(b));
  const kept: string[] = [];
  for (const candidate of unique) {
    if (kept.some((existing) => existing === "" || candidate.startsWith(existing + "/"))) continue;
    kept.push(candidate);
  }
  return kept.length ? kept : [""];
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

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
  manifests?: Iterable<StageManifest>,
) {
  const base = await NodeFSP.mkdtemp(
    NodePath.join(await NodeFSP.realpath(NodeOS.tmpdir()), "reader-code-"),
  );
  const root = NodePath.join(base, "workspace");
  const scratch = NodePath.join(base, "runtime");
  const close = () => NodeFSP.rm(base, { recursive: true, force: true });
  try {
    await Promise.all([
      NodeFSP.mkdir(root, { mode: 0o700 }),
      NodeFSP.mkdir(scratch, { mode: 0o700 }),
    ]);
    const folder = family === "typescript" && entry ? NodePath.posix.dirname(entry) : undefined;
    const siblings: string[] = [];
    const stagedManifests = new Set<string>();
    const javaSourceRoots = new Set<string>();
    let total = 0;
    let local = 0;
    for (const source of sources) {
      signal.throwIfAborted();
      const manifestMatch = Boolean(family && isFamilyManifest(source.path, family));
      if (family && familyOf(source.language) !== family && !manifestMatch) continue;
      if (!safeStagePath(source.path)) continue;
      if (folder && !manifestMatch) {
        total += source.bytes;
        if (NodePath.posix.dirname(source.path) === folder) {
          local += source.bytes;
          siblings.push(source.path);
        }
      }
      const file = NodePath.join(root, source.path);
      await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
      await NodeFSP.writeFile(
        file,
        family === "typescript" && !manifestMatch ? lspText(source) : source.text,
        { mode: 0o600 },
      );
      if (manifestMatch) stagedManifests.add(source.path);
      else if (family === "java" && source.path.endsWith(".java"))
        javaSourceRoots.add(inferJavaSourceRoot(source.path, source.text));
    }
    if (family && manifests) {
      for (const manifest of manifests) {
        signal.throwIfAborted();
        if (!safeStagePath(manifest.path) || !isFamilyManifest(manifest.path, family)) continue;
        const file = NodePath.join(root, manifest.path);
        await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
        await NodeFSP.writeFile(file, manifest.text, { mode: 0o600 });
        stagedManifests.add(manifest.path);
      }
    }
    // All indexed sources remain available for imports. Limit only the initial
    // program roots, and expose that boundary on every affected result.
    const project =
      folder && entry && total > maxTsRootBytes
        ? local > maxTsRootBytes
          ? { scope: entry, files: [entry] }
          : { scope: folder + "/*", files: siblings }
        : undefined;
    return {
      root,
      scratch,
      close,
      project,
      manifests: [...stagedManifests],
      ...(family === "java" ? { javaSourceRoots: minimalJavaSourceRoots(javaSourceRoots) } : {}),
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function isSafeReadRoot(dir: string): boolean {
  const normalized = NodePath.resolve(dir);
  const home = NodePath.resolve(NodeOS.homedir());
  const forbidden = new Set([
    "/",
    "/Users",
    "/home",
    "/tmp",
    "/private/tmp",
    "/var",
    "/private/var",
    "/opt",
    "/Library",
    "/etc",
    "/private/etc",
    home,
    NodePath.join(home, ".local"),
    NodePath.join(home, ".homebrew"),
    NodePath.join(home, ".cargo"),
    NodePath.join(home, ".rustup"),
    "/opt/homebrew",
    "/usr/local",
  ]);
  if (forbidden.has(normalized)) return false;
  const relToHome = NodePath.relative(normalized, home);
  if (!relToHome || (!relToHome.startsWith("..") && !NodePath.isAbsolute(relToHome))) return false;
  return true;
}

function realpathIfExists(target: string): string | undefined {
  if (!NodePath.isAbsolute(target)) return undefined;
  try {
    return NodeFS.realpathSync(target);
  } catch {
    return undefined;
  }
}

function isExecutableFile(target: string): boolean {
  try {
    if (!NodeFS.statSync(target).isFile()) return false;
    NodeFS.accessSync(target, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutableEntryInHostPath(
  name: string,
  hostEnv: NodeJS.ProcessEnv,
  extraDirs: readonly string[] = [],
): { path: string; real: string } | undefined {
  const dirs = [
    ...extraDirs,
    ...(hostEnv.PATH?.split(NodePath.delimiter).filter(
      (dir) => NodePath.isAbsolute(dir) && !dir.includes("node_modules"),
    ) ?? []),
  ];
  for (const dir of dirs) {
    const candidate = NodePath.join(dir, name);
    if (isExecutableFile(candidate)) {
      const real = realpathIfExists(candidate);
      if (real) return { path: candidate, real };
    }
  }
  return undefined;
}

function findExecutableInHostPath(
  name: string,
  hostEnv: NodeJS.ProcessEnv,
  extraDirs: readonly string[] = [],
): string | undefined {
  return findExecutableEntryInHostPath(name, hostEnv, extraDirs)?.real;
}

function toolchainRootForExecutable(realExe: string): string | undefined {
  const binDir = NodePath.dirname(realExe);
  if (NodePath.basename(binDir) === "bin") {
    const parent = NodePath.dirname(binDir);
    if (isSafeReadRoot(parent)) return parent;
  }
  return isSafeReadRoot(binDir) ? binDir : undefined;
}

function resolveRustSysroot(hostEnv: NodeJS.ProcessEnv): string | undefined {
  const rustc = findExecutableEntryInHostPath("rustc", hostEnv);
  if (!rustc) return undefined;
  if (NodePath.basename(rustc.real) !== "rustup") return toolchainRootForExecutable(rustc.real);
  try {
    // Invoke the `rustc` shim path (not its `rustup` realpath) so rustup dispatches to rustc.
    const sysroot = NodeChildProcess.execFileSync(rustc.path, ["--print", "sysroot"], {
      encoding: "utf8",
      timeout: 3_000,
      stdio: ["ignore", "pipe", "ignore"],
      env: hostEnv,
    }).trim();
    const real = realpathIfExists(sysroot);
    return real && isSafeReadRoot(real) ? real : undefined;
  } catch {
    return undefined;
  }
}

export interface LspLaunchSpec {
  flags: string[];
  readDirs: string[];
  env: NodeJS.ProcessEnv;
}

export function resolveLspLaunchSpec(
  command: string,
  root: string,
  scratch: string,
  family: Family,
  hostEnv: NodeJS.ProcessEnv = process.env,
): LspLaunchSpec {
  const flags =
    family === "python"
      ? ["--stdio"]
      : family === "cpp"
        ? ["--enable-config=0", "--background-index=0", "--clang-tidy=0", "--fallback-style=none"]
        : family === "java"
          ? ["-data", NodePath.join(scratch, "jdt")]
          : [];

  const readDirSet = new Set<string>();
  const pathDirs: string[] = [];
  const addReadDir = (dir: string | undefined) => {
    if (!dir) return;
    const real = realpathIfExists(dir);
    if (real && isSafeReadRoot(real)) readDirSet.add(real);
  };
  const addPathDir = (dir: string | undefined) => {
    if (!dir || pathDirs.includes(dir)) return;
    pathDirs.push(dir);
  };

  // Allow the server's own installation directory (e.g. pyright dist/, csharp-ls .store/, jdtls bin/ + parent).
  const cmdDir = NodePath.dirname(command);
  addReadDir(cmdDir);
  if (family === "java" && NodePath.basename(cmdDir) === "bin") {
    addReadDir(NodePath.dirname(cmdDir));
  }

  const extraEnv: NodeJS.ProcessEnv = {};

  if (family === "python") {
    const configuredNode = hostEnv.T3_READER_NODE;
    const rawNode =
      configuredNode && NodePath.isAbsolute(configuredNode)
        ? realpathIfExists(configuredNode)
        : /^node(?:\.exe)?$/i.test(NodePath.basename(process.execPath))
          ? realpathIfExists(process.execPath)
          : findExecutableInHostPath("node", hostEnv);
    if (rawNode) {
      addReadDir(toolchainRootForExecutable(rawNode));
      addPathDir(NodePath.dirname(rawNode));
    }
  } else if (family === "go") {
    const goRootCandidate = hostEnv.GOROOT ? NodePath.join(hostEnv.GOROOT, "bin") : undefined;
    const realGo = findExecutableInHostPath(
      "go",
      hostEnv,
      goRootCandidate ? [goRootCandidate] : [],
    );
    if (realGo) {
      const goRoot = toolchainRootForExecutable(realGo);
      addReadDir(goRoot);
      addPathDir(NodePath.dirname(realGo));
      if (goRoot) extraEnv.GOROOT = goRoot;
    }
    extraEnv.GOCACHE = NodePath.join(scratch, "gocache");
    extraEnv.GOPATH = NodePath.join(scratch, "gopath");
    extraEnv.GOMODCACHE = NodePath.join(scratch, "gomodcache");
  } else if (family === "java") {
    const javaHomeFromEnv = hostEnv.JAVA_HOME ? realpathIfExists(hostEnv.JAVA_HOME) : undefined;
    const javaFromEnv =
      javaHomeFromEnv && isExecutableFile(NodePath.join(javaHomeFromEnv, "bin", "java"))
        ? javaHomeFromEnv
        : undefined;
    const realJava = javaFromEnv
      ? NodePath.join(javaFromEnv, "bin", "java")
      : findExecutableInHostPath("java", hostEnv);
    const javaHome = javaFromEnv ?? (realJava ? toolchainRootForExecutable(realJava) : undefined);
    if (javaHome) {
      addReadDir(javaHome);
      extraEnv.JAVA_HOME = javaHome;
      addPathDir(NodePath.join(javaHome, "bin"));
    }
    // Prefer system /usr/bin/python3 on macOS for jdtls launcher so it does not pull non-system dylibs.
    if (isExecutableFile("/usr/bin/python3")) {
      addPathDir("/usr/bin");
      addPathDir("/bin");
    } else {
      const realPython = findExecutableInHostPath("python3", hostEnv);
      if (realPython) {
        addReadDir(toolchainRootForExecutable(realPython));
        addPathDir(NodePath.dirname(realPython));
      }
    }
  } else if (family === "csharp") {
    const dotnetFromEnv = hostEnv.DOTNET_ROOT ? realpathIfExists(hostEnv.DOTNET_ROOT) : undefined;
    let dotnetRoot =
      dotnetFromEnv &&
      (isExecutableFile(NodePath.join(dotnetFromEnv, "dotnet")) ||
        NodeFS.existsSync(NodePath.join(dotnetFromEnv, "host", "fxr")))
        ? dotnetFromEnv
        : undefined;
    if (!dotnetRoot) {
      const realDotnet = findExecutableInHostPath("dotnet", hostEnv);
      if (realDotnet) {
        const dir = NodePath.dirname(realDotnet);
        dotnetRoot =
          NodePath.basename(dir) === "bin" &&
          NodeFS.existsSync(NodePath.join(NodePath.dirname(dir), "host", "fxr"))
            ? NodePath.dirname(dir)
            : dir;
      }
    }
    if (dotnetRoot && isSafeReadRoot(dotnetRoot)) {
      addReadDir(dotnetRoot);
      extraEnv.DOTNET_ROOT = dotnetRoot;
      addPathDir(dotnetRoot);
    }
    extraEnv.DOTNET_CLI_HOME = scratch;
    extraEnv.DOTNET_EnableDiagnostics = "0";
    extraEnv.NUGET_PACKAGES = NodePath.join(scratch, "nuget");
  } else if (family === "rust") {
    const sysroot = resolveRustSysroot(hostEnv);
    if (sysroot) {
      addReadDir(sysroot);
      const binDir = NodePath.join(sysroot, "bin");
      addPathDir(binDir);
      const rustcBin = NodePath.join(binDir, "rustc");
      const cargoBin = NodePath.join(binDir, "cargo");
      if (isExecutableFile(rustcBin)) extraEnv.RUSTC = rustcBin;
      if (isExecutableFile(cargoBin)) extraEnv.CARGO = cargoBin;
    }
    extraEnv.CARGO_HOME = NodePath.join(scratch, "cargo");
  }

  addPathDir(cmdDir);
  addPathDir("/usr/bin");
  addPathDir("/bin");

  const env: NodeJS.ProcessEnv = {
    ...toolEnvironment(scratch),
    ELECTRON_RUN_AS_NODE: "1",
    PATH: pathDirs.join(NodePath.delimiter),
    TMPDIR: scratch,
    GOTOOLCHAIN: "local",
    GOPROXY: "off",
    GOSUMDB: "off",
    CGO_ENABLED: "0",
    GOENV: "off",
    CARGO_NET_OFFLINE: "true",
    DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    DOTNET_NOLOGO: "1",
    ...extraEnv,
  };

  return { flags, readDirs: [...readDirSet], env };
}

// Never expose the real project, host home, network, or write access outside the private stage.
export function isolatedLaunch(
  command: string,
  args: string[],
  root: string,
  scratch: string = root,
  readDirs: readonly string[] = [],
) {
  const tool = isolationTool();
  if (!tool) throw new Error("lsp-no-isolation");

  if (tool.endsWith("bwrap")) {
    const roMounts = [...new Set(["/usr", "/bin", "/lib", "/lib64", ...readDirs, command])].flatMap(
      (dir) => ["--ro-bind-try", dir, dir],
    );
    const rwMounts = [...new Set([root, scratch])].flatMap((dir) => ["--bind", dir, dir]);
    return [
      tool,
      [
        "--unshare-all",
        "--die-with-parent",
        ...roMounts,
        "--proc",
        "/proc",
        "--dev",
        "/dev",
        ...rwMounts,
        "--chdir",
        root,
        command,
        ...args,
      ],
    ] as const;
  }
  const readable = [
    ...new Set([
      "/System",
      "/usr",
      "/Library/Developer",
      "/dev",
      "/private/etc/ssl",
      root,
      scratch,
      ...readDirs,
    ]),
  ]
    .map((dir) => "(subpath " + JSON.stringify(dir) + ")")
    .join(" ");
  const writable = [...new Set([root, scratch])]
    .map((dir) => "(subpath " + JSON.stringify(dir) + ")")
    .join(" ");
  const profile = `(version 1)(deny default)(import "dyld-support.sb")(allow process-exec process-fork sysctl-read)
    (allow file-read-metadata)(allow file-read-data file-map-executable ${readable} (literal ${JSON.stringify(command)}))
    (allow file-write* ${writable} (literal "/dev/null"))`;
  return [tool, ["-p", profile, command, ...args]] as const;
}

class Connection {
  private child: NodeChildProcess.ChildProcessWithoutNullStreams;
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private nextId = 0;
  private readonly rootUri: string;
  private readonly detachedGroup: boolean;
  document: { uri: string; version: number; incomplete: boolean } | undefined;
  readonly disconnected = new AbortController();
  private pending = new Map<
    number,
    {
      resolve: (response: unknown) => void;
      reject: (error: Error) => void;
    }
  >();

  constructor(command: string, root: string, scratch: string, family: Family) {
    this.rootUri = NodeURL.pathToFileURL(root).href;
    // Invoke a Node entry point so Windows does not need shell or .cmd execution.
    const configuredNode = process.env.T3_READER_NODE;
    const executable =
      configuredNode && NodePath.isAbsolute(configuredNode)
        ? configuredNode
        : /^node(?:\.exe)?$/i.test(NodePath.basename(process.execPath))
          ? process.execPath
          : "node";
    const launch =
      family === "typescript"
        ? undefined
        : resolveLspLaunchSpec(command, root, scratch, family, process.env);
    const [program, args] =
      family === "typescript"
        ? ([executable, [command, "--stdio"]] as const)
        : isolatedLaunch(command, launch!.flags, root, scratch, launch!.readDirs);
    // Native servers only launch via POSIX isolation tools (sandbox-exec / bwrap).
    this.detachedGroup = family !== "typescript";
    this.child = NodeChildProcess.spawn(program, args, {
      cwd: root,
      detached: this.detachedGroup,
      env:
        family === "typescript"
          ? {
              ...toolEnvironment(root),
              ELECTRON_RUN_AS_NODE: "1",
              // A surviving tsserver can otherwise recreate the removed stage as it flushes its cache.
              NODE_DISABLE_COMPILE_CACHE: "1",
            }
          : launch!.env,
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
        } else if (message.method === "workspace/workspaceFolders") {
          this.send({
            id: message.id,
            result: [{ uri: this.rootUri, name: "snapshot" }],
          });
        } else if (
          message.method === "client/registerCapability" ||
          message.method === "window/workDoneProgress/create"
        ) {
          this.send({ id: message.id, result: null });
        } else {
          this.send({
            id: message.id,
            error: { code: -32601, message: "Unsupported client request" },
          });
        }
      } else if (typeof message.id === "number") {
        const request = this.pending.get(message.id);
        if (message.error === undefined) request?.resolve(message.result);
        else {
          const code =
            typeof message.error === "object" && message.error !== null && "code" in message.error
              ? (message.error as { code?: unknown }).code
              : undefined;
          request?.reject(new Error(code === -32801 ? "lsp-content-modified" : "lsp-request"));
        }
      }
    }
  }

  async request(
    method: string,
    params: object | undefined,
    signal: AbortSignal,
    timeoutMs = requestTimeoutMs,
  ) {
    const id = ++this.nextId;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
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
    if (this.detachedGroup && this.child.pid) {
      try {
        process.kill(-this.child.pid, "SIGKILL");
      } catch {
        /* already exited */
      }
    }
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
  const scratch = stage.scratch ?? stage.root;
  try {
    if (family === "go") {
      await NodeFSP.writeFile(
        NodePath.join(stage.root, "go.mod"),
        "module reader.invalid/snapshot\n",
        { mode: 0o600, flag: "wx" },
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    }
    if (family === "java") {
      const sourceEntries = (stage.javaSourceRoots ?? [""])
        .map((dir) => `  <classpathentry kind="src" path="${escapeXmlAttr(dir)}"/>`)
        .join("\n");
      await NodeFSP.writeFile(
        NodePath.join(stage.root, ".project"),
        `<?xml version="1.0" encoding="UTF-8"?>\n<projectDescription>\n  <name>snapshot</name>\n  <buildSpec>\n    <buildCommand><name>org.eclipse.jdt.core.javabuilder</name></buildCommand>\n  </buildSpec>\n  <natures>\n    <nature>org.eclipse.jdt.core.javanature</nature>\n  </natures>\n</projectDescription>\n`,
        { mode: 0o600, flag: "wx" },
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      await NodeFSP.writeFile(
        NodePath.join(stage.root, ".classpath"),
        `<?xml version="1.0" encoding="UTF-8"?>\n<classpath>\n${sourceEntries}\n  <classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER"/>\n  <classpathentry kind="output" path=".jdt-bin"/>\n</classpath>\n`,
        { mode: 0o600, flag: "wx" },
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    }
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
      scratch,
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
      initializeTimeoutMs,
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
    let warmed = family === "typescript";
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
      const queryOnce = async () => {
        const hits: Location[] = [];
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
                const before = hits.length;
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
                    hits.push({ ...target, callStart: range.start });
                }
                if (hits.length === before) hits.push(target);
              }
              if (method === "incomingCalls" && call.from) {
                for (const range of call.fromRanges ?? []) hits.push({ ...call.from, range });
              }
            }
          }
          return hits;
        }
        const result = await connection.request(
          "textDocument/" + method,
          {
            ...position,
            ...(method === "references" ? { context: { includeDeclaration: false } } : {}),
          },
          signal,
        );
        return (Array.isArray(result) ? result : result ? [result] : []) as Location[];
      };
      let values: Location[] = [];
      const tryQueryOnce = async () => {
        for (let retries = 0; ; retries++) {
          try {
            return await queryOnce();
          } catch (error) {
            if (
              !(error instanceof Error) ||
              error.message !== "lsp-content-modified" ||
              retries >= 5 ||
              signal.aborted ||
              connection.disconnected.signal.aborted
            )
              throw error;
            await NodeTimersPromises.setTimeout(warmupRetryDelayMs, undefined, {
              signal: AbortSignal.any([signal, connection.disconnected.signal]),
            }).catch(() => {});
          }
        }
      };
      try {
        values = await tryQueryOnce();
        // Native servers (rust-analyzer, jdtls, csharp-ls, etc.) load project metadata asynchronously
        // after `initialized`. Poll briefly on the first cold query until workspace indexing completes.
        if (!warmed) {
          for (
            let attempt = 0;
            values.length === 0 &&
            attempt < maxWarmupRetries &&
            !signal.aborted &&
            !connection.disconnected.signal.aborted;
            attempt++
          ) {
            await NodeTimersPromises.setTimeout(warmupRetryDelayMs, undefined, {
              signal: AbortSignal.any([signal, connection.disconnected.signal]),
            }).catch(() => {});
            if (signal.aborted || connection.disconnected.signal.aborted) break;
            values = await tryQueryOnce();
          }
          warmed = true;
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
