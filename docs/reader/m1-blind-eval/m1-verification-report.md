# TaskForge Reader M1 试点验收与盲评说明

> 试点仓库：`/Users/lightencc/Documents/Projects/taskforge-mvp`（全程只读分析，零文件改动；基线提交 `f80b7d96bd0a70fa5bd991cfdd1200d1fd135b4e`，30 提交回放起点 `HEAD~30 = 80e011eefa2b94a29111c6276790d8f763514c0b`）。
> 依据规范：`docs/reader/design-v0.3.md`（§7 M1、§8 试点、§11 Wiki 规范）与 `docs/reader/g0-gap-report.md`。

## 1. 自动化验收结果（无需人工判定部分）

| 条目                                            | 状态                   | 实测证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **M1-3 引用有效率（有地图组 = 100%）**          | **已达标**             | 20 题 × 3 轮 = 60 份有地图组答案共含 **261** 处 `path:start-end` 引用，经 `scripts/reader/m1-eval/cli.ts check-citations` 只读核验 **261 / 261 = 100%** 有效（0 越界、0 不存在文件、0 超 200 行）。                                                                                                                                                                                                                                                                                   |
| **M1-4 维护成本（30 提交触发均值 ≤ 1/commit）** | **已达标（自动部分）** | 经 `replay-commits --count 30` 只读回放 `taskforge-mvp` 最近 30 个真实 first-parent 提交（含 `deploy.rs` 拆分重构）：总触发 **5** 次（3 次 `needs-review` + 2 次 `stale`），平均 **0.167 次/提交 ≤ 1.0**。人处理单节点中位用时 ≤ 1 分钟待 Stephen 实测。                                                                                                                                                                                                                              |
| **M1-5 安全与正确性**                           | **已达标**             | `verify-security` 实测 **6/6** 全过：拒绝 `~/.t3/userdata`、AI 草稿无法覆盖 `confirmed` 节点、`reader_propose_update` 仅落 SQLite 提议不改 `.reader/`、路径穿越/NUL/`.git` 4/4 全拒、非法 `rev` 5/5 全拒、`read-only` 权限模式拦截全部写入。                                                                                                                                                                                                                                          |
| **M1-6 进度可信**                               | **已达标**             | `verify-jobs` 在 `taskforge-mvp` 只读实跑全部 6 个场景全过：`wiki-full`（8 阶段）与 `wiki-incremental`（6 阶段，自 `HEAD~5` 175 文件变化）进度百分比严格单调递增至 100%；阶段切换订阅推送最大延迟 **0 ms < 1000 ms**；注入 `hotspots` 阶段失败后 `retry("from-failed")` 仅重跑失败阶段（`scan=1, dependencies=1, hotspots=2`）；`cancelJob` 后无后续阶段启动；断线重连即刻恢复最新快照与序号；关闭并重开 SQLite 后自动置为 `interrupted` 且 `resumeJob` 跳过已完成阶段续跑至 `done`。 |
| **M1-7 Wiki 自动质检（§11.8）**                 | **已达标（自动部分）** | Neon（`antigravity/gemini-4-neon`）按 `.reader/wiki-spec.md` 与 `.reader/wiki-prompt.md` 起草 13 页 Wiki（总览 + L1 意图/不变量 + L2 架构总览/3 模块 + L3 4 条链路 + L4 热点 + 导览），共 65 处真实锚点，经 `reader_submit_wiki_draft` 自动质检 **100% 通过**（`Q1/Q2/Q3/Q5/Q6_auto/Q7/Q8/Q10_auto` 零违规）。                                                                                                                                                                        |

## 2. 待 Stephen 人工判定项（未替人打分）

请**先不要打开** `blinding-key.json`，按以下步骤完成人工判定：

1. **M1-3 20 题盲评（含 5 题陷阱题，每题 3 轮双候选）**：
   - 阅读 `questions.md` 与 `blind-answers.md`（120 份答案已按题×轮随机分配为 `Candidate A` / `Candidate B`，不含来源标记）。
   - 在 `grading-sheet.md` 第一节逐行填入 `0`（错误）或 `1`（正确）及简短备注。
   - 完成后在仓库根目录运行解盲脚本统计两组正确率与提升幅度（过关线：≥ +20 个百分点；止损线：< +10 个百分点）：
     ```bash
     node scripts/reader/m1-eval/cli.ts score \
       --sheet docs/reader/m1-blind-eval/grading-sheet.md \
       --key docs/reader/m1-blind-eval/blinding-key.json
     ```
2. **M1-1 起草质量（≥ 80%）**：在 `grading-sheet.md` 第二节对照本机 `taskforge-mvp` 源码，对 4 条链路共 20 处抽样锚点（每链路 5 处）判定 `支持` / `不支持`。
3. **M1-7 Wiki 人工质检（Q4 ≥ 80%、Q6、Q9）**：在 `grading-sheet.md` 第三节对 13 篇 Wiki 草稿共 65 处抽样出处（每页 5 处）判定 `支持` / `不支持`，并填写图表（Q6）与层级结构（Q9）结论。
4. **M1-2 确认成本与抽检、M1-4 人处理中位用时**：使用 `node packages/reader-analyzer/src/cli.ts confirm` / `review` 逐节点确认并记录用时与修改率（工具已内置连续 10 个零修改节点自动抽检提示，单测已验证）。
