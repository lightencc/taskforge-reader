// oxlint-disable effecttsgo/node-builtin-import, t3code/no-global-process-runtime -- LSP staging and sandbox tests inspect temporary directories and host isolation behavior.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, test } from "vite-plus/test";
import { isolationTool } from "./languages.ts";
import {
  isFamilyManifest,
  isolatedLaunch,
  resolveLspLaunchSpec,
  stageSources,
  type StageManifest,
} from "./lsp.ts";
import { digest } from "./snapshot.ts";

function makeSource(path: string, language: string, text: string) {
  const hash = digest(text);
  return {
    path,
    language,
    hash,
    fingerprint: hash,
    bytes: Buffer.byteLength(text, "utf8"),
    text,
  };
}

test("stageSources stages family-matching project manifests, rejects traversal/foreign manifests, and never stages package.json for TypeScript", async () => {
  const signal = new AbortController().signal;
  const manifests: StageManifest[] = [
    { path: "Cargo.toml", text: '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n' },
    { path: "go.mod", text: "module example.com/demo\n\ngo 1.21\n" },
    { path: "pyrightconfig.json", text: '{"include": ["."]}\n' },
    { path: "pyproject.toml", text: "[tool.pyright]\n" },
    { path: "pom.xml", text: "<project/>\n" },
    { path: "App.csproj", text: '<Project Sdk="Microsoft.NET.Sdk"/>\n' },
    { path: "package.json", text: '{"scripts":{"prepare":"echo nope"}}\n' },
    { path: "../escape/Cargo.toml", text: "nope" },
    { path: "/etc/Cargo.toml", text: "nope" },
  ];

  // Rust stages Cargo.toml only (and separates scratch from workspace root)
  const rustStage = await stageSources(
    [makeSource("src/lib.rs", "rust", "pub fn f() -> i32 { 1 }\n")],
    signal,
    "rust",
    "src/lib.rs",
    manifests,
  );
  try {
    expect(rustStage.manifests).toEqual(["Cargo.toml"]);
    expect(rustStage.scratch).not.toBe(rustStage.root);
    expect(await NodeFSP.readFile(NodePath.join(rustStage.root, "Cargo.toml"), "utf8")).toContain(
      'name = "demo"',
    );
    await expect(NodeFSP.stat(NodePath.join(rustStage.root, "go.mod"))).rejects.toThrow();
    await expect(NodeFSP.stat(NodePath.join(rustStage.root, "package.json"))).rejects.toThrow();
  } finally {
    await rustStage.close();
  }
  await expect(NodeFSP.stat(rustStage.root)).rejects.toThrow();
  await expect(NodeFSP.stat(rustStage.scratch)).rejects.toThrow();

  // Go, Python, Java, C# each stage only their own manifests
  const goStage = await stageSources(
    [makeSource("main.go", "go", "package main\n")],
    signal,
    "go",
    "main.go",
    manifests,
  );
  try {
    expect(goStage.manifests).toEqual(["go.mod"]);
  } finally {
    await goStage.close();
  }

  const pyStage = await stageSources(
    [makeSource("app.py", "python", "def f(): return 1\n")],
    signal,
    "python",
    "app.py",
    manifests,
  );
  try {
    expect(pyStage.manifests).toEqual(["pyrightconfig.json", "pyproject.toml"]);
  } finally {
    await pyStage.close();
  }

  const javaStage = await stageSources(
    [
      makeSource(
        "src/main/java/demo/Service.java",
        "java",
        "package demo;\npublic class Service {}\n",
      ),
    ],
    signal,
    "java",
    "src/main/java/demo/Service.java",
    manifests,
  );
  try {
    expect(javaStage.manifests).toEqual(["pom.xml"]);
    expect(javaStage.javaSourceRoots).toEqual(["src/main/java"]);
  } finally {
    await javaStage.close();
  }

  const csStage = await stageSources(
    [makeSource("Service.cs", "csharp", "namespace Demo; public class Service {}\n")],
    signal,
    "csharp",
    "Service.cs",
    manifests,
  );
  try {
    expect(csStage.manifests).toEqual(["App.csproj"]);
  } finally {
    await csStage.close();
  }

  // TypeScript must never stage package.json
  const tsStage = await stageSources(
    [makeSource("index.ts", "typescript", "export const x = 1;\n")],
    signal,
    "typescript",
    "index.ts",
    manifests,
  );
  try {
    expect(tsStage.manifests).toEqual([]);
    await expect(NodeFSP.stat(NodePath.join(tsStage.root, "package.json"))).rejects.toThrow();
  } finally {
    await tsStage.close();
  }

  expect(isFamilyManifest("package.json", "typescript")).toBe(false);
  expect(isFamilyManifest("Cargo.toml", "rust")).toBe(true);
  expect(isFamilyManifest("LspCheck.csproj", "csharp")).toBe(true);
});

