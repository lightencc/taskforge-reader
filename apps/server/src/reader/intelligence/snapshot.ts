// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- The snapshot needs native file handles, no-follow opens and Git’s bounded stdout.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const maxFileBytes = 256 * 1024;
const maxFiles = 10_000;
const maxBytes = 128 * 1024 * 1024;
const languages = new Map(
  Object.entries({
    ts: "typescript",
    tsx: "typescriptreact",
    mts: "typescript",
    cts: "typescript",
    js: "javascript",
    jsx: "javascriptreact",
    mjs: "javascript",
    cjs: "javascript",
    py: "python",
    go: "go",
    rs: "rust",
    java: "java",
    kt: "kotlin",
    swift: "swift",
    cs: "csharp",
    c: "c",
    h: "c",
    cpp: "cpp",
    hpp: "cpp",
    cc: "cpp",
    cxx: "cpp",
    hxx: "cpp",
    hh: "cpp",
    rb: "ruby",
    php: "php",
    lua: "lua",
    sh: "shell",
    ps1: "powershell",
    sql: "sql",
    vue: "vue",
    svelte: "svelte",
  }),
);
const excluded =
  /(?:^|\/)(?:\.[^/]+|node_modules|vendor|dist|target|coverage|secrets?|credentials?|__pycache__)(?:\/|$)|(?:^|[./_-])(?:secrets?|credentials?|private[_-]?key|id_rsa|id_ed25519)(?:[./_-]|$)/i;
