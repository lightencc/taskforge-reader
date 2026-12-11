# TaskForge Reader — G0 前置核实与差距报告

> **阶段**：G0 前置核实（P0）
> **基线仓库**：`lightencc/taskforge-reader`（上游 `pingdotgg/t3code` `main` @ `994feb8fb8`，并已合并 PR #1 藏宝图图标 `5393ba284e`）
> **依据设计稿**：[design-v0.3.md](./design-v0.3.md)
> **核实日期**：2026-12-12
> **核实方式说明**：
> - 本报告所有技术结论均基于当前仓库真实源码静态核验、Git 历史统计，以及 PR #1 分支上的真实构建/检查执行结果（`vp run check:changed`、`apps/web` 与 `apps/desktop` 完整构建）。
> - 设计稿 §7 提到的「在官方 T3 上实测四件事」（区间高亮、选中评论进输入框、引用跳转、agent 打开位置）：本阶段通过**源码全链路追踪 + 对应测试文件核对**已获得 100% 确定性结论（四项缺口在类型定义、事件传递与组件渲染层均已被代码证伪/界定清楚，无需额外部署隔离 dev 服务点击复现），报告中每项均明确标注核实方式。

---

## 1. 结论总览

### 1.1 差距统计（共 28 项）

| 分类 | 数量 | 条目编号 |
| --- | --- | --- |
| **上游已有** | **9 项** | #10, #12, #13, #14, #16, #17, #18, #19, #22 |
| **部分有** | **16 项** | #1, #3, #4, #5, #6, #8, #11, #15, #20, #21, #23, #24, #25, #26, #27, #28 |
| **没有** | **3 项** | #2, #7, #9 |

### 1.2 核心利好（可直接复用，少走弯路）

1. **检查点与脏工作区快照开箱即用**：上游每轮对话前后均自动捕获快照，通过临时 `GIT_INDEX_FILE` + 隔离对象目录零污染写入 `refs/t3/orchestration-v2/checkpoints/...`，且 `OrchestratorV2.streamDomainEvents` 原生发射 `checkpoint.captured` 与 `turn-item.updated`。`RefResolver` 可做成独立 Reactor，**零改动核心编排代码**。
2. **PR/Git RPC 与长任务流式进度范式齐全**：`pullRequests.submitReview`、`pullRequests.list`、`vcs.listRefs`、`review.getBranchCommits` 全部真实存在；`WorktreeSetupTracker` 的「`Ref + PubSub + Stream.callback(sliding) + sequence`」模式可直接照搬给 Wiki 生成进度。
3. **独立内核退路完备**：官方 T3 已有第一等的外部 stdio/HTTP MCP 挂载管线（`settings.mcpServers` → `resolveAgentTools` → `ProviderSessionManager`），设计稿误认为挂在 `AgentMcpServers.ts`（实际它仅是设置页只读导入工具）。
4. **手机端不阻塞未知上下文芯片**：`apps/mobile` 与 `apps/mobile-nitro` 均已对 `UnknownContextRecord` 安全降级（不崩溃、保留清晰标签），`composerContext` 序列化发给 agent 也已端到端通畅。

### 1.3 发现的重大偏差与隐藏约束（必须在 M0/M1/M3 前修正）

1. **接缝预算击穿风险（右栏 S2/S3 与左栏 S1）**：
   - 右栏 `tabMode?: "preview"` 完全硬编码在 `surface.kind === "file"` 上，且 `RightPanelKind` 在 6 个文件里有穷举分发/校验（含 `closedViewStore.ts`、`reopenClosedView.ts`）。若直接新增 3 个独立类型，S2+S3 合计约 **215–340 行**，直接击穿 M0（120 行）和 M3（300 行）预算。→ **建议合并为 1 个 `kind: "reader"` surface（内部 `subkind` 区分），可压回 ~90–130 行**。
   - 左栏 `sidebar-container` 为 `z-10`，低于右上角按钮（`z-50`）、终端抽屉（`z-45`）和迷你预览窗（`z-47`），且宽度被硬限制为 `viewport - 640px`。直接拉宽左栏会牵动 4 个高频文件（~70–115 行）。→ **建议左栏最大化采用顶层全屏覆盖层（`z-[55]`），S1 保持 ≤ 35 行**。
2. **三处设计稿遗漏的必改服务端/Web 隐藏接缝**：
   - **S5 权限作用域门禁**：每个新增 RPC 必须在 `packages/contracts/src/clientRpcPermissions.ts` 或 `apps/server/src/auth/RpcAuthorization.ts` 登记权限，否则类型检查失败且运行时抛错。
   - **S6 `ws.ts` TS 实例化上限**：`ws.ts` 已因 ~200 个 RPC 逼近 TypeScript 实例化上限而拆分为 `SplitWsRpcGroup` / `OtherWsRpcGroup`，Reader 必须作为独立第 3 组 via `Context.merge` 合并，避免继续往 `OtherWsRpcGroup` 堆方法。
   - **S7 Antigravity（Neon）自动放行白名单与 Context 预算门禁**：`AntigravityAcpSupport.ts:231-244` 仅对 `packages/shared/src/t3McpToolPresentation.ts` 的 `T3_MCP_TOOL_NAMES` 自动放行；漏登会导致 Neon 在 `auto` 模式下每次调用 `reader_*` 都弹窗审批。此外，`AgentContextBudget.test.ts` 对 `McpHttpServer.layerTools` 的 JSON 字节数做精确快照断言，新增工具需同步更新测试 mock 与 `agentContextBudget.json`。
   - **S8 Web 端未知芯片呈现为「不可用」**：Web 端 `asKnownContextRecord` 直接丢弃所有含 `payload` 的 `UnknownContextRecord`，在输入框和已发送消息中都会渲染成灰色虚线圆圈 +「This context is no longer available」破损提示，M0 必须补上 Web 端展示适配。
3. **Neon 生成 Wiki 的执行通道与限制**：
   - 不能走 `PullRequestReviewGuideService` 所用的 `TextGeneration`（仅支持 Codex/Claude，且输出黑盒无进度），必须走 **Orchestration-V2 会话**（原生支持 Antigravity `gemini-4-neon` 且实时产出 `turn_item.updated` 细粒度进度）。
   - Antigravity 在 `deferred-proxy` 模式下受 `MAX_PROXY_SCHEMA_BYTES = 8_000` 和 ~10 KB 内联工具返回限制，`reader_*` 工具 schema 与返回值必须精简分页。
   - 独立 `T3CODE_HOME` 下，Antigravity OAuth 登录态与 `enabled`（默认 `false`）**不会**与官方 `~/.t3/userdata` 共享。

---

## 2. 完整差距清单（28 项）

> 核实方式简写：**源码** = 仓库源码静态核验；**Git** = Git 日志与统计；**构建** = 本地执行 `vp run check:changed` / 构建命令。

### A. 官方 T3 现状四大核心项（对应 §7 G0 第一项）

| # | 能力项 | 结论 | 核实方式 | 证据位置（路径与行号）与事实说明 |
| --- | --- | --- | --- | --- |
| 1 | **文件链接语法解析与跳转** | **部分有** | 源码 | `packages/shared/src/fileLinks.ts:11-85`、`packages/shared/src/markdownLinks.ts:483-541, 1087-1090`、`apps/web/src/components/ChatMarkdown.tsx:1006-1014, 1082-1090`、`apps/web/src/components/chat/MarkdownFileLink.tsx:44, 52`。<br>已解析 `:行`、`:起-止`、`#L起-L止`、`file://`、`sandbox:` 等并打开右栏滚到起始行；但 `endLine` **仅用于芯片文案（`L10–20`）**，在 `ChatMarkdown.tsx:1006` 调用 `openFile(threadRef, path, line)` 时丢弃；且无提交版本固定与过期检测。 |
| 2 | **右栏代码区间高亮** | **没有** | 源码 | `apps/web/src/rightPanelStore.ts:71-81, 1276-1316`、`apps/web/src/components/files/FilePreviewPanel.tsx:173-174, 611-643, 665-893`、`apps/web/src/components/files/fileSurfaceChrome.tsx:22, 38-67`。<br>`FileSurface` 只有单行 `revealLine: number | null`；`updateFileLinkReveal` 仅对单个 `[data-line="${line}"]` 设置 `data-file-link-reveal`；越界行号在 `resolveRevealLine` 中静默夹逼到末行，无提示、无多行区间高亮与区间外淡显。 |
| 3 | **右栏选区评论 / 一键追问进输入框** | **部分有** | 源码 | `apps/web/src/components/files/FilePreviewPanel.tsx:947-1246, 1505-1517, 2043-2073`、`apps/web/src/components/files/fileCommentAnnotations.ts:26-34`、`apps/web/src/components/diffs/DiffCommentAnnotation.tsx:44, 186-203`、`apps/web/src/reviewCommentContext.ts:60-86`、`apps/web/src/composerDraftStore.ts:4316-4350`。<br>仅在 `EditableFileSurface`（可编辑、非大文件、有写权限）支持选区添加评论并注入 `review-comment` 芯片（含 `filePath`、0-based `startIndex/endIndex`、`rangeLabel`、`text`、`diff` 代码片段、`fenceLanguage`）。缺口：只读/大文件不可用、必须手输非空评论、不自动发送、无「一键追问」、无提交 SHA 与导览节点上下文。 |
| 4 | **Agent 主动打开代码位置** | **部分有** | 源码 | `apps/server/src/mcp/toolkits/preview/handlers.ts:200-214`、`apps/server/src/preview/Manager.ts:130-242, 470-499`、`apps/server/src/orchestration-v2/ThreadViewers.ts:8-57`、`apps/web/src/components/preview/agentOpenedPreviews.ts:47-68, 145-180`。<br>已有 `preview_open` / `device_open` 的「MCP 工具 → PubSub/WS 流 → 右栏打开（`revealSurface`）」及服务端 `ThreadViewers.isViewed(threadId)` 在线查看检测；但没有打开代码文件/区间的工具，且 `PreviewManager` 与 Playwright 浏览器强耦合，不能直接复用。 |

