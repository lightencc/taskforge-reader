import { describe, expect, it } from "vite-plus/test";
import {
  enrichWiki,
  preflightWiki,
  WIKI_CHECKPOINT_VERSION,
  WikiFailure,
  type Checkpoint,
  type VersionedCheckpoint,
} from "./enrichWiki.ts";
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