test("resolveLspLaunchSpec uses csharp-ls compatible args, separates runtime scratch from root, and never exposes HOME or /", async () => {
  const temp = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "reader-lsp-spec-")),
  );
  try {
    const root = NodePath.join(temp, "workspace");
    const scratch = NodePath.join(temp, "runtime");
    const dotnetRoot = NodePath.join(temp, "dotnet8");
    const csharpDir = NodePath.join(temp, "bin8");
    const csharpCmd = NodePath.join(csharpDir, "csharp-ls");
    const jdtlsBase = NodePath.join(temp, "jdtls-1.43");
    const jdtlsBin = NodePath.join(jdtlsBase, "bin");
    const jdtlsCmd = NodePath.join(jdtlsBin, "jdtls");
    const javaHome = NodePath.join(temp, "jdk-21");
    const javaBin = NodePath.join(javaHome, "bin");
    const goRoot = NodePath.join(temp, "go-sdk");
    const goBin = NodePath.join(goRoot, "bin");
    const goplsDir = NodePath.join(temp, "gopls-bin");
    const goplsCmd = NodePath.join(goplsDir, "gopls");

    await Promise.all([
      NodeFSP.mkdir(root, { recursive: true }),
      NodeFSP.mkdir(scratch, { recursive: true }),
      NodeFSP.mkdir(NodePath.join(dotnetRoot, "host", "fxr"), { recursive: true }),
      NodeFSP.mkdir(csharpDir, { recursive: true }),
      NodeFSP.mkdir(jdtlsBin, { recursive: true }),
      NodeFSP.mkdir(javaBin, { recursive: true }),
      NodeFSP.mkdir(goBin, { recursive: true }),
      NodeFSP.mkdir(goplsDir, { recursive: true }),
    ]);
    await Promise.all([
      NodeFSP.writeFile(NodePath.join(dotnetRoot, "dotnet"), "#!/bin/sh\n", { mode: 0o755 }),
      NodeFSP.writeFile(csharpCmd, "#!/bin/sh\n", { mode: 0o755 }),
      NodeFSP.writeFile(jdtlsCmd, "#!/bin/sh\n", { mode: 0o755 }),
      NodeFSP.writeFile(NodePath.join(javaBin, "java"), "#!/bin/sh\n", { mode: 0o755 }),
      NodeFSP.writeFile(NodePath.join(goBin, "go"), "#!/bin/sh\n", { mode: 0o755 }),
      NodeFSP.writeFile(goplsCmd, "#!/bin/sh\n", { mode: 0o755 }),
    ]);

    // C#: must NOT pass ["server", "--stdio"]; must allowlist DOTNET_ROOT and csharpDir read-only
    const csSpec = resolveLspLaunchSpec(csharpCmd, root, scratch, "csharp", {
      DOTNET_ROOT: dotnetRoot,
      PATH: "/usr/bin:/bin",
    });
    expect(csSpec.flags).toEqual([]);
    expect(csSpec.env.DOTNET_ROOT).toBe(dotnetRoot);
    expect(csSpec.env.DOTNET_CLI_HOME).toBe(scratch);
    expect(csSpec.env.TMPDIR).toBe(scratch);
    expect(csSpec.readDirs).toContain(csharpDir);
    expect(csSpec.readDirs).toContain(dotnetRoot);
    expect(csSpec.env.PATH?.split(NodePath.delimiter)).toContain(dotnetRoot);

    // Java: -data must be inside scratch (not overlapping workspace root); allows jdtlsBase & JAVA_HOME
    const javaSpec = resolveLspLaunchSpec(jdtlsCmd, root, scratch, "java", {
      JAVA_HOME: javaHome,
      PATH: "/usr/bin:/bin",
    });
    expect(javaSpec.flags).toEqual(["-data", NodePath.join(scratch, "jdt")]);
    expect(javaSpec.env.JAVA_HOME).toBe(javaHome);
    expect(javaSpec.readDirs).toContain(jdtlsBase);
    expect(javaSpec.readDirs).toContain(javaHome);

    // Go: GOROOT resolved, GOCACHE/GOPATH/TMPDIR placed in scratch (never workspace root)
    const goSpec = resolveLspLaunchSpec(goplsCmd, root, scratch, "go", {
      PATH: `${goBin}:/usr/bin:/bin`,
    });
    expect(goSpec.flags).toEqual([]);
    expect(goSpec.env.GOROOT).toBe(goRoot);
    expect(goSpec.env.TMPDIR).toBe(scratch);
    expect(goSpec.env.GOCACHE).toBe(NodePath.join(scratch, "gocache"));
    expect(goSpec.readDirs).toContain(goRoot);
    expect(goSpec.env.PATH?.split(NodePath.delimiter)).toContain(goBin);

    // Security: pointing DOTNET_ROOT or JAVA_HOME at HOME or / must never add HOME or / to readDirs
    const unsafeSpec = resolveLspLaunchSpec(csharpCmd, root, scratch, "csharp", {
      DOTNET_ROOT: NodeOS.homedir(),
      PATH: "/usr/bin:/bin",
    });
    expect(unsafeSpec.readDirs).not.toContain(NodePath.resolve(NodeOS.homedir()));
    expect(unsafeSpec.readDirs).not.toContain("/");
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});