### B. 中栏与消息渲染（v0.3 新增）

| # | 能力项 | 结论 | 核实方式 | 证据位置（路径与行号）与事实说明 |
| --- | --- | --- | --- | --- |
| 5 | **中栏主内容容器挂载点（S11）** | **部分有** | 源码 | `apps/web/src/routes/_chat.tsx:12-31`、`apps/web/src/routes/_chat.$environmentId.$threadId.tsx:1-4`、`apps/web/src/components/ThreadRouteView.tsx:204-278`、`apps/web/src/components/ChatView.tsx:3947-4663`。<br>注意 `_chat.$threadId.tsx` 并不存在；中栏主体在 `ChatView.tsx` 的 `[data-chat-column]` 内（`lines 4018-4644` 为 `<ThreadFindCanvas>` 主体，含对话区 `4061-4190` 与底部悬浮输入框 `4192-4539`）。在此处按 `!embedded` 条件包裹 `<ReaderCenter>` 仅需 ~6–12 行，可完整保留顶部栏、右栏和 `LegendList` 滚动位置。 |
| 6 | **对话流时间线插入自定义卡片条目（S12）** | **部分有** | 源码 | `apps/web/src/components/chat/ThreadTimeline.tsx:20-65`、`apps/web/src/components/chat/MessagesTimeline.tsx:67-71, 736-756, 827-833, 1741-1791, 1949-2053`、`apps/web/src/components/chat/MessagesTimeline.logic.ts:541-732, 3026-3201`。<br>时间线使用 `@legendapp/list/react`（`LegendList`）虚拟化，`getItemType` 按 `row.kind` 自动隔离回收池。无现成插件口，但可在 `MessagesTimeline.tsx:755-756`（`useIncrementalTimelineRows` 与 `useStableRows` 之间）按 `createdAt` 合并 `kind: "reader-card"` 行，并在 `TimelineRowContent`（`L2050`）分发渲染，总接缝 ~12–20 行，不碰 `session-logic.ts` 与上游消息数据。 |
| 7 | **Markdown 链接 `title` 保留** | **没有** | 源码 | `packages/shared/src/markdownHast.ts:212-236`（L216 从 `attributes["*"]` 显式剔除 `"title"`，L227 `attributes.a` 无 title 放行）、`apps/web/src/components/ChatMarkdown.tsx:1382`（显式解构丢弃 `title: _title`）、`apps/web/src/components/chat/MarkdownFileLink.tsx:36-63`（无 `title` prop）。<br>双重丢弃，彻底坐实决策 3（服务端回合结束补齐 CodeRef，不依赖链接 `title`）。 |
| 8 | **侧边会话追问能力** | **部分有** | 源码 | `apps/web/src/components/chat/SideThreadPane.tsx:133-490`、`apps/web/src/components/chat/useSideChat.ts:49-191`、`apps/web/src/components/ChatView.tsx:3322-3369`、`apps/web/src/components/chat/LinkedThreadPane.tsx:34-69, 229-265`。<br>`side-chat` 通过 `forkSideChat` 支持派生侧边追问、关闭未用自动删除与「Add to chat」回填（并已有 `askInSideChatStable` 先例），但强制依赖已有服务端父会话；`linked-thread` 严格只读，不可用于追问。 |

### C. 左栏、右栏、持久化与快捷键（v0.3 新增）

| # | 能力项 | 结论 | 核实方式 | 证据位置（路径与行号）与事实说明 |
| --- | --- | --- | --- | --- |
| 9 | **左栏页签栏与左栏最大化（S1）** | **没有** | 源码 | `apps/web/src/components/Sidebar.tsx:3448-4117`、`apps/web/src/components/sidebar/SidebarChrome.tsx:48-127`、`apps/web/src/components/AppSidebarLayout.tsx:446-516`、`apps/web/src/components/ui/sidebar.tsx:392-444`、`apps/web/src/index.css:122-126`。<br>上游左栏无页签也无最大化。页签栏可挂在 `Sidebar.tsx:3450-3451`（`<SidebarChromeHeader>` 与 `<SidebarContent>` 之间）。**关键冲突**：`sidebar-container` 为 `fixed z-10`，低于 `WorkspaceTitlebarControls`（`z-50`）、终端（`z-45`）、Sheet（`z-46`）、迷你预览（`z-47`），且 `--sidebar-width` 受 `viewportWidth - 640px` 钳制。若直接改侧栏布局需改 4 文件 ~70–115 行；若最大化用全屏覆盖层（`z-[55]`）可压回 ≤35 行。 |
| 10 | **右栏多 tab 容器与拖拽/关闭/最大化** | **上游已有** | 源码 | `apps/web/src/rightPanelStore.ts:24-129`、`apps/web/src/components/RightPanelTabs.tsx:1216-1961`、`apps/web/src/components/chat/PanelLayoutControls.tsx:170-204, 223-289`、`apps/web/src/components/chat/PreviewPanelShell.tsx:192-219`。<br>已有 13 种 `RightPanelSurface`、dnd-kit 拖拽排序、关闭/关闭其他/关闭右侧；`RightPanelMaximizeControl` 与 `Mod+Alt+E` 最大化机制完备，**零改动**可原样保留。 |
| 11 | **右栏「预览 / 保留」模式扩展到新 tab（S2/S3）** | **部分有** | 源码 | `apps/web/src/rightPanelStore.ts:43, 77, 373-379, 763-906, 1276-1333, 1510-1513`、`apps/web/src/components/RightPanelTabs.tsx:657-817, 1216-1237, 1520-1584`、`apps/web/src/closedViewStore.ts:64-125`、`apps/web/src/reopenClosedView.ts:123-170`、`apps/web/src/components/chat/RightPanelSurfaceContent.tsx:111-349`、`rightPanelSurfacePreload.ts`。<br>`tabMode?: "preview"` 仅存在于 `file` 变体且由 `isPreviewFileSurface` / `keepFile` / `onKeepFile` 硬编码；新增 `RightPanelKind` 还必须同步改 `closedViewStore` 与 `reopenClosedView` 等 6 处穷举。需泛化为 `isPreviewSurface` + `keepSurface` + `onKeepSurface`。 |
| 12 | **右栏默认收起与点击自动展开** | **上游已有** | 源码 | `apps/web/src/rightPanelStore.ts:150-168, 328-332, 516, 1303`、`apps/web/src/hooks/useProactivePanels.ts:82-248`、`apps/web/src/components/ChatView.tsx:2422-2443`。<br>`EMPTY_THREAD_STATE.isOpen` 默认即 `false`，且已有不持久化的 sentinel 面板模式（`PULL_REQUESTS_PANEL_REF`）；`upsertSurface`/`openFile` 自动置 `isOpen: true`。Reader 模式下只需抑制 `useProactivePanels` 即可实现「默认收起、点 CodeRef 自动展开」。 |
| 13 | **客户端界面状态持久化体系** | **上游已有** | 源码 | `apps/web/src/lib/storage.ts:41-108`、`apps/web/src/rightPanelStore.ts:147-148, 1732-1772`、`apps/web/src/uiStateStore.ts:7, 153-205`、`apps/web/src/hooks/useLocalStorage.ts`、`apps/web/src/hooks/useSettings.ts`、`apps/web/src/clientPersistenceStorage.ts:5`。<br>已有 Zustand `persist`（含降级内存容错）、500ms 防抖 `localStorage`、Effect-Schema 校验 `useLocalStorage` 与统一 `useClientSettings` 四套方案，Reader 本地 UI 状态可直接沿用 Zustand `persist` + `resolveStorage(window.localStorage)`。 |
| 14 | **键盘快捷键与命令分发系统** | **上游已有** | 源码 | `packages/contracts/src/keybindings.ts:10-137`、`packages/shared/src/keybindings.ts:62-171`、`apps/web/src/keybindings.ts:220-408`、`apps/web/src/shortcuts/dispatcher.ts:157-192`、`apps/web/src/components/chat/useChatShortcuts.ts`。<br>已具备栈式作用域分发 `registerCommands`、Electron 菜单转发与 `when` 条件表达式；Reader 局部快捷键可通过 `registerCommands({}, { onKeyDown, when })` 注册，无需修改 contracts。 |

