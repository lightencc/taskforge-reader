// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- Only server-owned, executable paths can start a language service.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { ReaderLanguageService } from "@t3tools/contracts";
import { isTypeScriptFamily } from "./snapshot.ts";

const servers = {
  typescript: [
    "typescript-language-server",
    "https://github.com/typescript-language-server/typescript-language-server",
    null,
  ],
  go: ["gopls", "https://go.dev/gopls/", "go.mod"],
  python: [
    "pyright-langserver",
    "https://github.com/microsoft/pyright/blob/main/docs/installation.md",
    null,
  ],
  java: [
    "jdtls",
    "https://github.com/eclipse-jdtls/eclipse.jdt.ls",
    "pom.xml | build.gradle | build.gradle.kts",
  ],
  cpp: [
    "clangd",
    "https://clangd.llvm.org/installation",
    "compile_commands.json | compile_flags.txt | CMakeLists.txt",
  ],
  csharp: ["csharp-ls", "https://github.com/razzmatazz/csharp-language-server", "*.csproj"],
  rust: ["rust-analyzer", "https://rust-analyzer.github.io/book/installation.html", "Cargo.toml"],
} as const;

export type Family = keyof typeof servers;
export function familyOf(language: string) {
  const key = isTypeScriptFamily(language) ? "typescript" : language === "c" ? "cpp" : language;
  return Object.hasOwn(servers, key) ? (key as Family) : undefined;
}

export function executable(path: string, root: string, node: boolean) {
  if (!NodePath.isAbsolute(path)) return false;
  try {
    const real = NodeFS.realpathSync(path);
    for (const target of [path, real]) {
      const relative = NodePath.relative(root, target);
      if (!relative.startsWith(".." + NodePath.sep) && !NodePath.isAbsolute(relative)) return false;
    }
    if (NodePath.basename(real) === "rustup" || !NodeFS.statSync(real).isFile()) return false;
    NodeFS.accessSync(real, node ? NodeFS.constants.R_OK : NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function languageService(
  language: string,
  root: string,
  configs: readonly string[],
  path?: string,
) {
  const family = familyOf(language);
  if (!family) return;
  const [server, installation, project] = servers[family];
  const setting = "T3_READER_" + family.toUpperCase() + "_LSP";
  const configured = process.env[setting];
  const command =
    configured && executable(configured, root, family === "typescript") ? configured : undefined;
  const pathDirs = process.env.PATH?.split(NodePath.delimiter).filter(Boolean) ?? [];
  const home = NodeOS.homedir();
  const hostDirs =
    pathDirs.length > 0 && process.platform !== "win32"
      ? [
          ...new Set([
            ...pathDirs,
            "/opt/homebrew/bin",
            "/usr/local/bin",
            NodePath.join(home, "go", "bin"),
            NodePath.join(home, ".cargo", "bin"),
            NodePath.join(home, ".local", "bin"),
            NodePath.join(home, ".volta", "bin"),
          ]),
        ]
      : pathDirs;
  const installed =
    command ||
    hostDirs.some(
      (dir) =>
        NodePath.isAbsolute(dir) &&
        !dir.includes("node_modules") &&
        executable(
          NodePath.join(dir, server + (process.platform === "win32" ? ".exe" : "")),
          root,
          false,
        ),
    );
  const complete =
    !project ||
    configs.some((file) => {
      const directory = NodePath.posix.dirname(file);
      if (path && directory !== "." && !path.startsWith(directory + "/")) return false;
      const name = NodePath.posix.basename(file);
      return project === "*.csproj"
        ? name.endsWith(".csproj")
        : project.split(" | ").includes(name);
    });
  const info: ReaderLanguageService = {
    server,
    setting,
    installation,
    project: complete ? null : project,
    state: !installed
      ? "missing"
      : !complete
        ? "incomplete"
        : !command
          ? "installed"
          : family !== "typescript" && !isolationTool()
            ? "isolated"
            : "configured",
  };
  return { info, command: info.state === "configured" ? command : undefined, family };
}

export function isolationTool() {
  if (process.platform === "darwin" && NodeFS.existsSync("/usr/bin/sandbox-exec"))
    return "/usr/bin/sandbox-exec";
  if (process.platform === "linux" && NodeFS.existsSync("/usr/bin/bwrap")) return "/usr/bin/bwrap";
  return undefined;
}
