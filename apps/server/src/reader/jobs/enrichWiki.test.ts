import { extractSymbols } from "@taskforge-reader/analyzer";
import { describe, expect, it } from "vite-plus/test";
import {
  enrichWiki,
  preflightWiki,
  WIKI_CHECKPOINT_VERSION,
  WikiFailure,
  type Checkpoint,
  type VersionedCheckpoint,
} from "./enrichWiki.ts";
import { formatArticleValidationError, renderArticle, validatePlan } from "./wikiArticle.ts";
import type { Article, WikiPlan } from "./wikiWriting.ts";

const rev = { commit: "a".repeat(40), dirtyHash: null };
void WIKI_CHECKPOINT_VERSION;
const sourceContent = [
  "export function runEngine(input: string) {",
  "  if (!input) return 'empty';",
  "  return input.trim();",
  "}",
].join("\n");

const catalog = {
  checkScope: () => {},
  paths: ["src/engine.ts"],
  read: (path: string) => (path === "src/engine.ts" ? sourceContent : ""),
  symbolsOf: (_path: string, content: string, language: Parameters<typeof extractSymbols>[1]) =>
    extractSymbols(content, language),
  imports: [],
  index: { repository: "demo", docs: [], files: ["src/engine.ts"] },
};

const plan: WikiPlan = {
  system: "Demo engine",
  glossary: ["Engine: Core entry function"],
  pages: [
    {
      key: "overview",
      title: "系统总览",
      parent: "",
      kind: "overview",
      goal: "说明入口函数行为",
      files: ["src/engine.ts"],
      keywords: ["runEngine"],
    },
  ],
};

function validArticle(summary = "入口函数说明"): Article {
  return {
    summary,
    sections: [
      {
        heading: "核心流程",
        paragraphs: [
          [
            {
              text: "`runEngine` 在输入为空时返回 `'empty'`，否则返回去除首尾空白后的字符串。",
              sources: [1],
            },
          ],
        ],
        steps: [],
        table: {
          headers: ["输入", "输出"],
          rows: [{ cells: ["空字符串", "empty"], sources: [1] }],
        },
        code: null,
        diagram: {
          type: "flowchart",
          title: "执行路径",
          legend: "箭头表示执行顺序",
          caption: "输入经过空值检查后去除空白。",
          nodes: ["输入", "结果"],
          groups: [],
          edges: [{ from: 1, to: 2, label: "trim", style: "solid", sources: [1] }],
        },
      },
    ],
    related: [],
  };
}

describe("enrichWiki checkpoint attempt budget", () => {
  it("preserves exact attempt budget across group-audit interruption (interruption equivalence)", async () => {
    const runSequence = async (interruptAtGroupAudit: boolean) => {
      const store = new Map<string, VersionedCheckpoint<unknown>>();
      let articleCalls = 0;
      let bookAudits = 0;
      let interrupted = false;

      const execute = () =>
        enrichWiki({
          plan,
          catalog,
          rev,
          dirty: {},
          model: "test-model",
          previous: [],
          targets: new Set(["overview"]),
          write: async (request) => {
            if (request.task === "article") {
              articleCalls++;
              if (articleCalls <= 2) {
                return { invalid: true };
              }
              return validArticle(`第 ${articleCalls} 次生成`);
            }
            const data = JSON.parse(request.prompt.split("输入材料\n").at(-1)!) as {
              book?: unknown;
              group?: unknown;
            };
            if (data.book) {
              bookAudits++;
              return bookAudits === 1
                ? { issues: [{ key: "overview", reason: "需要补充边界说明" }] }
                : { issues: [] };
            }
            if (data.group) {
              if (interruptAtGroupAudit && !interrupted) {
                interrupted = true;
                throw new Error("simulated group-audit interruption");
              }
              return { issues: [] };
            }
            return { issues: [] };
          },
          readCheckpoint: <T>(key: string) => store.get(key) as VersionedCheckpoint<T> | undefined,
          writeCheckpoint: <T>(key: string, value: VersionedCheckpoint<T>) => {
            store.set(key, value);
          },
          progress: () => {},
        });

      if (interruptAtGroupAudit) {
        await expect(execute()).rejects.toThrow("simulated group-audit interruption");
      }

      try {
        await execute();
        return { outcome: "done" as const, articleCalls };
      } catch (error) {
        if (error instanceof WikiFailure) {
          return { outcome: error.message, articleCalls };
        }
        throw error;
      }
    };

    const uninterrupted = await runSequence(false);
    const resumed = await runSequence(true);

    expect(uninterrupted.outcome).toBe("validation:overview");
    expect(resumed.outcome).toBe("validation:overview");
    expect(resumed.articleCalls).toBe(uninterrupted.articleCalls);
  });

  it("explicitly invalidates legacy page checkpoints missing persisted attempt counts", async () => {
    const store = new Map<string, VersionedCheckpoint<unknown>>();
    let articleCalls = 0;

    // First run writes a real checkpoint for overview.
    await enrichWiki({
      plan,
      catalog,
      rev,
      dirty: {},
      model: "test-model",
      previous: [],
      targets: new Set(["overview"]),
      write: async (request) => {
        if (request.task === "article") {
          articleCalls++;
          return validArticle("初始版本");
        }
        return { issues: [] };
      },
      readCheckpoint: <T>(key: string) => store.get(key) as VersionedCheckpoint<T> | undefined,
      writeCheckpoint: <T>(key: string, value: VersionedCheckpoint<T>) => {
        store.set(key, value);
      },
      progress: () => {},
    });

    expect(articleCalls).toBe(1);

    // Strip the attempts counter to simulate a legacy checkpoint written before this fix.
    const raw = store.get("page:overview") as VersionedCheckpoint<{
      page: unknown;
      article: unknown;
      attempts?: number;
    }>;
    expect(raw).toBeDefined();
    store.set("page:overview", {
      ...raw,
      value: { page: raw.value.page, article: raw.value.article },
    });

    // Resume must conservatively invalidate the legacy checkpoint and re-draft.
    articleCalls = 0;
    await enrichWiki({
      plan,
      catalog,
      rev,
      dirty: {},
      model: "test-model",
      previous: [],
      targets: new Set(["overview"]),
      write: async (request) => {
        if (request.task === "article") {
          articleCalls++;
          return validArticle("重新生成");
        }
        return { issues: [] };
      },
      readCheckpoint: <T>(key: string) => store.get(key) as VersionedCheckpoint<T> | undefined,
      writeCheckpoint: <T>(key: string, value: VersionedCheckpoint<T>) => {
        store.set(key, value);
      },
      progress: () => {},
    });

    expect(articleCalls).toBe(1);
  });
});