### D. 服务端 RPC、检查点、PR 与长任务进度

| # | 能力项 | 结论 | 核实方式 | 证据位置（路径与行号）与事实说明 |
| --- | --- | --- | --- | --- |
| 15 | **WebSocket RPC 协议与服务端注册机制（S5/S6）** | **部分有** | 源码 | `packages/contracts/src/rpc.ts:519-790, 2693-2973`、`packages/contracts/src/clientRpcPermissions.ts:21-155`、`apps/server/src/auth/RpcAuthorization.ts:43-272`、`apps/server/src/ws.ts:1204-1229, 2013-4722, 4730-4919`、`apps/server/src/server.ts:994-1052`。<br>`WsRpcGroup` 支持 `.merge(ReaderRpcGroup)`；但有两项必守约束：① 所有新 RPC 必须在 `CLIENT_GUARDED_RPC_SCOPES` 或 `RPC_REQUIRED_SCOPES` 声明作用域（否则 `tsc` 编译报错且运行拒放）；② `ws.ts` 因 TS ~200 RPC 实例化上限拆分了 `SplitWsRpcGroup` 与 `OtherWsRpcGroup`，Reader 必须建独立第 3 组并以 `Context.merge` 合并（`ws.ts:4717-4720`）。 |
| 16 | **按轮检查点与脏工作区快照** | **上游已有** | 源码 | `apps/server/src/orchestration-v2/RunExecutionService.ts:717, 898-916, 1111-1188`、`CheckpointService.ts:197-208, 288-300, 493-603`、`CheckpointCaptureService.ts:72-412`、`apps/server/src/vcs/VcsDriver.ts:14`、`apps/server/src/vcs/GitVcsDriver.ts:1370-2229`。<br>每轮**前后**均自动捕获快照，写入 `refs/t3/orchestration-v2/checkpoints/<hash>/ordinal/<n>`；使用临时 `GIT_INDEX_FILE` + 隔离对象目录捕获脏树与未跟踪文件，零污染用户真实 Git 索引。`RefResolver` 可直接复用该 commit ref。 |
| 17 | **回合结束 Hook 供 `RefResolver` 挂载** | **上游已有** | 源码 | `apps/server/src/orchestration-v2/Orchestrator.ts:638-644`、`EventSink.ts:304-318`、`packages/contracts/src/orchestrationV2.ts:2463-2546`、`apps/server/src/orchestration-v2/PullRequestSyncReactor.ts:960-1037`、`apps/server/src/server.ts:784-814`。<br>`streamDomainEvents` 原生广播 `checkpoint.captured`（主触发，自带 `runId` 与快照 `ref`）及 `turn-item.updated`（非 Git 工作区兜底）。仿 `PullRequestSyncReactor` 写独立 `RefResolverReactor`，零侵入编排层。 |
| 18 | **PR 与 Git 读取及评审提交 RPC** | **上游已有** | 源码 | `packages/contracts/src/rpc.ts:580, 591, 710-744, 1356-1573, 2079-2130`、`packages/contracts/src/pullRequest.ts:904-932`、`apps/server/src/pullRequest/PullRequestService.ts:2813-2865`、`PullRequestReviewGuideService.ts:143-535`、`Migrations/061_PullRequestReviewGuides.ts`（当前迁移已达 135 号）。<br>`pullRequests.submitReview`（`verdict: comment/approve/request-changes` + `body` + `comments`）、`list`、`listStats`、`detail`、`diffFileContents`、`reviewGuide`、`changeBreakdown`、`vcs.listRefs`、`review.getBranchCommits` 全部真实存在。 |
| 19 | **长任务流式进度推送模式** | **上游已有** | 源码 | `packages/contracts/src/projectClone.ts:13-47`、`worktreeSetup.ts:16-79`、`rpc.ts:1753-1758, 2047-2052`、`apps/server/src/project/ProjectCloneTracker.ts:102-105, 456-471`、`WorktreeSetupTracker.ts:144-179, 422-445`。<br>`Ref + PubSub.unbounded + Stream.callback({ bufferSize: 1, strategy: "sliding" }) + sequence` 单调去重 + 取消中断 fiber 已是成熟范式，可直接复用构建 `ReaderJobTracker` 与 `reader.subscribeJobs`。 |
| 20 | **AI 起草阶段细粒度进度观测** | **部分有** | 源码 | `packages/provider-core/src/server/textGeneration.ts:92-107`、`apps/server/src/textGeneration/TextGeneration.ts:88-161`、`ClaudeTextGeneration.ts:335-406`、`CodexTextGeneration.ts:360-440`；对比 `packages/provider-core/src/server/ProviderAdapter.ts:101-254`、`apps/server/src/orchestration-v2/RunExecutionService.ts:409-600`。<br>`TextGeneration` 通道当前为黑盒且仅支持 Codex/Claude（不支持 Neon）；但 **Orchestration-V2** 通道实时发射 `turn_item.updated`（工具调用/消息/子任务）、`message.updated`、`command_output.delta`，Wiki 起草走 Orchestration-V2 会话即可原生获得细粒度进度。 |

### E. MCP 工具、外部 MCP 服务与 Skills

| # | 能力项 | 结论 | 核实方式 | 证据位置（路径与行号）与事实说明 |
| --- | --- | --- | --- | --- |
| 21 | **内置 MCP Toolkit 注册与延迟发现（S7）** | **部分有** | 源码 | `apps/server/src/mcp/McpHttpServer.ts:1668-1686, 1731-1889`、`McpToolAccess.ts:94, 469-475`、`McpToolExposure.ts:9-20, 54-155`、`toolkits/toolSearch/tools.ts:10`、`packages/shared/src/t3McpToolPresentation.ts:8-95, 134-475`、`apps/server/src/provider/AgentContextBudget.test.ts:68-201`、`agentContextBudget.json`。<br>共 17 个 toolkit（16 业务 + `toolSearch`）。不改 `DIRECT_TOOLS` 可行（Claude/Codex 直接可见，Antigravity/fx/Kiro/Pi 经 `tool_search` + `tool_call` 发现）。**但必须额外满足三项硬约束**：① 使用 `McpToolAccess.toLayer`；② 在 `t3McpToolPresentation.ts` 注册 `reader_*`（否则 Antigravity 每次弹窗审批）；③ 更新 `AgentContextBudget.test.ts` 与 `agentContextBudget.json`（当前 `mcpToolListJsonBytes: 64168`）。 |
| 22 | **官方 T3 挂载外部 MCP 服务（独立内核退路）** | **上游已有** | 源码 | `packages/contracts/src/agentTools.ts:12-128`、`apps/server/src/mcp/resolveAgentTools.ts:27-45`、`apps/server/src/orchestration-v2/ProviderSessionManager.ts:505-530, 598-608, 717-739`、`apps/server/src/mcp/McpGateway.ts:154-208`；对比 `apps/server/src/mcp/AgentMcpServers.ts:1-4, 211-257`。<br>`AgentMcpServers.ts` 仅是读取各 agent 本地配置文件供设置页导入的只读扫描器；真正的外部 MCP（stdio + HTTP/OAuth）挂载已完整内建于环境/项目/会话三级 `mcpServers` 配置管线。 |
| 23 | **`.agents/skills/` 技能发现约定** | **部分有** | 源码 | `apps/server/src/provider/Drivers/AntigravitySkills.ts:28, 280-286`、`packages/provider-cursor/src/server/skills.ts:252-263`、`packages/provider-fx/src/server/skills.ts:28-44`、`apps/server/src/provider/CodexProvider.ts:483-517`、`apps/server/src/provider/Drivers/ClaudeSkills.ts:922-945`。<br>项目根 `.agents/skills/<name>/SKILL.md` 被 Antigravity、Codex、Cursor、fx、Pi、OpenCode 支持；**但 Claude Code 仅扫描 `.claude/skills/`，不读 `.agents/skills/`**。若需跨全 provider 生效，须同时提供 `.claude/skills/reader` 或走内置 orchestration instructions。 |
| 24 | **未知上下文种类（`composerContext`）多端通行与展示（S8）** | **部分有** | 源码 | `packages/contracts/src/composerContext.ts:21-50, 276-291, 331-352`、`packages/shared/src/composerContextReferences.ts:65-75, 459-513`、`apps/web/src/components/composerContextPresentation.tsx:73-94, 544-655`、`apps/web/src/lib/composerContextRecords.ts:654-659`、`apps/web/src/components/chat/TimelineUserMessageRow.tsx:815-848`、`apps/web/src/components/chat/UserMessageContextChips.tsx:290-298, 542-572`、`apps/mobile/src/components/ComposerContextSheet.tsx:244-250`、`apps/mobile-nitro/src/features/thread/composerChips.ts:76-101, 229-249`。<br>协议放行任意 64KB JSON 的 `UnknownContextRecord`，序列化给 agent 完全正常；Mobile 与 Mobile-Nitro 均安全降级不崩溃。**但 Web 端在输入框和已发送消息中均通过 `asKnownContextRecord` 丢弃 `payload` 记录并渲染为「Unavailable」破损芯片**，S8 必须同时补齐 Web 输入框与消息气泡两处渲染注册。 |