function allowedSourcePath(file: string) {
  return (
    file.length <= 1024 &&
    !excluded.test(file) &&
    !/[\\:\u0000-\u001f\ufffd]/.test(file) &&
    file.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

const buildFiles =
  /^(?:package\.json|(?:ts|js)config(?:\.[\w-]+)?\.json|Cargo\.toml|go\.mod|pyrightconfig\.json|pyproject\.toml|pom\.xml|build\.gradle(?:\.kts)?|Makefile|compile_commands\.json|compile_flags\.txt|CMakeLists\.txt|[^/]+\.csproj|Package\.swift)$/;

export const languageOf = (file: string) =>
  languages.get(NodePath.extname(file).slice(1).toLowerCase());
export const isTypeScriptFamily = (language: string) =>
  /^(?:java|type)script(?:react)?$/.test(language);
export const digest = (value: string | Buffer) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

export function toolEnvironment(directory?: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    ...(directory ? { HOME: directory, USERPROFILE: directory, XDG_CONFIG_HOME: directory } : {}),
  };
}

async function git(root: string, args: readonly string[], signal: AbortSignal) {
  const { stdout } = await exec(
    "git",
    ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", root, ...args],
    {
      signal,
      maxBuffer: 32 * 1024 * 1024,
      timeout: 10_000,
      windowsHide: true,
      env: {
        ...toolEnvironment(),
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_LITERAL_PATHSPECS: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      },
    },
  );
  return stdout;
}

// Compare the indexed bytes with the commit, not the staging area. A newly added
// file has no entry in that tree. TextDecoder strips a leading UTF-8 BOM.
export async function revisionLookup(
  root: string,
  commit: string,
  paths: readonly string[],
  signal: AbortSignal,
) {
  const tree = await git(root, ["ls-tree", "-z", commit, "--", ...new Set(paths)], signal);
  const entries = new Set(tree.split("\0"));
  return (source: Source & { text: string }) => {
    const text =
      Buffer.byteLength(source.text) === source.bytes ? source.text : "\uFEFF" + source.text;
    const blob = NodeCrypto.createHash(commit.length === 64 ? "sha256" : "sha1")
      .update("blob " + source.bytes + "\0")
      .update(text)
      .digest("hex");
    const entry = " blob " + blob + "\t" + source.path;
    return entries.has("100644" + entry) || entries.has("100755" + entry)
      ? null
      : "sha256:" + source.hash;
  };
}

function interleave(groups: string[][]) {
  const ordered: string[] = [];
  let active = groups;
  for (let index = 0; active.length; index++) {
    active = active.filter((group) => {
      ordered.push(group[index]!);
      return index + 1 < group.length;
    });
  }
  return ordered;
}

export const isTestLikePath = (file: string) =>
  /(?:^|\/)(?:__tests__|__fixtures__|__mocks__|__snapshots__|tests?|specs?|fixtures?|testdata|e2e|androidTest|iosTest|[A-Za-z0-9_-]*(?:UITests|Tests))(?:\/|$)|(?:^|\/)test_|[._-](?:test|tests|spec|specs|etest|golden|mock|fixture)\.|(?:Test|Tests|Spec|Specs)\.(?:kt|java|swift|cs|rb|py)$/i.test(
    file,
  );

function interleaveByLanguageAndDir(paths: string[]) {
  const grouped = Map.groupBy(paths, (file) => languageOf(file)!);
  const languages = [];
  for (const [, files] of grouped) {
    const directories = Map.groupBy(files, (file) =>
      file.includes("/") ? file.split("/", 1)[0]! : "",
    );
    languages.push(interleave([...directories.values()]));
  }
  return interleave(languages);
}

export function selectSources(paths: string[]) {
  const supported = paths.filter((file) => languageOf(file));
  const counts = new Map<string, number>();
  const production: string[] = [];
  const tests: string[] = [];
  for (const file of supported) {
    const lang = languageOf(file)!;
    counts.set(lang, (counts.get(lang) ?? 0) + 1);
    if (isTestLikePath(file)) tests.push(file);
    else production.push(file);
  }
  const all = [...interleaveByLanguageAndDir(production), ...interleaveByLanguageAndDir(tests)];
  return {
    files: all.slice(0, maxFiles),
    candidates: all.length,
    counts,
    capped: all.length > maxFiles,
  };
}

export async function inventory(root: string, signal: AbortSignal, selected?: readonly string[]) {
  const top = (await git(root, ["rev-parse", "--show-toplevel"], signal)).trimEnd();
  const scope = NodePath.relative(await NodeFSP.realpath(top), root);
  if (NodePath.isAbsolute(scope) || scope.split(NodePath.sep)[0] === "..")
    throw new Error("not-repository-root");
  const pathspec = selected?.length ? ["--", ...new Set(selected)] : [];
  const [head, manifest, ignored] = await Promise.all([
    git(root, ["rev-parse", "--verify", "HEAD"], signal),
    selected?.length === 0
      ? ""
      : git(root, ["ls-files", "--cached", "--stage", "-z", ...pathspec], signal),
    selected?.length === 0
      ? ""
      : git(
          root,
          ["ls-files", "--cached", "--ignored", "--exclude-standard", "-z", ...pathspec],
          signal,
        ),
  ]);
  return parseListing(head.trim(), manifest, ignored);
}

// Only a regular, unsplit repository index is a complete membership stamp. Re-evaluate
// Git's effective exclusions even then: .gitignore and info/exclude can change independently.
export async function symbolMembership(root: string, signal: AbortSignal, previous?: string) {
  const [metadata, ignored] = await Promise.all([
    git(
      root,
      [
        "rev-parse",
        "--show-toplevel",
        "--git-path",
        "index",
        "--shared-index-path",
        "--verify",
        "HEAD",
      ],
      signal,
    ),
    git(root, ["ls-files", "--cached", "--ignored", "--exclude-standard", "-z"], signal),
  ]);
  const parts = metadata.trimEnd().split("\n");
  const [top, index] = parts;
  const commit = parts.at(-1)!;
  if (!top || !index || !/^[a-f0-9]{40,64}$/.test(commit)) {
    return { manifest: await inventory(root, signal), stamp: undefined };
  }
  const scope = NodePath.relative(await NodeFSP.realpath(top), root);
  if (NodePath.isAbsolute(scope) || scope.split(NodePath.sep)[0] === "..")
    throw new Error("not-repository-root");
  const location = NodePath.resolve(root, index);
  let stamp: string | undefined;
  if (
    parts.length === 3 &&
    location === NodePath.join(top, ".git", "index") &&
    (await NodeFSP.realpath(location).catch(() => null)) === location
  ) {
    const stat = await NodeFSP.lstat(location, { bigint: true }).catch(() => null);
    if (stat?.isFile() && stat.nlink === 1n) {
      stamp = digest(JSON.stringify([top, commit, fingerprintOf(stat), ignored]));
      if (stamp === previous) return { stamp, manifest: undefined };
    }
  }
  const files = await git(root, ["ls-files", "--cached", "--stage", "-z"], signal);
  return { stamp, manifest: parseListing(commit, files, ignored) };
}

function parseListing(commit: string, manifest: string, ignored: string) {
  const ignoredPaths = new Set(ignored.split("\0"));
  const tracked = new Map<string, string>();
  for (const entry of manifest.split("\0")) {
    const separator = entry.indexOf("\t");
    if (separator < 0) continue;
    const file = entry.slice(separator + 1);
    const [mode, blob, stage] = entry.slice(0, separator).split(" ");
    if (
      blob &&
      stage === "0" &&
      (mode === "100644" || mode === "100755") &&
      !ignoredPaths.has(file) &&
      allowedSourcePath(file)
    ) {
      tracked.set(file, blob);
    }
  }
  const paths = Array.from(tracked.keys()).sort();
  return {
    commit,
    tracked,
    ...selectSources(paths),
    configs: paths.filter((file) => buildFiles.test(NodePath.basename(file))).slice(0, 100),
  };
}

function gitBlobSha1(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  return NodeCrypto.createHash("sha1")
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest("hex");
}

export async function dirtyPaths(
  root: string,
  signal: AbortSignal,
  selected: readonly string[],
  commit: string,
  observedText: ReadonlyMap<string, string>,
): Promise<Set<string>> {
  const unique = [...new Set(selected)];
  if (unique.length === 0) return new Set();
  if (!commit) return new Set(unique);
  let out: string;
  try {
    out = await git(root, ["ls-tree", "-r", "-z", commit, "--", ...unique], signal);
  } catch {
    return new Set(unique);
  }
  const committedBlobs = new Map<string, string>();
  for (const entry of out.split("\0")) {
    const separator = entry.indexOf("\t");
    if (separator < 0) continue;
    const file = entry.slice(separator + 1);
    const parts = entry.slice(0, separator).split(" ");
    const blob = parts[2];
    if (blob && parts[1] === "blob") committedBlobs.set(file, blob);
  }
  const dirty = new Set<string>();
  for (const file of unique) {
    const committed = committedBlobs.get(file);
    const text = observedText.get(file);
    if (!committed || text === undefined || gitBlobSha1(text) !== committed) {
      dirty.add(file);
    }
  }
  return dirty;
}

export function decodeSourceBytes(bytes: Buffer): { text: string; utf8: boolean } | null {
  if (bytes.includes(0)) return null;
  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
      utf8: true,
    };
  } catch {
    // Legacy C/C++ and enterprise repos frequently store comments in GB18030/GBK or ISO-8859-1.
  }
  for (const encoding of ["gb18030", "windows-1252"] as const) {
    try {
      return {
        text: new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes),
        utf8: false,
      };
    } catch {
      continue;
    }
  }
  return {
    text: new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(bytes),
    utf8: false,
  };
}