test.runIf(process.platform === "darwin" && Boolean(isolationTool()))(
  "isolatedLaunch enforces read-only isolation and blocks writes/reads outside stage and scratch on macOS",
  async () => {
    const temp = await NodeFSP.realpath(
      await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "reader-lsp-sb-")),
    );
    try {
      const root = NodePath.join(temp, "workspace");
      const scratch = NodePath.join(temp, "runtime");
      const outside = NodePath.join(temp, "outside");
      const roTool = NodePath.join(temp, "tool-ro");
      await Promise.all([
        NodeFSP.mkdir(root, { recursive: true }),
        NodeFSP.mkdir(scratch, { recursive: true }),
        NodeFSP.mkdir(outside, { recursive: true }),
        NodeFSP.mkdir(roTool, { recursive: true }),
      ]);
      const secretFile = NodePath.join(outside, "secret.txt");
      const roFile = NodePath.join(roTool, "runtime.txt");
      await NodeFSP.writeFile(secretFile, "PRIVATE_SECRET\n");
      await NodeFSP.writeFile(roFile, "RUNTIME_OK\n");

      const [program, args] = isolatedLaunch(
        "/bin/sh",
        [
          "-c",
          [
            `cat ${JSON.stringify(roFile)}`,
            `echo ok > ${JSON.stringify(NodePath.join(scratch, "cache.txt"))}`,
            `if cat ${JSON.stringify(secretFile)} 2>/dev/null; then echo LEAKED_READ; exit 10; fi`,
            `if echo bad > ${JSON.stringify(NodePath.join(outside, "escape.txt"))} 2>/dev/null; then echo LEAKED_WRITE; exit 11; fi`,
            `if echo bad > ${JSON.stringify(NodePath.join(roTool, "mutate.txt"))} 2>/dev/null; then echo LEAKED_RO_WRITE; exit 12; fi`,
          ].join(" && "),
        ],
        root,
        scratch,
        [roTool],
      );

      // Profile must deny by default and never allow network access
      expect(args[1]).toContain("(deny default)");
      expect(args[1]).not.toContain("network");

      const res = NodeChildProcess.spawnSync(program, args, {
        cwd: root,
        encoding: "utf8",
      });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain("RUNTIME_OK");
      expect(res.stdout).not.toContain("LEAKED_");
      await expect(NodeFSP.stat(NodePath.join(outside, "escape.txt"))).rejects.toThrow();
      await expect(NodeFSP.stat(NodePath.join(roTool, "mutate.txt"))).rejects.toThrow();
      expect(await NodeFSP.readFile(NodePath.join(scratch, "cache.txt"), "utf8")).toBe("ok\n");
    } finally {
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  },
);