### F. 图表渲染、Neon 接入与隔离运行

| # | 能力项 | 结论 | 核实方式 | 证据位置（路径与行号）与事实说明 |
| --- | --- | --- | --- | --- |
| 25 | **Mermaid 图表渲染与节点可点击交互** | **部分有** | 源码 | `pnpm-workspace.yaml:83`、`apps/web/package.json:82`、`apps/mobile/package.json:125`、`apps/web/src/components/chat/MermaidDiagram.tsx:18, 160-185, 235-290`、`apps/web/src/components/files/MermaidViewer.tsx:13-25`。<br>依赖实际为 **`pele` `^1.8.0`**（Obsidian 零 DOM Mermaid 渲染器，通过 `import("pele/lazy")` 按图类型懒加载为内联 SVG）。但现有 `MermaidDiagram.tsx` 传入 `links: false`、DOMPurify 禁用 `<a>`/`href`，且整图包在 `<button>` 中拦截全部点击。§11.6 可点击架构/链路图需用 `pele/lazy` 自建非 `<button>` 容器 + SVG 事件委托。 |
| 26 | **Neon（Antigravity · Gemini 4 Neon）接入与调用 Reader MCP 工具** | **部分有** | 源码 | `apps/server/src/provider/Drivers/AntigravityDriver.ts:113, 194, 387`、`packages/contracts/src/providerInstance.ts:119-120`、`packages/contracts/src/settings.ts:929-931`、`apps/server/src/provider/Drivers/antigravityUsageReader.ts:156-175`、`apps/server/src/provider/AntigravityProvider.ts:128-187`、`apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts:73, 84, 299-301`、`apps/server/src/provider/acp/AntigravityAcpSupport.ts:99-117, 151, 211-278, 372-380`、`apps/server/src/provider/model-manifest.json:134-141`。<br>driver kind = `"antigravity"`，默认 `providerInstanceId` = `"antigravity"`，规范模型 id = `"gemini-4-neon"`；支持 HTTP MCP + `deferred-proxy`（`tool_search` + `tool_call`）调用全部 `reader_*` 工具。**限制**：① `antigravity.enabled` 默认 `false`；② `gemini-4-neon` 未在内置旧 manifest 中，靠实时 ACP 会话探测及账号权限校验；③ 必须登记 `T3_MCP_TOOL_NAMES` 才能自动放行；④ 内联返回受 ~10KB（schema 8KB）限制。 |
| 27 | **独立 `T3CODE_HOME` 与 Provider 登录态共享** | **部分有** | 源码 | `apps/server/src/cli/config.ts:47-51, 142, 332-347`、`apps/server/src/config.ts:153-156`、`apps/server/src/provider/antigravityAuthSupport.ts:185-239, 307-389, 496-506`、`CodexHomeLayout.ts:50-79`、`CodexManagedRuntime.ts:51-62`、`ClaudeHome.ts:19-49`、`ServerSecretStore.ts:174-190`。<br>环境变量名实为 **`T3CODE_HOME`**（非 `T3_HOME`）。本地 Codex CLI（`~/.codex`）与 Claude Code（`~/.claude`）自动共享登录；**但 Antigravity（`<T3CODE_HOME>/userdata/providers/antigravity/<hash>/`）与托管 Codex（`secrets/`）完全隔离，独立目录必须重新启用并登录 Antigravity**。 |
| 28 | **品牌去上游化与默认关闭产品统计（S10）** | **部分有** | 源码 + 构建 | PR #1（`5393ba284e`，67 个图标文件已合入 `main`）、`docs/internals/08_product-analytics.md:50-54`、`apps/web/src/components/sidebar/SidebarChrome.tsx:19, 82`、`apps/desktop/package.json:47`、`apps/desktop/src/app/DesktopEnvironment.ts:89`。<br>图标已替换完成并通过 `check:changed`、`apps/web` 与 `apps/desktop` 构建；`dev-runner` 与 CI 下遥测默认关闭。剩余工作：替换 Web/Desktop 界面可见的 `T3 Code` / `T3Wordmark` 文案与桌面应用标识，并在非 dev 模式下也将遥测默认置为关闭；另 `scripts/export-android-icons.ts`（手动脚本）仍引用已删除的 `text.svg`/`annotations.svg`/`cloud-*.svg`，可作后续清理。 |

---

## 3. 「待核实」条目逐条结论清单

覆盖设计稿 §4、§5、§6、§7、§11 中全部 24 处「待核实 / 待确认」：