export interface Source {
  path: string;
  language: string;
  hash: string;
  fingerprint: string;
  bytes: number;
  utf8TextHash?: string;
}

async function fileInfo(root: string, file: string, byteLimit = maxFileBytes) {
  if (!allowedSourcePath(file)) return null;
  const location = NodePath.join(root, file);
  const info = await NodeFSP.lstat(location, { bigint: true });
  if (
    NodePath.relative(root, location).split("\\").join("/") !== file ||
    !info.isFile() ||
    info.nlink !== 1n ||
    info.size > byteLimit ||
    (await NodeFSP.realpath(location)) !== location
  )
    return null;
  return { location, info };
}

export const fingerprintOf = ({
  dev,
  ino,
  size,
  mtimeNs,
  ctimeNs,
}: {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}) => [dev, ino, size, mtimeNs, ctimeNs].join(":");

export async function inspectSource(root: string, file: string, previous?: Source) {
  const language = languageOf(file);
  return language ? inspectFile(root, file, language, previous) : null;
}

export async function inspectSourceOnDemand(root: string, file: string, byteLimit = 1024 * 1024) {
  const language = languageOf(file) ?? "plaintext";
  return inspectFile(root, file, language, undefined, byteLimit);
}

export async function readManifestText(root: string, file: string) {
  if (!buildFiles.test(NodePath.basename(file))) return null;
  const inspected = await inspectFile(root, file, "manifest").catch(() => null);
  return inspected?.text ?? null;
}