describe("逐页审校恢复", () => {
  const keys = ["overview", "getting-started", "clients", "runtime", "tui"];
  function run(book = false) {
    const cache = new Map<string, VersionedCheckpoint<unknown>>();
    let calls = 0;
    const execute = (
      options: {
        cacheOnly?: boolean;
        jobId?: string;
        legacy?: boolean;
        recheck?: readonly string[];
        resumeRevision?: { round: number; done: number; total: number };
      } = {},
    ) =>
      enrichWiki({
        ...options,
        plan: { ...plan, pages: keys.map((key) => ({ ...plan.pages[0]!, key, title: key })) },
        catalog,
        rev,
        dirty: {},
        model: "test-model",
        previous: [],
        targets: new Set(keys),
        write: async (request) => {
          calls++;
          if (request.task === "article") return validArticle();
          const data = JSON.parse(request.prompt.split("输入材料\n").at(-1)!);
          const group = data.group ?? [];
          return {
            issues:
              book && data.book
                ? [{ key: "clients", reason: "与其他章节矛盾" }]
                : group
                    .filter(({ key }: { key: string }) => key !== "overview")
                    .map(({ key }: { key: string }) => ({ key, reason: "遗漏前置条件" })),
          };
        },
        readCheckpoint: <T>(key: string) => cache.get(key) as VersionedCheckpoint<T> | undefined,
        writeCheckpoint: (key, value) => {
          cache.set(key, value);
        },
        progress: () => {},
      });
    return { execute, cache, calls: () => calls };
  }

  it("预检不信任损坏的正文或缺失的子页，补写后按真实子页摘要重新核对总览", async () => {
    const f = run();
    await f.execute({ legacy: true });
    const settings = {
      jobId: "source",
      legacy: true,
      model: "test-model",
      catalog,
      rev,
      dirty: {},
      plan: { ...plan, pages: keys.map((key) => ({ ...plan.pages[0]!, key, title: key })) },
      readCheckpoint: <T>(key: string) => f.cache.get(key) as VersionedCheckpoint<T> | undefined,
    };
    const complete = preflightWiki(settings);
    expect(complete.summary.reusable).toHaveLength(5);
    f.cache.delete("page:tui");
    const damaged = f.cache.get("page:clients")!;
    const value = structuredClone(damaged.value) as { page: { anchors: unknown[] } };
    value.page.anchors = [];
    f.cache.set("page:clients", { ...damaged, value });
    const partial = preflightWiki(settings);
    expect(partial.summary.invalid).toEqual(["tui"]);
    expect(partial.summary.rejected).toEqual(["clients"]);
    expect(partial.summary.unknown).toEqual(["overview"]);
    expect(partial.summary.reusable).toEqual(["runtime", "getting-started"]);
    expect(partial.summary.receipt).not.toBe(complete.summary.receipt);
    for (const same of [true, false]) {
      const calls: string[] = [];
      await enrichWiki({
        ...settings,
        jobId: "new",
        model: "high",
        legacy: false,
        reuse: partial.lookup,
        targets: new Set(keys),
        previous: [],
        readCheckpoint: () => undefined,
        writeCheckpoint: () => {},
        progress: () => {},
        write: async (request) => {
          const data = JSON.parse(request.prompt.split("输入材料\n").at(-1)!);
          calls.push(data.current?.key ?? request.task);
          return data.current ? validArticle(same ? undefined : "更新摘要") : { issues: [] };
        },
      });
      expect(calls).toEqual([
        "tui",
        "clients",
        ...(same ? [] : ["overview"]),
        "audit",
        "audit",
        "audit",
      ]);
    }
    f.cache.delete("page:overview");
    const changed = preflightWiki(settings);
    expect(changed.summary.unknown).toEqual(["overview"]);
    expect(changed.summary.receipt).not.toBe(partial.summary.receipt);
  });

  it("保留四个残余问题，重开不重写、不漏报", async () => {
    const f = run();
    const pages = await f.execute();
    expect(pages).toHaveLength(5);
    expect(
      pages
        .filter((p) => p.audit?.issues.length)
        .map((p) => p.id)
        .sort(),
    ).toEqual(keys.slice(1).sort());
    const calls = f.calls();
    expect(await f.execute()).toEqual(pages);
    expect(f.calls()).toBe(calls);
  });

  it("旧版缓存只在明确恢复时接受，缺失的历史调用数保持未知", async () => {
    const f = run();
    await f.execute({ legacy: true });
    for (const [key, entry] of f.cache) {
      if (!key.startsWith("audit:")) delete (entry.value as { attempts?: number }).attempts;
    }
    const calls = f.calls();
    await expect(f.execute({ cacheOnly: true })).rejects.toMatchObject({
      message: "checkpoint-input:tui",
    });
    const pages = await f.execute({ legacy: true, cacheOnly: true });
    expect(pages.every((p) => p.audit?.attempts === null)).toBe(true);
    expect(pages.find((p) => p.id === "clients")?.audit?.revisions).toBe(2);
    expect(f.calls()).toBe(calls);
  });

  it("定向重审重开只使用已完成记录，范围不符时拒绝补调", async () => {
    const f = run();
    await f.execute();
    const before = f.calls();
    await expect(f.execute({ recheck: ["tui"] })).rejects.toMatchObject({ message: "checkpoint" });
    expect(f.calls()).toBe(before);
    const recheck = keys.slice(1);
    const result = await f.execute({ recheck });
    expect(f.calls() - before).toBe(6);
    expect(await f.execute({ recheck })).toEqual(result);
    expect(f.calls() - before).toBe(6);
  });

  it("全书冲突范围不明时不放行其余页面", async () => {
    const pages = await run(true).execute();
    expect(pages.every((p) => p.audit?.issues.length)).toBe(true);
  });
  it("拒绝未知页、越组意见、严重错误字段和空理由，不能把损坏的审校记录当作通过", async () => {
    const f = run();
    await f.execute();
    for (const [key, issue] of [
      ["audit:book:2", { key: "unknown", reason: "未找到页面" }],
      ["audit:group:2:0", { key: "overview", reason: "越组" }],
      ["audit:group:2:0", { key: "clients", reason: "严重错误", severity: "critical" }],
      ["audit:group:2:0", { key: "clients", reason: " " }],
    ] as const) {
      const saved = f.cache.get(key)!;
      f.cache.set(key, { ...saved, value: { issues: [issue] } });
      await expect(f.execute()).rejects.toMatchObject({ message: "validation:audit" });
      f.cache.set(key, saved);
    }
  });

  it("越界的全书审校不能写入检查点，重试从上一份有效结果继续", async () => {
    const cache = new Map<string, VersionedCheckpoint<unknown>>();
    const calls: string[] = [];
    const execute = (key?: string) =>
      enrichWiki({
        plan,
        catalog,
        rev,
        dirty: {},
        model: "test-model",
        previous: [],
        targets: new Set(["overview"]),
        write: async (request) => {
          calls.push(request.task);
          if (request.task === "article") return validArticle();
          return { issues: key ? [{ key, reason: "遗漏前置条件" }] : [] };
        },
        readCheckpoint: <T>(id: string) => cache.get(id) as VersionedCheckpoint<T> | undefined,
        writeCheckpoint: (id, value) => {
          cache.set(id, value);
        },
        progress: () => {},
      });
    await expect(execute("outside")).rejects.toMatchObject({ message: "validation:audit" });
    expect(calls).toEqual(["article", "audit", "audit", "audit"]);
    expect([...cache.keys()]).toEqual(["page:overview"]);

    calls.length = 0;
    const [page] = await execute();
    expect(calls).toEqual(["audit", "audit"]);
    expect(page?.audit?.issues).toEqual([]);
  });

  it("validates all saved revisions before scheduling missing siblings", async () => {
    const f = run();
    await f.execute();
    const before = f.calls();
    const options = { resumeRevision: { round: 0, done: 3, total: 4 } };
    expect(await f.execute(options)).toHaveLength(5);
    f.cache.delete("revision:0:tui");
    const saved = f.cache.get("revision:0:clients")!;
    f.cache.set("revision:0:clients", { ...saved, fingerprint: "wrong" });
    await expect(f.execute(options)).rejects.toMatchObject({ message: "checkpoint-input:clients" });
    f.cache.delete("revision:0:clients");
    await expect(f.execute(options)).rejects.toMatchObject({ message: "checkpoint" });
    expect(f.calls()).toBe(before);
  });

  it("缺失或错配的引用不能沿用旧审校，缓存恢复不补调模型", async () => {
    const f = run();
    await f.execute();
    const calls = f.calls();
    const key = "revision:1:tui";
    const saved = f.cache.get(key)!;
    for (const anchors of [[], [{ type: "code", path: "other.ts" }]]) {
      const value = structuredClone(saved.value) as { page: { anchors: unknown[] } };
      value.page.anchors = anchors;
      f.cache.set(key, { ...saved, value });
      await expect(f.execute()).rejects.toMatchObject({ message: "checkpoint-content:tui" });
    }
    const original = saved.value as Checkpoint;
    for (const value of [
      { ...original, page: { ...original.page, id: "different" } },
      { ...original, attempts: 0 },
    ]) {
      f.cache.set(key, { ...saved, value });
      await expect(f.execute({ cacheOnly: true })).rejects.toMatchObject({
        message: "checkpoint-content:tui",
      });
    }
    f.cache.set(key, saved);
    await expect(f.execute({ cacheOnly: true, jobId: "other" })).rejects.toMatchObject({
      message: "checkpoint-input:tui",
    });
    f.cache.delete("audit:group:2:0");
    await expect(f.execute({ cacheOnly: true })).rejects.toMatchObject({ message: "checkpoint" });
    expect(f.calls()).toBe(calls);
  });
});