| # | 设计稿位置 | 待核实项 | 核实结论 | 关键证据 |
| --- | --- | --- | --- | --- |
| 1 | §4.3, §6.2 | S11 中栏容器挂载点与行数 | 挂载于 `ChatView.tsx:4018-4644`（`[data-chat-column]` 内，`!embedded`），约 **6–12 行**；`_chat.$threadId.tsx` 不存在 | `ChatView.tsx:3955-4663`, `ThreadRouteView.tsx:269-277` |
| 2 | §4.3, §6.2 | S12 消息渲染识别卡片位置 + 时间线能否插入自定义条目 | **可以**。`MessagesTimeline` 用 `LegendList`，可在 `L755-756` 合并 `kind: "reader-card"` 行、`L2050` 分发渲染，约 **12–20 行** | `MessagesTimeline.tsx:755-756, 1955-2053`, `MessagesTimeline.logic.ts:569-732` |
| 3 | §4.4, §7 | 右栏 `tabMode`（预览/保留）能否直接复用到新 tab 种类 | **不能直接复用**，目前硬编码在 `surface.kind === "file"` 与 `onKeepFile`；需泛化为 `isPreviewSurface` + `keepSurface` + `onKeepSurface` | `rightPanelStore.ts:373-379, 1276-1333`, `RightPanelTabs.tsx:1216-1584` |
| 4 | §4.4, §7 | 右栏默认收起的实现方式 | `EMPTY_THREAD_STATE.isOpen` 原生为 `false`；Reader 模式抑制 `useProactivePanels` 即可，点击 CodeRef 调 `upsertSurface` 自动展开 | `rightPanelStore.ts:328-332, 516`, `useProactivePanels.ts:82-248` |
| 5 | §4.5, §7 | AI 起草阶段能否拿到细粒度进度 | 走 `TextGeneration` **拿不到**；走 **Orchestration-V2** 可实时拿到 `turn_item.updated` / `message.updated` / `dynamic_tool` | `RunExecutionService.ts:409-600`, `TextGeneration.ts:88-161` |
| 6 | §4.5, §6.2 | S6 `ws.ts` 方法注册方式 | 并非直接 `toLayer`；因 TS ~200 RPC 上限拆分为两组，Reader 需建独立第 3 组并以 `Context.merge` 合并（~10–18 行）+ `server.ts`（~2–5 行） | `ws.ts:1204-1229, 4714-4720`, `server.ts:994-1052` |
| 7 | §4.7 | `shortcuts/` 与 keybindings 机制 | 已确认：`contracts/keybindings.ts` + `shared/keybindings.ts` + `web/src/shortcuts/dispatcher.ts`（`registerCommands`） | `shortcuts/dispatcher.ts:157-192` |
| 8 | §5.2, §6.1 | `SideThreadPane` / `LinkedThreadPane` / `thread` surface 语义 | `side-chat` 需已有父会话（可用作主会话内追问）；`linked-thread` 仅跨环境只读，不可交互 | `SideThreadPane.tsx:133-490`, `LinkedThreadPane.tsx:229-265` |
| 9 | §5.6, §7 | `pullRequests.submitReview` 是否存在 | **存在**，支持 `comment / approve / request-changes`、总评与行级评论，权限 `AuthSourceControlWriteScope` | `rpc.ts:733, 1496-1500`, `PullRequestService.ts:2813-2865` |
| 10 | §6.1 | `endLine` 是否被用来高亮区间 | **否**，仅用于芯片文字显示，传给 `openFile` 时丢失，右栏只高亮单行 `revealLine` | `ChatMarkdown.tsx:1006-1014`, `FilePreviewPanel.tsx:630-643` |
| 11 | §6.1 | 选中评论携带字段与限制 | 携带路径、起止行、代码片段、手输评论；**不含** commit SHA 与节点上下文，仅限可编辑文本文件，无一键追问 | `reviewCommentContext.ts:60-86`, `FilePreviewPanel.tsx:1505-1517` |
| 12 | §6.1, §6.3, §7 | 未知 `composerContext` 种类在 Web 与手机端的展示 | Mobile 与 Mobile-Nitro 安全降级不崩溃；**Web 端会渲染成「不可用」破损芯片**，需在两处 registry 注册正向展示 | `composerContextRecords.ts:654-659`, `ComposerContextSheet.tsx:244-250`, `composerChips.ts:76-101` |
| 13 | §6.1, §7 | Mermaid 依赖位置与点击能力 | 实际为 `pele ^1.8.0`（非 `mermaid`）；现有 `MermaidDiagram.tsx` 禁用了链接与点击，需基于 `pele/lazy` 自建可点击容器 | `pnpm-workspace.yaml:83`, `MermaidDiagram.tsx:18, 242-290` |
| 14 | §6.1, §6.2 | S7 MCP toolkit 注册点 | `McpHttpServer.ts:1669-1686` + `server.ts` + **必改** `t3McpToolPresentation.ts` + `AgentContextBudget.test.ts`/`agentContextBudget.json` | `McpHttpServer.ts:1668-1686`, `AntigravityAcpSupport.ts:231-244` |
| 15 | §6.1, §6.5, §7 | `preview` / `previewControls` UI 推送路径 | `PreviewManager` PubSub → `subscribePreviewEvents` → 客户端 `Stream.rechunk(1)` → `agentOpenedPreviews` → `revealSurface`；不可复用 `PreviewManager`，可照搬模式并结合 `ThreadViewers.isViewed` | `Manager.ts:130-242`, `client-runtime/src/state/preview.ts:57-62`, `ThreadViewers.ts:8-57` |
| 16 | §6.2 | `.agents/skills/` 目录约定 | Antigravity/Codex/Cursor/fx/Pi/OpenCode 均支持，但 **Claude Code 不扫描 `.agents/skills/`**（只认 `.claude/skills/`） | `AntigravitySkills.ts:280-286`, `ClaudeSkills.ts:922-945` |
| 17 | §6.3, §7 | 检查点是否按轮快照 | **是**，每轮前后均快照，且零污染捕获脏工作区，存入 `refs/t3/orchestration-v2/checkpoints/...` | `CheckpointCaptureService.ts:72-412`, `GitVcsDriver.ts:1370-2229` |
| 18 | §6.3, §7 | Markdown 链接 `title` 是否保留 | **不保留**，在 `markdownHast.ts:216` 与 `ChatMarkdown.tsx:1382` 双重丢弃 | `markdownHast.ts:216`, `ChatMarkdown.tsx:1382` |
| 19 | §6.4, §7 | 客户端界面状态持久化位置 | `localStorage`（Zustand `persist` + `lib/storage.ts`、`uiStateStore.ts`、`useLocalStorage`）及 `useClientSettings` | `lib/storage.ts:41-108`, `rightPanelStore.ts:1732-1772` |
| 20 | §6.8, §7 | `AgentMcpServers.ts` 语义 | 仅设置页只读导入器；外部 MCP 运行时挂载实际在 `settings.mcpServers` → `resolveAgentTools` → `ProviderSessionManager` | `AgentMcpServers.ts:1-4`, `resolveAgentTools.ts:27-45` |
| 21 | §6.9 | 独立 `T3CODE_HOME` 下 provider 登录态是否共享 | 本地 Codex/Claude 共享；**Antigravity 与托管 Codex 隔离不共享**；环境变量名为 `T3CODE_HOME` | `antigravityAuthSupport.ts:185-239`, `cli/config.ts:47-51` |
| 22 | §7 | 左栏顶部挂载页签栏与最大化按钮位置 | 页签栏在 `Sidebar.tsx:3450-3451`，按钮在 `SidebarChrome.tsx:80-97`；直接改宽存在 `z-10` vs `z-50` 冲突 | `Sidebar.tsx:3450-3451`, `SidebarChrome.tsx:80-97`, `ui/sidebar.tsx:418` |
| 23 | §7, §11.9 | Neon 的 providerInstanceId、modelId 与 MCP 能力 | `providerInstanceId = "antigravity"`，`model = "gemini-4-neon"`；`deferred-proxy` 支持 `reader_*`，须登记 `T3_MCP_TOOLS` | `antigravityUsageReader.ts:156-175`, `AntigravityAdapterV2.ts:301` |
| 24 | §7, §6.8 | 上游文件行数与改动频率 | 见第 4 节实测表；高频冲突热点核实吻合（`ChatView.tsx` 4777 行、`Sidebar.tsx` 4118 行、`ws.ts` 4919 行） | Git 历史实测（见 §4） |

---

## 4. 上游关键文件规模与改动频率实测

数据基准：`994feb8fb8`（2026-12-11 07:44:38 -0800）。最近 100 次提交时间跨度：**4 小时 39 分钟**（`03:05:07` 至 `07:44:38`），最近 release/nightly tag 为 `v0.1.16-nightly.20261211.6068`。

| 文件路径 | 真实行数 | 2026-12-01 至今提交数 | 近 30 天提交数 | 涉及接缝 | 冲突风险 |
| --- | ---: | ---: | ---: | --- | --- |
| `packages/contracts/src/orchestrationV2.ts` | 5,501 | 32 | 101 | 不改（只读事件） | — |
| `apps/server/src/ws.ts` | 4,919 | 43 | 106 | S6 | **极高** |
| `apps/web/src/components/ChatView.tsx` | 4,777 | 40 | 122 | S11 / S3 | **极高** |
| `apps/web/src/components/Sidebar.tsx` | 4,118 | 42 | 90 | S1 | **极高** |
| `packages/contracts/src/rpc.ts` | 2,973 | 12 | 41 | S5 | 中 |
| `apps/web/src/components/ChatMarkdown.tsx` | 2,360 | 15 | 56 | S4 | 高 |
| `apps/web/src/components/files/FilePreviewPanel.tsx` | 2,302 | 22 | 58 | 不改（新写只读视图） | — |
| `apps/web/src/components/chat/MessagesTimeline.tsx` | 2,273 | 25 | 57 | S12 | 高 |
| `apps/web/src/components/RightPanelTabs.tsx` | 2,029 | 19 | 36 | S3 | 高 |
| `apps/web/src/rightPanelStore.ts` | 1,855 | 15 | 23 | S2 | 中高 |
| `apps/web/src/components/AppSidebarLayout.tsx` | 518 | 8 | 15 | 建议不改（见决策 2） | 低 |
| `apps/web/src/components/chat/MarkdownFileLink.tsx` | 510 | 7 | 19 | S4 | 中 |
| `apps/web/src/components/chat/RightPanelSurfaceContent.tsx` | 350 | 6 | 14 | S3 | 中 |
| `apps/web/src/components/chat/PanelLayoutControls.tsx` | 289 | 2 | 9 | 不改（原样复用） | — |
| `apps/web/src/markdown-links.ts` | 155 | 1 | 6 | S4（可选不改） | 低 |
| `apps/web/src/components/chat/ChatRightPanel.tsx` | 51 | 0 | 0 | 不改 | — |