async function inspectFile(
  root: string,
  file: string,
  language: string,
  previous?: Source,
  byteLimit = maxFileBytes,
) {
  const checked = await fileInfo(root, file, byteLimit);
  if (!checked) return null;
  const { location, info } = checked;
  const fingerprint = fingerprintOf(info);
  if (previous?.fingerprint === fingerprint) return { source: previous };
  const handle = await NodeFSP.open(
    location,
    NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_NOFOLLOW ?? 0) |
      (NodeFS.constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = await handle.stat({ bigint: true });
    if (fingerprintOf(opened) !== fingerprint || (await NodeFSP.realpath(location)) !== location)
      return null;
    const bytes = Buffer.alloc(Number(info.size));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (
      bytesRead !== bytes.length ||
      fingerprintOf(await handle.stat({ bigint: true })) !== fingerprint ||
      fingerprintOf(await NodeFSP.lstat(location, { bigint: true })) !== fingerprint ||
      (await NodeFSP.realpath(location)) !== location
    )
      return null;
    const decoded = decodeSourceBytes(bytes);
    if (!decoded) return null;
    if (!allowedSourceText(decoded.text, byteLimit, decoded.utf8)) return null;
    const utf8TextHash = decoded.utf8
      ? undefined
      : digest(new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(bytes));
    return {
      source: {
        path: file,
        language,
        hash: digest(bytes),
        fingerprint,
        bytes: bytes.length,
        ...(utf8TextHash ? { utf8TextHash } : {}),
      },
      text: decoded.text,
    };
  } finally {
    await handle.close();
  }
}

function allowedSourceText(text: string, byteLimit = maxFileBytes, strictUtf8 = true) {
  return (
    !text.includes("\0") &&
    (!strictUtf8 || !text.includes("\ufffd")) &&
    Buffer.byteLength(text, "utf8") <= byteLimit * 2 &&
    !/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:ghp_|github_pat_|sk_live_)[a-zA-Z0-9_]{20,}/.test(
      text,
    )
  );
}

export async function manifestRevision(
  root: string,
  manifest: Awaited<ReturnType<typeof inventory>>,
) {
  const configs = await Promise.all(
    manifest.configs.map(async (path) => {
      const config = await fileInfo(root, path).catch(() => null);
      return [path, config && fingerprintOf(config.info)];
    }),
  );
  return digest(JSON.stringify([manifest.files, configs]));
}

export async function unchangedSources(root: string, sources: Source[], signal: AbortSignal) {
  for (let index = 0; index < sources.length; index += 48) {
    signal.throwIfAborted();
    const same = await Promise.all(
      sources.slice(index, index + 48).map(async (source) => {
        const file = await fileInfo(root, source.path).catch(() => null);
        return file && fingerprintOf(file.info) === source.fingerprint;
      }),
    );
    if (!same.every(Boolean)) return false;
  }
  return true;
}

export const snapshotByteBudget = maxBytes;
