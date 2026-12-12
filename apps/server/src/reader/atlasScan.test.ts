// oxlint-disable effecttsgo/node-builtin-import -- real Git fixtures live in disposable directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { git as readerGit } from "@taskforge-reader/analyzer";
import { scanAtlas } from "./atlasScan.ts";

function repository() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "reader-atlas-"));
  const git = (...args: string[]) =>
    readerGit(root, [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgSign=false",
      ...args,
    ]).trim();
  const write = (file: string, content: string) => {
    const path = NodePath.join(root, file);
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
    NodeFS.writeFileSync(path, content);
  };
  git("init", "-q");
  git("config", "user.name", "Reader");
  git("config", "user.email", "reader@example.test");
  const commit = (subject: string, date: string) => {
    git("add", "-f", ".");
    git("commit", "-qm", subject, "--date", date + "T12:00:00Z");
    return git("rev-parse", "HEAD");
  };
  return {
    root,
    git,
    write,
    commit,
    [Symbol.dispose]: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

it("reads a pinned HEAD without admitting ignored, linked, private or staged content into source or history", async () => {
  using repo = repository();
  repo.write(".gitignore", "ignored/\n");
  repo.write("src/.gitignore", "*.local.ts\n!public.local.ts\n");
  repo.write("src/public.local.ts", "const password = 'leaked';\nexport function original() {}");
  for (const path of [
    "ignored/leak.ts",
    "src/leak.local.ts",
    ".hidden/leak.ts",
    "private/leak.md",
    "data/leak.ts",
    "src/credentials.ts",
    "src/service-account.ts",
    "dist/leak.ts",
    ".env.ts",
    "src/bundle.min.js",
  ])
    repo.write(path, "export const leaked = 42;");
  repo.write("src/unsafe.ts", "export const apiKey = 'leaked';");
  repo.write("src/large.ts", "export const leaked = 42;" + " ".repeat(512 * 1024));
  repo.write("src/generated.ts", "// @generated\nexport const leaked = 42;");
  repo.write("src/raw.ts", "leaked\0");
  repo.write("src/empty.ts", "");
  NodeFS.symlinkSync("public.local.ts", NodePath.join(repo.root, "src/link.ts"));
  const head = repo.commit("feat: initial", "2021-01-01");
  repo.write(".gitignore", "");
  repo.write("src/public.local.ts", "export const staged = 1;");
  repo.git("add", "-f", "src/public.local.ts");
  repo.write("src/public.local.ts", "export const unstaged = 2;");
  repo.write("src/untracked.ts", "export const leaked = 1;");
  repo.git("config", "core.fsmonitor", "./unexpected-hook");
  repo.git("config", "diff.external", "./unexpected-hook");
  repo.git("config", "log.showSignature", "true");
  const atlas = await scanAtlas(repo.root);
  expect(atlas.head).toBe(head);
  expect(atlas.dirty).toBe(true);
  expect(atlas.sources.map((source) => source.path)).toEqual(["src/public.local.ts"]);
  expect(atlas.sources[0]?.symbols).toContain("original");
  expect(atlas.sources[0]?.line).toBe(2);
  expect(atlas.history[0]?.changes[0]?.paths).toEqual(["src/public.local.ts"]);
  expect(JSON.stringify(atlas)).not.toMatch(/leaked|staged|untracked/);
  await expect(scanAtlas(repo.root, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
});

it("preserves Chinese evidence, follows real imports, and counts all months despite sampling milestones", async () => {
  using repo = repository();
  repo.write(
    "README.md",
    "# 示例项目\n\n让用户查看订单和明细。\n\n## 安装\npostgres://someone:example@localhost/db\n",
  );
  repo.write("docs/glossary.md", "# 词汇表\n\n这里是术语定义。");
  repo.write("package.json", '{"dependencies":{"react":"^19.0.0"}}');
  repo.write(
    "docs/adr/0001.md",
    "---\nstatus: superseded by 0002\n---\n# 保留订单\n\n## 决定\n保留订单供审计。",
  );
  repo.write("src/domain/order.ts", "export class Order {}");
  const first = repo.commit("创建订单", "2021-01-01");
  repo.write(
    "src/ui/view.tsx",
    "import { Order } from '../domain/order.js';\nexport function View() { return new Order(); }",
  );
  repo.write(
    "tests/view.test.ts",
    "import { View } from '../src/ui/view';\nit('检查订单', () => {\n  expect(View()).toBeDefined();\n});",
  );
  const head = repo.commit("订单界面", "2022-03-17");
  const atlas = await scanAtlas(repo.root);
  expect(atlas.overview).toBe("让用户查看订单和明细。");
  expect(JSON.stringify(atlas)).not.toContain("postgres://");
  expect(atlas.sources.find((s) => s.kind === "decision")?.summary).toContain("superseded by 0002");
  expect(atlas.stack).toEqual(expect.arrayContaining(["React", "TypeScript"]));
  expect(atlas.sources.find((s) => s.kind === "decision")?.summary).toContain("保留订单供审计");
  expect(atlas.sources.find((s) => s.path === "src/ui/view.tsx")).toMatchObject({
    line: 2,
    imports: ["src/domain/order.ts"],
    symbols: ["View"],
  });
  expect(atlas.modules.find((m) => m.id === "src/ui")).toMatchObject({
    layer: "interface",
    imports: ["src/domain"],
  });
  expect(atlas.sources.find((s) => s.kind === "test")?.snippet).toContain("expect(View())");
  expect(atlas.commits).toBe(2);
  expect(atlas.history.map((month) => month.changes[0]?.hasParent)).toEqual([true, false]);
  expect(atlas.history.map((month) => [month.period, month.count, month.changes[0]?.sha])).toEqual([
    ["2022-03", 1, head],
    ["2021-01", 1, first],
  ]);
  repo.write("README.md", "# 示例项目\n\n## 安装\n运行部署命令。");
  repo.commit("调整说明", "2022-03-19");
  expect((await scanAtlas(repo.root)).overview).toBe("");
});

it("keeps source and test samples bounded while counting every reachable commit", async () => {
  using repo = repository();
  for (let i = 0; i < 1210; i++) repo.write(`src/core/file-${i}.ts`, "export class Example {}");
  for (let i = 0; i < 560; i++) repo.write(`tests/file-${i}.test.ts`, "expect(true).toBe(true);");
  const first = repo.commit("Initial implementation", "2022-01-01");
  for (let i = 0; i < 13; i++) {
    repo.git("commit", "--allow-empty", "-qm", "Update " + i, "--date", "2022-01-02T12:00:00Z");
  }
  const atlas = await scanAtlas(repo.root);
  expect(atlas.totalFiles).toBe(1770);
  expect(atlas.sources.filter((s) => s.kind === "source")).toHaveLength(1200);
  expect(atlas.sources.filter((s) => s.kind === "test")).toHaveLength(550);
  expect(atlas.history[0]?.count).toBe(14);
  expect(atlas.history[0]?.changes.length).toBeLessThan(14);
  expect(atlas.history[0]?.changes.at(-1)?.sha).toBe(first);
});