> **关键发现**：`apps/server/src/ws.ts`（43 次 / 11 天）与 `ChatView.tsx`（40 次 / 11 天）、`Sidebar.tsx`（42 次 / 11 天）并列全仓三大最高频热点文件；因此 S6 必须走独立第 3 RPC 分组文件 + `ws.ts` 仅留 `Context.merge`，S11 必须将 `ReaderCenter` 全部逻辑抽到 `apps/web/src/reader/`，S1 必须把左栏最大化做成独立覆盖层避免触碰 `AppSidebarLayout.tsx` / `ui/sidebar.tsx`。

---

## 5. 修订后的 M0 范围与接缝表

> 遵守规划原则：只列**优先级、前置依赖与验收过关标准**，不写日历工期。

### 5.1 修订后的 M0 范围（P0，依赖 G0 决策确认）

对照 G0 核实结论，M0 范围作以下精准收敛与增补：

1. **已完成（从 M0 扣减）**：
   - S10 图标部分（67 个藏宝图图标与 Icon Composer 配置）已由 PR #1 合并至 `main`。
2. **保留为核心必做（P0）**：
   - **服务端 `RefResolverReactor` + Reader 独立 SQLite**：订阅 `OrchestratorV2.streamDomainEvents`（主触发 `checkpoint.captured` 直接复用上游 `refs/t3/orchestration-v2/checkpoints/...` 快照，非 Git 工作区降级到 `turn-item.updated`），零改动编排核心；计算并存储 `(threadId, messageId, linkIndex)` 的 CodeRef 元数据（`rev`、`snippetHash`、`snippet`、`sym`）。
   - **中栏 CodeRef 芯片与悬停预览（S4）**：在 `ChatMarkdown.tsx` / `MarkdownFileLink.tsx` 按主键查 CodeRef，显示四级状态芯片与前几行预览；查不到则完全回退上游原行为。
   - **右栏统一 `reader` surface 与 `CodeRefPanel`（S2/S3）**：
     - 采用**单一 `kind: "reader"` surface**（M0 承载 `subkind: "coderef"`，M3 扩展 `"page" | "note"`），泛化 `isPreviewSurface` + `keepSurface` + `onKeepSurface`，同时同步 `closedViewStore.ts` / `reopenClosedView.ts`。
     - 新建轻量只读 `CodeRefPanel`（复用 `@pierre/diffs` `<File>` 与 `fileLineReveal.ts`），支持完整区间高亮、区间外淡显、四级状态栏（精确 / 已移动 / 需复核 / 已失效）与行选区浮层。
     - 原样保留 `RightPanelMaximizeControl`；Reader 模式下抑制 `useProactivePanels` 确保默认收起、点引用自动展开。
   - **选区一键追问 + Web 未知上下文芯片适配（S8）**：
     - 选区浮层 → [追问 AI] 注入 `kind: "reader-code-ref"` 的 `UnknownContextRecord`（不改 `packages/contracts/src/composerContext.ts`）。
     - **新增必做项**：在 Web 端 `composerContextPresentationRegistry`、`userMessageContextPresentationRegistry` 与 `TimelineUserMessageRow.tsx` 为 `reader-code-ref` 注册正向芯片渲染（修复上游把未知类型渲染成「不可用」破损芯片的问题）；验证 `apps/mobile` / `apps/mobile-nitro` 构建通过。
   - **RPC / MCP 基础设施与隐藏门禁（S5/S6/S7）**：
     - `packages/contracts/src/reader.ts` 定义 `ReaderRpcGroup` 并合并入 `WsRpcGroup`，同步在 `clientRpcPermissions.ts` / `RpcAuthorization.ts` 登记权限作用域。
     - `apps/server/src/ws.ts` 采用独立第 3 组 `Context.merge` 注册 `ReaderRpcHandlers`（避免撞 TS ~200 RPC 上限）。
     - `apps/server/src/mcp/toolkits/reader/` 先实现 `reader_check_anchors`（遵守 `McpToolAccess.toLayer`），**同步登记 `packages/shared/src/t3McpToolPresentation.ts`**（保障 Neon 自动放行）并更新 `AgentContextBudget.test.ts` 与 `agentContextBudget.json`；在 `toolkits/toolSearch/tools.ts:10` 补充 `reader_*` 搜索提示。
   - **S10 剩余品牌与隔离项**：
     - Web 标题、`SidebarChrome` 品牌词（替换 `T3Wordmark` 为 TaskForge Reader）、Desktop 产品名与 about 信息去除上游品牌与来源说明字样；
     - 独立默认 `T3CODE_HOME`（或 Reader 启动脚本显式指向 `~/.taskforge-reader`，绝不写 `~/.t3/userdata`）与正式模式默认关闭产品统计；
     - `scripts/reader/seam-check.ts` 接缝预算检查脚本落地。
3. **从 M0 移出（延后至 M3，需确认 G0-决策 3）**：
   - `reader_open_location`（及 `reader.subscribeUiCommands`）：M0 不做；M3 若实施则采用独立 `PubSub + Stream.rechunk(1) + ThreadViewers.isViewed` 方案。
4. **M0 验收标准增补**：
   - 除 `design-v0.3.md` M0-1 ~ M0-7 外，补充：**M0-8** `reader-code-ref` 在 Web 输入框和已发送消息中渲染为正常芯片（不出现「Unavailable」提示），且 Antigravity（Neon）在 `auto` 模式下调用 `reader_check_anchors` 不触发额外审批弹窗，`AgentContextBudget.test.ts` 通过。

### 5.2 修订后的接缝总表（采用 G0 推荐收敛方案）

> 假设采纳 G0-决策 1（单一 `kind: "reader"` surface）与 G0-决策 2（左栏最大化用全屏覆盖层）。

| 编号 | 阶段 | 真实挂载点（上游文件与位置） | 改什么 | 原预算 | **修订预计行数** |
| --- | --- | --- | --- | ---: | ---: |
| **S1** | M3 | `apps/web/src/components/Sidebar.tsx:3450-3451`<br>`apps/web/src/components/sidebar/SidebarChrome.tsx:80-127` | 挂载 `<ReaderSidebarTabs/>`（仓库阅读/Git）、切换内容体、右上角放左栏最大化按钮（展开时用 Reader 自有 `z-[55]` 全屏覆盖层，不改 `AppSidebarLayout`/`ui/sidebar`） | ≤ 30 | **25–35 行** |
| **S2** | M0 / M3 | `apps/web/src/rightPanelStore.ts:24-129, 373-379, 763-906, 1276-1333, 1510-1513`<br>`apps/web/src/closedViewStore.ts:64-125`<br>`apps/web/src/reopenClosedView.ts:123-170` | 仅增 **1 个** `kind: "reader"` surface（内部 `subkind: "coderef" \| "page" \| "note"`）；泛化 `isPreviewSurface` + `keepSurface`；同步关闭历史校验与恢复 | ≤ 45 | **55–75 行**<br>（若拆 3 个 kind 需 105–160 行） |
| **S3** | M0 / M3 | `apps/web/src/components/RightPanelTabs.tsx:657-817, 1216-1584`<br>`apps/web/src/components/chat/RightPanelSurfaceContent.tsx:111-349`<br>`apps/web/src/components/chat/rightPanelSurfacePreload.ts`<br>`apps/web/src/hooks/useRightPanelActions.ts` | 分发单一 `reader` surface（懒加载 `ReaderPanelRouter`）、泛化 `onKeepSurface`、在 Reader 模式下门控 `useProactivePanels`；**零改动 `PanelLayoutControls.tsx` 与 `ChatRightPanel.tsx`** | ≤ 40 | **40–60 行**<br>（若拆 3 个 kind 需 110–180 行） |
| **S4** | M0 | `apps/web/src/components/ChatMarkdown.tsx:1006-1014, 1754-1760`<br>`apps/web/src/components/chat/MarkdownFileLink.tsx:36-63` | 传递 `(threadId, messageId, linkIndex)` 与 `endLine`；查到 CodeRef 渲染状态芯片，否则回退上游原行为 | ≤ 30 | **20–30 行** |
| **S5** | M0 / M3 | `packages/contracts/src/rpc.ts:2698-2973`<br>`packages/contracts/src/index.ts`<br>`packages/contracts/src/clientRpcPermissions.ts:21-155`<br>`apps/server/src/auth/RpcAuthorization.ts:43-268` | 并入 `ReaderRpcGroup`（新文件 `reader.ts`）+ 登记每个 `reader.*` 方法的权限作用域 | ≤ 5 | **12–25 行**（含权限表） |
| **S6** | M0 | `apps/server/src/ws.ts:1204-1229, 4714-4746, 4819-4879`<br>`apps/server/src/server.ts:784-814, 994-1052` | 以独立第 3 组 `Context.merge` 接入 `ReaderRpcHandlers`；注册 `RefResolverReactor` 与 `ReaderService` Layer | ≤ 10 | **15–25 行** |
| **S7** | M0 / M1 | `apps/server/src/mcp/McpHttpServer.ts:126, 1638, 1669-1686`<br>`packages/shared/src/t3McpToolPresentation.ts:8-95, 134-475`<br>`apps/server/src/mcp/toolkits/toolSearch/tools.ts:10`<br>`apps/server/src/provider/AgentContextBudget.test.ts` + `agentContextBudget.json` | 注册 `ReaderToolkit`（不改 `DIRECT_TOOLS`）；加入 `T3_MCP_TOOLS` 保障 Neon 自动放行；补齐 budget 测试 mock 与快照 | ≤ 10 | **20–35 行** |
| **S8** | M0 / M3 | `apps/web/src/components/composerContextPresentation.tsx:544-655`<br>`apps/web/src/components/chat/UserMessageContextChips.tsx:542-572`<br>`apps/web/src/components/chat/TimelineUserMessageRow.tsx:815-848` | 允许 `UnknownContextRecord` 透传给自定义 presenter，为 `reader-code-ref`（M0）与 `reader-note`（M3）注册正向芯片展示；不改 `contracts` | ≤ 30 | **25–35 行** |
| **S11** | M3 | `apps/web/src/components/ChatView.tsx:4018-4644` | 在 `[data-chat-column]` 内按 `!embedded` 包裹 `<ReaderCenter>`，实现对话流与展开阅读视图切换 | ≤ 20 | **6–12 行** |
| **S12** | M3 | `apps/web/src/components/chat/MessagesTimeline.tsx:755-756, 827-833, 2050`<br>`apps/web/src/components/chat/MessagesTimeline.logic.ts:569-732, 3046-3201` | 在 `useIncrementalTimelineRows` 与 `useStableRows` 之间合并 `kind: "reader-card"` 行并分发渲染 | ≤ 20 | **12–20 行** |
| **S10** | M0 | 品牌文案、桌面应用标识、默认关闭统计（图标已由 PR #1 完成） | 单独计数，不计入功能接缝预算 | 单独 | 单独计数 |