describe("DAG parallel wiki drafting and auditing", () => {
  const dagPlan: WikiPlan = {
    system: "Demo engine",
    glossary: ["Engine: Core entry function"],
    pages: [
      {
        key: "overview",
        title: "系统总览",
        parent: "",
        kind: "overview",
        goal: "总览",
        files: ["src/engine.ts"],
        keywords: ["runEngine"],
      },
      {
        key: "getting-started",
        title: "快速上手",
        parent: "overview",
        kind: "tour",
        goal: "上手",
        files: ["src/engine.ts"],
        keywords: ["runEngine"],
      },
      {
        key: "runtime",
        title: "运行时",
        parent: "",
        kind: "architecture",
        goal: "运行时架构",
        files: ["src/engine.ts"],
        keywords: ["runEngine"],
      },
      {
        key: "sqlite",
        title: "持久化",
        parent: "runtime",
        kind: "module",
        goal: "持久化",
        files: ["src/engine.ts"],
        keywords: ["runEngine"],
      },
      {
        key: "http",
        title: "网络服务",
        parent: "runtime",
        kind: "module",
        goal: "网络",
        files: ["src/engine.ts"],
        keywords: ["runEngine"],
      },
      {
        key: "tools",
        title: "工具层",
        parent: "",
        kind: "architecture",
        goal: "工具架构",
        files: ["src/engine.ts"],
        keywords: ["runEngine"],
      },
      {
        key: "shell",
        title: "命令行工具",
        parent: "tools",
        kind: "module",
        goal: "命令行",
        files: ["src/engine.ts"],
        keywords: ["runEngine"],
      },
      {
        key: "mcp",
        title: "协议适配",
        parent: "tools",
        kind: "module",
        goal: "协议",
        files: ["src/engine.ts"],
        keywords: ["runEngine"],
      },
    ],
  };

  it("runs independent pages and group audits concurrently without barrier stalls while staying bit-for-bit equivalent to serial", async () => {
    const runWith = async (concurrency: number) => {
      const store = new Map<string, VersionedCheckpoint<unknown>>();
      let activeArticles = 0;
      let peakArticles = 0;
      let activeGroups = 0;
      let peakGroups = 0;
      const startedAt = new Map<string, number>();
      const finishedAt = new Map<string, number>();
      let tick = 0;

      // Deterministic barriers (zero real-time sleeps):
      // 1) Release `sqlite` only AFTER `tools` has started, proving dynamic DAG (zero wave barrier).
      // 2) Release group-audit #0 only AFTER group-audit #1 has started, proving parallel group-audit.
      const sqliteGate = Promise.withResolvers<void>();
      const leavesGate = Promise.withResolvers<void>();
      const groupGate = Promise.withResolvers<void>();

      const pages = await enrichWiki({
        jobId: "dag-parity",
        plan: dagPlan,
        catalog,
        rev,
        dirty: {},
        model: "test-model",
        previous: [],
        targets: new Set(dagPlan.pages.map((p) => p.key)),
        concurrency,
        write: async (request) => {
          const data = JSON.parse(request.prompt.split("输入材料\n").at(-1)!) as {
            current?: { key: string };
            book?: unknown;
            group?: { key: string }[];
          };
          if (request.task === "article" && data.current) {
            const key = data.current.key;
            activeArticles++;
            peakArticles = Math.max(peakArticles, activeArticles);
            startedAt.set(key, ++tick);
            if (concurrency > 1) {
              if (activeArticles >= 4) leavesGate.resolve();
              if (key === "tools") sqliteGate.resolve();
              if (key === "sqlite") await sqliteGate.promise;
              else if (["getting-started", "http", "shell", "mcp"].includes(key)) {
                await leavesGate.promise;
              }
            }
            finishedAt.set(key, ++tick);
            activeArticles--;
            return validArticle(`${key} 的摘要说明`);
          }
          if (data.group) {
            activeGroups++;
            peakGroups = Math.max(peakGroups, activeGroups);
            if (concurrency > 1) {
              if (activeGroups >= 2) groupGate.resolve();
              await groupGate.promise;
            }
            activeGroups--;
            return { issues: [] };
          }
          return { issues: [] };
        },
        readCheckpoint: <T>(key: string) => store.get(key) as VersionedCheckpoint<T> | undefined,
        writeCheckpoint: (key, value) => {
          store.set(key, value);
        },
        progress: () => {},
      });

      return { pages, store, peakArticles, peakGroups, startedAt, finishedAt };
    };

    const serial = await runWith(1);
    const parallel = await runWith(6);

    // Concurrency actually happened for both page drafting and group auditing
    expect(serial.peakArticles).toBe(1);
    expect(parallel.peakArticles).toBeGreaterThanOrEqual(4);
    expect(parallel.peakGroups).toBe(2);

    // Dynamic DAG: `tools` started as soon as `shell` & `mcp` finished, BEFORE slow `sqlite` finished!
    expect(parallel.startedAt.get("tools")!).toBeGreaterThan(parallel.finishedAt.get("shell")!);
    expect(parallel.startedAt.get("tools")!).toBeGreaterThan(parallel.finishedAt.get("mcp")!);
    expect(parallel.startedAt.get("tools")!).toBeLessThan(parallel.finishedAt.get("sqlite")!);

    // Strict parent->child dependency respected everywhere
    expect(parallel.startedAt.get("runtime")!).toBeGreaterThan(parallel.finishedAt.get("sqlite")!);
    expect(parallel.startedAt.get("runtime")!).toBeGreaterThan(parallel.finishedAt.get("http")!);
    expect(parallel.startedAt.get("overview")!).toBeGreaterThan(
      parallel.finishedAt.get("runtime")!,
    );
    expect(parallel.startedAt.get("overview")!).toBeGreaterThan(parallel.finishedAt.get("tools")!);
    expect(parallel.startedAt.get("overview")!).toBeGreaterThan(
      parallel.finishedAt.get("getting-started")!,
    );

    // Output and EVERY checkpoint fingerprint are 100% bit-for-bit identical between serial & parallel!
    expect(parallel.pages).toEqual(serial.pages);
    expect([...parallel.store.keys()].sort()).toEqual([...serial.store.keys()].sort());
    for (const [key, entry] of serial.store) {
      expect(parallel.store.get(key)).toEqual(entry);
    }

    // Cross-concurrency resume (parallel checkpoints replayed at concurrency=1) makes 0 LLM calls!
    let replayCalls = 0;
    const replayed = await enrichWiki({
      jobId: "dag-parity",
      plan: dagPlan,
      catalog,
      rev,
      dirty: {},
      model: "test-model",
      previous: [],
      targets: new Set(dagPlan.pages.map((p) => p.key)),
      concurrency: 1,
      write: async () => {
        replayCalls++;
        return { issues: [] };
      },
      readCheckpoint: <T>(key: string) =>
        parallel.store.get(key) as VersionedCheckpoint<T> | undefined,
      writeCheckpoint: () => {},
      progress: () => {},
    });
    expect(replayCalls).toBe(0);
    expect(replayed).toEqual(serial.pages);
  });

  it("propagates concurrent drafting errors cleanly after settling in-flight branches", async () => {
    const store = new Map<string, VersionedCheckpoint<unknown>>();
    let settledAfterReject = false;
    const siblingGate = Promise.withResolvers<void>();

    await expect(
      enrichWiki({
        jobId: "dag-error",
        plan: dagPlan,
        catalog,
        rev,
        dirty: {},
        model: "test-model",
        previous: [],
        targets: new Set(dagPlan.pages.map((p) => p.key)),
        concurrency: 6,
        write: async (request) => {
          const data = JSON.parse(request.prompt.split("输入材料\n").at(-1)!) as {
            current?: { key: string };
          };
          if (data.current?.key === "http") {
            siblingGate.resolve();
            throw new WikiFailure("quota");
          }
          await siblingGate.promise;
          await Promise.resolve();
          settledAfterReject = true;
          return validArticle(`${data.current?.key ?? "x"} 摘要`);
        },
        readCheckpoint: <T>(key: string) => store.get(key) as VersionedCheckpoint<T> | undefined,
        writeCheckpoint: (key, value) => {
          store.set(key, value);
        },
        progress: () => {},
      }),
    ).rejects.toMatchObject({ message: "quota" });

    // In-flight branches were cleanly awaited before reject returned
    expect(settledAfterReject).toBe(true);

    // Lower-index sibling hitting retry abort (`shouldStop`) must NEVER overwrite a higher-index real error
    const lowerRetryGate = Promise.withResolvers<void>();
    await expect(
      enrichWiki({
        jobId: "dag-error-no-mask",
        plan: dagPlan,
        catalog,
        rev,
        dirty: {},
        model: "test-model",
        previous: [],
        targets: new Set(dagPlan.pages.map((p) => p.key)),
        concurrency: 6,
        write: async (request) => {
          const data = JSON.parse(request.prompt.split("输入材料\n").at(-1)!) as {
            current?: { key: string };
          };
          // `mcp` is index 0 in `topics` (reversed `dagPlan.pages`), `http` has a higher index
          if (data.current?.key === "http") {
            lowerRetryGate.resolve();
            throw new WikiFailure("quota");
          }
          if (data.current?.key === "mcp") {
            await lowerRetryGate.promise;
            return { invalid: true }; // forces loop to check shouldStop() on attempt 2
          }
          return validArticle(`${data.current?.key ?? "x"} 摘要`);
        },
        readCheckpoint: () => undefined,
        writeCheckpoint: () => {},
        progress: () => {},
      }),
    ).rejects.toMatchObject({ message: "quota" });
  });

  it("handles NaN concurrency safely and rejects cyclic page hierarchies instead of hanging", async () => {
    const store = new Map<string, VersionedCheckpoint<unknown>>();
    const pages = await enrichWiki({
      jobId: "nan-concurrency",
      plan: dagPlan,
      catalog,
      rev,
      dirty: {},
      model: "test-model",
      previous: [],
      targets: new Set(dagPlan.pages.map((p) => p.key)),
      concurrency: Number.NaN,
      write: async (request) => (request.task === "article" ? validArticle() : { issues: [] }),
      readCheckpoint: <T>(key: string) => store.get(key) as VersionedCheckpoint<T> | undefined,
      writeCheckpoint: (key, value) => {
        store.set(key, value);
      },
      progress: () => {},
    });
    expect(pages).toHaveLength(dagPlan.pages.length);

    const cyclicPlan: WikiPlan = {
      ...dagPlan,
      pages: [
        { ...dagPlan.pages[0]!, key: "a", parent: "b" },
        { ...dagPlan.pages[0]!, key: "b", parent: "a" },
      ],
    };
    await expect(
      enrichWiki({
        jobId: "cyclic-dag",
        plan: cyclicPlan,
        catalog,
        rev,
        dirty: {},
        model: "test-model",
        previous: [],
        targets: new Set(["a", "b"]),
        concurrency: 4,
        write: async () => validArticle(),
        readCheckpoint: () => undefined,
        writeCheckpoint: () => {},
        progress: () => {},
      }),
    ).rejects.toMatchObject({ message: "validation:plan" });
  });

  it("allows loopback dev URLs only inside inline code backticks and formats actionable validation hints", () => {
    const anchor = {
      type: "code" as const,
      path: "src/engine.ts",
      range: [1, 4] as [number, number],
      rev,
      snippet: sourceContent,
      snippetHash: "h",
    };
    const withInlineLoopback: Article = {
      ...validArticle("入口服务默认监听本地回环地址"),
      sections: [
        {
          ...validArticle().sections[0]!,
          paragraphs: [
            [
              {
                text: "服务启动后默认监听 `http://127.0.0.1:23001`、`http://127.0.0.1:${port}`、`http://localhost:` 与 `http://localhost:23001/api/health`，并支持 `http://[::1]:23001`、`https://`、`http://` 与 `https://<host><path>`。",
                sources: [1],
              },
            ],
          ],
          diagram: {
            type: "flowchart",
            title: "输入校验与裁剪链路",
            caption: "输入先经入口函数校验。非空字符串随后执行裁剪并返回。",
            legend: "入口节点处理原始输入。返回节点输出标准结果。",
            nodes: ["入口校验", "裁剪返回"],
            groups: [],
            edges: [{ from: 1, to: 2, label: "非空输入", style: "solid", sources: [1] }],
          },
        },
      ],
    };
    const rendered = renderArticle(
      plan,
      plan.pages[0]!,
      withInlineLoopback,
      [anchor],
      rev,
      "test-model",
    );
    expect(rendered.body).toContain("`http://127.0.0.1:23001`");
    expect(rendered.body).toContain("`https://`");
    expect(rendered.body).toContain("`https://<host><path>`");
    expect(rendered.body).toContain("输入先经入口函数校验。[^1]非空字符串随后执行裁剪并返回。[^1]");
    expect(rendered.body).toContain("图例：入口节点处理原始输入 返回节点输出标准结果[^1]");

    const reordered = validatePlan(
      {
        system: "测试仓库",
        glossary: ["引擎"],
        pages: [
          {
            key: "child",
            title: "子模块",
            parent: "overview",
            kind: "module",
            goal: "子模块实现",
            files: ["src/"],
            keywords: ["engine"],
          },
          {
            key: "overview",
            title: "总览",
            parent: "",
            kind: "overview",
            goal: "整体结构",
            files: ["src/engine.ts"],
            keywords: ["overview"],
          },
        ],
      },
      ["src/engine.ts"],
    );
    expect(reordered.pages.map((p) => p.key)).toEqual(["overview", "child"]);
    expect(reordered.pages[1]?.files).toEqual(["src/engine.ts"]);

    for (const forbidden of [
      "服务监听 http://127.0.0.1:23001 端口",
      "禁止外部地址 `https://example.com/api`",
      "禁止混入外部地址 `http://localhost:23001 https://evil.com`",
      "禁止凭据 `http://user:pass@localhost:23001`",
      "禁止伪装主机 `http://localhost@evil.com`",
      "禁止子域伪装 `http://localhost.evil.com`",
      "禁止路径夹带外部链接 `http://127.0.0.1:23001/?next=https://evil.com`",
      "禁止路径夹带凭据 `http://127.0.0.1:23001/http://u:p@evil.com`",
      "`` ` ``http://127.0.0.1:23001`",
      "`` ` ``[click](javascript:alert(1))`",
    ]) {
      const bad: Article = {
        ...validArticle(),
        sections: [
          {
            ...validArticle().sections[0]!,
            code: { sources: [1], lang: "", title: "原始片段", content: "const x = 1;" },
            paragraphs: [[{ text: forbidden, sources: [1] }]],
          },
        ],
      };
      expect(() => renderArticle(plan, plan.pages[0]!, bad, [anchor], rev, "test-model")).toThrow(
        "使用非空纯文本",
      );
      const hint = formatArticleValidationError(
        bad,
        new Error("使用非空纯文本，避免链接或控制字符"),
      );
      // Valid empty `code.lang` must NOT mask the real paragraph violation
      expect(hint).toContain("sections[0].paragraphs[0][0].text");
    }

    const proseHint = formatArticleValidationError(
      {},
      new Error("Expected primarily Chinese prose"),
    );
    expect(proseHint).toContain("反引号");

    const diagramHint = formatArticleValidationError({}, new Error("图分组节点序号无效或重复"));
    expect(diagramHint).toContain("diagram.nodes");

    const largePaths = Array.from({ length: 220 }, (_, i) => `src/mod-${i}.ts`);
    const largePlanWithoutArch: WikiPlan = {
      system: "大型多模块仓库",
      glossary: ["Runtime"],
      pages: [
        {
          key: "overview",
          title: "项目总览",
          parent: "",
          kind: "overview",
          goal: "系统定位",
          files: ["src/mod-0.ts"],
          keywords: ["init"],
        },
        {
          key: "architecture-decisions",
          title: "架构不变性与设计决策",
          parent: "overview",
          kind: "intent",
          goal: "设计约束",
          files: ["src/mod-1.ts"],
          keywords: ["invariant"],
        },
        ...Array.from({ length: 6 }, (_, i) => ({
          key: `subsystem-${i}`,
          title: i === 0 ? "运行时架构" : `子系统 ${i}`,
          parent: "",
          kind: i === 0 ? ("architecture" as const) : ("module" as const),
          goal: `子系统 ${i} 机制`,
          files: [`src/mod-${i + 2}.ts`],
          keywords: [`sub${i}`],
        })),
      ],
    };
    expect(() =>
      validatePlan(largePlanWithoutArch, largePaths, { requireArchitecture: true }),
    ).toThrow("架构设计");
    // Legacy/cached plan validation without requireArchitecture stays backward-compatible.
    expect(validatePlan(largePlanWithoutArch, largePaths)).toBe(largePlanWithoutArch);
    // Small repos are not forced to add a separate architecture chapter.
    expect(
      validatePlan(largePlanWithoutArch, largePaths.slice(0, 40), { requireArchitecture: true }),
    ).toBe(largePlanWithoutArch);
    const largePlanWithArch: WikiPlan = {
      ...largePlanWithoutArch,
      pages: [
        largePlanWithoutArch.pages[0]!,
        {
          key: "architecture",
          title: "架构设计",
          parent: "",
          kind: "architecture",
          goal: "系统分层与跨模块边界",
          files: ["src/mod-1.ts"],
          keywords: ["layer"],
        },
        { ...largePlanWithoutArch.pages[1]!, parent: "architecture" },
        ...largePlanWithoutArch.pages.slice(2),
      ],
    };
    expect(
      validatePlan(largePlanWithArch, largePaths, { requireArchitecture: true }).pages[1]?.key,
    ).toBe("architecture");

    const zeroBasedAndOverlap: Article = {
      ...validArticle(),
      sections: [
        {
          ...validArticle().sections[0]!,
          diagram: {
            type: "flowchart",
            title: "模拟管线",
            legend: "入口到输出",
            caption: "节点按层协作。",
            nodes: ["入口", "计算", "输出"],
            groups: [
              { title: "前端", nodes: [0, 1] },
              { title: "后端", nodes: [1, 2] },
              { title: "", nodes: [] },
            ],
            edges: [
              { sources: [1], from: 0, to: 1, label: "提交", style: "solid" },
              { sources: [1], from: 1, to: 2, label: "回传", style: "dashed" },
            ],
          },
        },
      ],
    };
    const normalizedDiagram = renderArticle(
      plan,
      plan.pages[0]!,
      zeroBasedAndOverlap,
      [anchor],
      rev,
      "test-model",
    );
    expect(normalizedDiagram.body).toContain('n1 -->|"提交"| n2');
    expect(normalizedDiagram.body).toContain('n2 -.->|"回传"| n3');

    const badEdgeDiagram: Article = {
      ...zeroBasedAndOverlap,
      sections: [
        {
          ...zeroBasedAndOverlap.sections[0]!,
          diagram: {
            ...zeroBasedAndOverlap.sections[0]!.diagram!,
            groups: [],
            edges: [{ sources: [1], from: 1, to: 9, label: "越界", style: "solid" }],
          },
        },
      ],
    };
    expect(() =>
      renderArticle(plan, plan.pages[0]!, badEdgeDiagram, [anchor], rev, "test-model"),
    ).toThrow("from=1, to=9");
  });
});
it("attributes invalid revisions without leaking article text or repeating accepted work", async () => {
  const store = new Map<string, VersionedCheckpoint<unknown>>();
  const diagnostics: unknown[] = [];
  let calls = 0;
  const run = () =>
    enrichWiki({
      plan,
      catalog,
      rev,
      dirty: {},
      model: "test-model",
      previous: [],
      targets: new Set(["overview"]),
      write: async (request) => {
        if (request.task === "audit") return { issues: [{ key: "overview", reason: "补充入口" }] };
        calls++;
        if (calls === 1) return validArticle();
        const article = validArticle();
        return {
          ...article,
          sections: [
            {
              ...article.sections[0],
              table: {
                headers: ["标题", "值"],
                rows: [{ cells: ["PRIVATE_FIXTURE"], sources: [1] }],
              },
            },
          ],
        };
      },
      readCheckpoint: <T>(key: string) => store.get(key) as VersionedCheckpoint<T> | undefined,
      writeCheckpoint: (key, value) => store.set(key, value),
      progress: () => {},
      diagnostic: (d) => diagnostics.push(d),
    });
  await expect(run()).rejects.toMatchObject({ message: "validation:overview:render:table" });
  expect(calls).toBe(3);
  expect(diagnostics.at(-1)).toMatchObject({
    checkpoint: "revision:0:overview",
    reason: "render",
    attempt: 3,
    renderIssue: "table",
  });
  expect(JSON.stringify(diagnostics)).not.toContain("PRIVATE_FIXTURE");
  expect(store.has("revision:0:overview")).toBe(false);
  expect(store.has("page:overview")).toBe(true);
});