**修订后接缝预算建议**：
- **M0 功能接缝（S2/S3/S4/S5/S6/S7/S8）**：预计 **187–260 行** → 原 120 行预算因设计稿遗漏了 `closedViewStore`/`reopenClosedView`、`RpcAuthorization`、`ws.ts` 分组、`t3McpToolPresentation`、`AgentContextBudget` 与 Web 端 `UnknownContextRecord` 破损芯片修复而偏紧；**建议 M0 预算调整为 ≤ 260 行，M3 累计调整为 ≤ 340 行**（若采纳 S2/S3 单一 `reader` surface 与 S1 覆盖层方案，实际可稳控在 **~230–310 行**）。

---

## 6. 发现的设计风险（按严重度排序）

| 优先级 | 风险 | 证据与后果 | 缓解措施 |
| --- | --- | --- | --- |
| **R1（最高）** | **接缝预算击穿 + 三大高频文件合并冲突** | `ws.ts`（43 次/11 天）、`Sidebar.tsx`（42 次）、`ChatView.tsx`（40 次）变动极快；右栏 6 处穷举 + 左栏 `z-10/z-50` 冲突若按原稿拆 3 个 tab kind + 改 4 个侧栏文件，总接缝将达 350–500 行，同步上游极易冲突。 | ① 右栏合并为单一 `kind: "reader"` surface；② 左栏最大化用 `z-[55]` 全屏覆盖层；③ `ws.ts` 独立第 3 组 `Context.merge`；④ M0 落地 `seam-check.ts`。 |
| **R2（高）** | **Neon（Antigravity）运行与工具调用的多重隐性门槛** | ① 漏登 `T3_MCP_TOOLS` 会导致 Neon 每次调 `reader_*` 弹窗审批；② `deferred-proxy` 受 8KB schema 与 ~10KB 工具返回上限约束；③ `antigravity.enabled` 默认 `false`，独立 `T3CODE_HOME` 不共享登录态；④ `gemini-4-neon` 依赖实时 ACP 会话及账号权限，若账号无权会直接报错。 | ① S7 必登 `T3_MCP_TOOLS`；② 严格控制 `reader_*` 工具数量与 schema/返回体大小（分页返回）；③ Wiki 生成任务走 Orchestration-V2（不走 `TextGeneration`），启动前预检 provider 状态并给出清晰引导/可切换模型兜底。 |
| **R3（高）** | **Web 端未知上下文芯片「静默破损」与多 Provider Skill 分裂** | ① Web 端 `asKnownContextRecord` 会把 `reader-code-ref` / `reader-note` 显示成灰色「Unavailable」错误芯片，严重破坏追问体验；② `.agents/skills/` 不被 Claude Code 扫描，仅放 `.agents/skills/reader` 会让 Claude 会话漏掉指引。 | ① M0 必须通过 S8 在 Web 两处 registry 注册 `reader-code-ref` 展示；② Reader 引导优先走内置 orchestration instructions 或同时提供 `.agents/skills/reader` 与 `.claude/skills/reader`。 |
| **R4（中）** | **Mermaid 可点击图需重写封装层** | 上游实际用 `pele ^1.8.0` 且 `MermaidDiagram.tsx` 用 `<button>` + DOMPurify 阻断了所有节点链接与点击，无法直接用于 §11.6 可点击架构/链路图。 | M3 基于 `pele/lazy` 新建非 `<button>` 的 `ReaderDiagram` 组件，通过 SVG `data-id`/节点 `<g>` 事件委托实现点击跳转，保持 DOMPurify 安全过滤。 |
| **R5（中）** | **流式事件丢失与 `AgentContextBudget` CI 阻断** | ① Effect Atom 订阅流不加 `Stream.rechunk(1)` 会丢弃同一 chunk 内的中间进度/UI 事件；② 新增 MCP 工具会突破 `agentContextBudget.json` 快照导致单测失败。 | ① 所有 `reader.subscribe*` 客户端订阅强制 `Stream.rechunk(1)`；② S7 同步更新 `AgentContextBudget.test.ts` 与 `agentContextBudget.json` 并压缩工具描述字数。 |
| **R6（低）** | **手动图标导出脚本与残留品牌引用** | PR #1 删除 `text.svg`/`annotations.svg`/`cloud-*.svg` 后，手动脚本 `scripts/export-android-icons.ts` 仍引用旧名；`apps/desktop` 尚有 `T3 Code` 字符串。 | 不阻塞 M0，在 S10 品牌清理或后续图标脚本维护时一并更新。 |

---

## 7. 待 Stephen 拍板的问题

> 以下 4 项均由本次 G0 核实新发现，每项可独立阅读与决定；若你赞同推荐方案，直接确认「全按推荐执行」即可。

### G0-决策 1：右栏新增的代码引用、关联页面、笔记标签，合并为 1 种底层类型还是保持 3 种？

- **证据与发生了什么**：核查上游源码发现，右栏的标签种类在 6 个核心文件里都要逐一列出（包括标签存储、关闭历史、重新打开已关闭标签、标签栏图标/标题、面板内容分发和预加载）。此外，上游的「预览/保留」机制只写死给了普通文件标签。如果按原稿加 3 种独立标签，仅右栏就会改动 215–340 行上游代码，直接超出整个 M0（120 行）甚至 M3（300 行）的改动预算。
- **原来的要求**：在右栏新增 `reader-coderef`、`reader-page`、`reader-note` 三个独立标签类型，总改动控制在 85 行内。
- **这次提议改了什么**：在上游只注册 **1 个** `reader` 标签类型，里面再自己区分是代码引用、关联页面还是笔记；界面上看、拖拽、固定、关闭、重开的效果与 3 种类型完全一模一样，只是把上游改动量从 ~215–340 行压回 ~95–135 行。
- **不扩大范围的最小方案**：保持 3 个独立标签类型不变，把 M0 改动预算调高到 ~320 行、M3 调高到 ~450 行。
- **接受和拒绝的后果**：
  - 接受 → 界面体验零差别，以后跟上游同步时右栏冲突减少约三分之二；代价是 Reader 内部多一层轻量路由分发。
  - 拒绝 → 上游 6 个高频文件都要多写 3 倍分支，未来每次升级上游 T3 都要反复解冲突。
- **推荐：接受（合并为 1 种底层 `reader` 标签类型）。** 同样体验，冲突面缩小三分之二。

### G0-决策 2：左栏「仓库阅读 / Git」页签最大化时，用全屏浮层还是直接拉宽上游左栏？

- **证据与发生了什么**：核查发现上游左栏的层级比右上角按钮、底部终端、悬浮预览窗都要低（z-10 对 z-45~50），而且上游把左栏最大宽度硬限制在「窗口宽度减去 640 像素」。如果直接拉宽上游左栏，必须改动 4 个高频上游文件（~70–115 行），否则最大化时右上角按钮和终端会盖在左栏上面。
- **原来的要求**：左栏两个页签支持最大化（变成全屏导览树或全屏 PR 列表），只改 `Sidebar.tsx` 且不超过 30 行。
- **这次提议改了什么**：点左栏最大化按钮时，由 Reader 在最顶层展开一个全屏视图来展示全屏导览树或全屏 PR 列表，按 Esc 或点选任一项就退出并回到中栏；完全不动上游侧栏的宽度限制和布局文件，上游改动保持在 35 行以内。
- **不扩大范围的最小方案**：改造上游 `AppSidebarLayout.tsx`、`ui/sidebar.tsx` 等 4 个文件并扩大接缝预算。
- **接受和拒绝的后果**：
  - 接受 → 视觉和操作效果完全满足全屏导览树/PR 列表，且避开上游高频布局文件冲突；代价是全屏切换为浮层切换而非侧栏平滑拉伸动画。
  - 拒绝 → 可以做侧栏原地拉宽，但改动量大 3 倍且未来上游调整侧栏布局容易冲突。
- **推荐：接受（使用顶层全屏浮层实现左栏最大化）。** 稳妥避开层叠冲突和高频布局文件。

### G0-决策 3：M0 阶段是否先不做「让 AI 主动打开右栏代码位置（`reader_open_location`）」？

- **证据与发生了什么**：设计稿把 `reader_open_location` 标为 M0 可选，取决于能否直接照搬上游浏览器的推送机制。核查发现上游浏览器的推送与 Playwright 网页标签深度绑定，不能直接借用；要做就需要新建一条独立的推送通道、客户端订阅和用户开关（虽有成熟范式可照抄，但会增加额外改动面）。
- **原来的要求**：G0 核实上游推送路径后，决定 M0 做不做 `reader_open_location`。
- **这次提议改了什么**：M0 先专注做完「点击引用高亮区间 + 四级过期状态 + 选中追问」，把 `reader_open_location` 放到 M3 与其他交互体验一起做。
- **不扩大范围的最小方案**：M0 同步新增一条推送通道实现 `reader_open_location`（额外增加约 25 行上游改动与一套订阅测试）。
- **接受和拒绝的后果**：
  - 接受 → M0 更聚焦、更快进入真实试用验证核心体验；代价是 M0 里 AI 还不能替你自动翻开右栏，需要人自己点链接。
  - 拒绝 → M0 就能体验 AI 自动翻开代码，但 M0 范围和联调复杂度增加。
- **推荐：接受（M0 不做，留到 M3）。** 先把人点链接和选中追问的体验打磨到极致。

### G0-决策 4：独立数据目录下，Antigravity（Neon）的账号登录怎么处理？

- **证据与发生了什么**：Reader 使用独立数据目录（`T3CODE_HOME`，默认不碰你正在用的 `~/.t3/userdata`）。核查发现：本地 Codex 和 Claude 会自动共享你现有的登录态，但 Antigravity 把账号凭证和开关单独存在各自数据目录里（且默认关闭）。因此 Reader 首次启动后，Neon 不会自动处于已登录状态。
- **原来的要求**：使用独立数据目录保护现有官方 T3 数据，同时默认由 Neon 生成 Wiki。
- **这次提议改了什么**：在 Reader 启动指引里说明首次打开时手动开启 Antigravity 并登录一次 Google 账号，完全不读取或复制 `~/.t3/userdata` 里的任何凭证文件。
- **不扩大范围的最小方案**：提供一个辅助脚本，只读复制官方目录里的 Antigravity 凭证到 Reader 数据目录。
- **接受和拒绝的后果**：
  - 接受 → 最安全，彻底隔离官方 T3 与 Reader 的 OAuth 令牌，避免两个进程同时刷新令牌互相顶掉导致官方 T3 掉登录；代价是首次启动要多点一次登录。
  - 拒绝（复制凭证） → 省去一次登录，但双进程共用同一份 OAuth 令牌存在刷新冲突风险。
- **推荐：接受（首次手动开启并登录一次）。** 一次操作换取官方 T3 零风险。

---

## 8. 设计稿修订清单（`design-v0.3` → `v0.3.1` 差异基准）

为保持原始 [design-v0.3.md](./design-v0.3.md) 存档不变，以下列出基于 G0 真实代码核实必须生效的修订条目（后续阶段统一以本节 + `design-v0.3.md` 为准）：

1. **§4.3 / §6.2（S11 路径修正）**：路由文件实为 `apps/web/src/routes/_chat.$environmentId.$threadId.tsx`（非 `_chat.$threadId.tsx`）；`ReaderCenter` 挂载点确定为 `apps/web/src/components/ChatView.tsx:4018-4644`（`!embedded`）。
2. **§4.3 / §6.2（S12 方案确定）**：采用方案 (a)，在 `MessagesTimeline.tsx:755-756`（`LegendList` 数据入口）合并 `kind: "reader-card"` 行并在 `L2050` 分发渲染，不改 `session-logic.ts` 与上游消息数据。
3. **§4.4 / §6.2（S2/S3 收敛）**：右栏新增单一 `kind: "reader"` surface（内部 `subkind`），泛化 `isPreviewSurface` + `keepSurface` + `onKeepSurface`，并同步 `closedViewStore.ts` 与 `reopenClosedView.ts`；确认 `PanelLayoutControls.tsx` 与 `ChatRightPanel.tsx` 零改动。
4. **§4.2 / §6.2（S1 左栏最大化方案）**：页签栏挂 `Sidebar.tsx:3450-3451`，最大化按钮挂 `SidebarChrome.tsx:80-97`，最大化展开采用 `z-[55]` 全屏覆盖层，不改 `AppSidebarLayout.tsx` / `ui/sidebar.tsx`。
5. **§4.5 / §11.9（Wiki 生成与 Neon 通道修正）**：明确 Wiki 起草经 **Orchestration-V2 会话**（禁止走 `TextGeneration`），默认 `providerInstanceId = "antigravity"`、`model = "gemini-4-neon"`；`reader_*` 工具须同步登记 `packages/shared/src/t3McpToolPresentation.ts` 且控制 schema ≤ 8KB / 返回体精简分页。
6. **§6.1 / §6.10 / §11.6（Mermaid 依赖修正）**：明确依赖为 `pele ^1.8.0`（`pnpm-workspace.yaml:83`）；可点击图需基于 `pele/lazy` 新建非 `<button>` 组件，不能直接复用 `MermaidDiagram.tsx`。
7. **§6.2（S5/S6/S7/S8 隐藏必改项与预算修正）**：
   - S5 增加 `clientRpcPermissions.ts` / `RpcAuthorization.ts` 权限登记；
   - S6 明确 `ws.ts` 采用独立第 3 组 `Context.merge` + `server.ts` Layer 注入；
   - S7 增加 `t3McpToolPresentation.ts`、`AgentContextBudget.test.ts` 与 `agentContextBudget.json`；
   - S8 明确需修复 Web 端 `UnknownContextRecord` 渲染为「Unavailable」的问题；
   - 功能接缝总预算调整为 **M0 ≤ 260 行、M3 累计 ≤ 340 行**（不含 S10）。
8. **§6.3（`RefResolver` 挂接方案确定）**：采用独立 `RefResolverReactor` 订阅 `OrchestratorV2.streamDomainEvents`（`checkpoint.captured` 主触发 + `turn-item.updated` 兜底），直接复用 `refs/t3/orchestration-v2/checkpoints/...`。
9. **§6.8（外部 MCP 挂载事实修正）**：明确官方 T3 外部 MCP 挂载由 `settings.mcpServers` → `resolveAgentTools` → `ProviderSessionManager` 提供（`AgentMcpServers.ts` 仅为设置页只读导入器）。
10. **§6.9（隔离环境变量与登录态修正）**：环境变量更正为 **`T3CODE_HOME`**（非 `T3_HOME`）；记录 Antigravity 与托管 Codex 在独立目录下需重新启用并登录。
11. **§6.2（Skills 跨 Provider 兼容修正）**：记录 Claude Code 不扫描 `.agents/skills/`，Reader 技能需同时提供 `.claude/skills/reader` 或通过内置 orchestration instructions 注入。
