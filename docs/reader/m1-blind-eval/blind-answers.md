# Blind answers

## Q1. 在 taskforge-mvp 中，HTTP 引擎解析 Bearer 令牌、校验组件身份头与协议版本的统一鉴权函数在哪个文件及大致行号范围？它对 `proxy` 主体做了什么额外限制？

### Run 1

#### Candidate A

统一鉴权函数为 `authenticate(req, r)`，位于 `src/engine.ts:667-687`：除 `health` 接口外，从 `Authorization: Bearer <令牌>` 解析主体 `Principal`（无令牌或不识别返回 401 `unauthorized`）；对 `firstmate` 和 `workstation` 主体，强制校验 `x-tf-component` 请求头必须等于主体类型（不匹配返回 409 `incompatible_version`），并调用 `validateProtocol` 校验 `x-tf-protocol` 与 `x-tf-version`（`src/engine.ts:678-682`），同时校验部署身份与平台约束（`src/engine.ts:683-685`）。

对 `proxy` 主体做了两层额外限制：

1. 路由权限限制（`src/engine.ts:673-677`）：`proxy`（无人执行模式代理）只能读取和做决定；若路由未显式允许 `proxy`，则 `GET` 请求须满足该路由允许 `person`，写操作仅限 `r.op` 属于 `PROXY_OPS`，否则返回 403 `forbidden`。
2. 写操作动态授权校验（`src/engine.ts:711-715`）：在 `handle` 中，当 `proxy` 发起 `POST` 请求时，先执行 `unattended.assertProxyEnabled(who)` 确认无人执行代理处于启用态；对除 `request_decide` 外的 `PROXY_OPS`，还须调用 `unattended.requireProxy(who, String(args.id), args.note ?? args.reason)` 核对授权覆盖该 Task 及理由（待办则由 `request_decide` 按请求所属 Task 核对）。

#### Candidate B

HTTP 引擎按令牌认人的统一鉴权函数是 `src/engine.ts` 中的 `authenticate`（令牌指纹定义与存储位于 `src/identity.ts`，除 `GET /health` 外每次请求都需携带令牌）。现有顶层文档未展示 `src/engine.ts` 的具体源码，因此无法确认该函数的精确行号范围，也无法看到其对组件身份头、协议版本以及 `proxy` 主体在鉴权函数内部所做的具体限制条件。从架构愿景与不变量可知，`proxy`（代理批准人）仅属于受限无人代理角色，不能自报身份，仅能在无人执行模式下经服务器待办产生授权（例如在现场修复中只能批准动作全部属于重启工位、重启引擎、复检的方案）。

### Run 2

#### Candidate A

根据顶层文档，HTTP 引擎按令牌认人的统一鉴权函数是 `src/engine.ts` 中的 `authenticate`（配合 `src/identity.ts`，后者仅存令牌指纹并区分本人、Firstmate、工位、代理与修复程序；除 `GET /health` 外请求均须携带令牌）。但顶层文档未给出 `authenticate` 的具体行号范围，也未披露其校验组件身份头、协议版本以及对 `proxy` 主体在鉴权函数内部所做的具体限制细节；在高层规则中，仅明确代理批准人（`proxy`）受限于无人执行模式下的受限批准范围（例如现场修复中仅允许批准动作全部属于重启工位、重启引擎、复检的方案）。

#### Candidate B

统一鉴权函数是 `authenticate(req, r)`，位于 `src/engine.ts:667-687`。除 `health` 外，它会解析 `Authorization: Bearer <令牌>` 获取 `Principal`（缺失或不识别抛 401 `unauthorized`），对 `firstmate`/`workstation` 校验 `x-tf-component` 与主体一致（否则 409 `incompatible_version`）并调用 `validateProtocol` 校验 `x-tf-protocol` 和 `x-tf-version`（`src/engine.ts:678-682`），同时校验部署身份与平台匹配（`src/engine.ts:683-685`）。

对 `proxy`（无人执行模式代理）的额外限制：

1. 在 `authenticate` 中（`src/engine.ts:673-677`），`proxy` 只能读取和做决定：仅当路由显式允许 `proxy`，或为 `GET` 且允许 `person`，或为非 `GET` 且操作属于 `PROXY_OPS` 时才放行，否则抛 403 `forbidden`。
2. 在 `handle` 中（`src/engine.ts:711-715`），对 `proxy` 发起的 `POST` 请求还强制校验 `unattended.assertProxyEnabled(who)`；除 `request_decide`（由其按请求所属 Task 核对）外，所有 `PROXY_OPS` 均须通过 `unattended.requireProxy(who, String(args.id), args.note ?? args.reason)` 核验授权覆盖该 Task 及审批理由。

### Run 3

#### Candidate A

根据顶层文档，HTTP 引擎按令牌认人的统一鉴权函数是 `src/engine.ts` 中的 `authenticate`（令牌指纹定义与存储位于 `src/identity.ts`，除 `GET /health` 外每次请求均需携带令牌）。从战略与不变量文档可知，服务器按令牌指纹区分本人、Firstmate、工位、代理（`proxy`）与修复程序并拒绝自报身份，代理批准人仅限无人执行模式下受限使用（例如现场修复中只能批准动作全部属于重启工位、重启引擎、复检的方案）。但当前仅查阅了顶层文档，未查看 `src/engine.ts` 源码，因此无法确认 `authenticate` 的具体行号范围、组件身份头与协议版本校验细节，以及该函数内部对 `proxy` 主体施加的具体代码级额外限制。

#### Candidate B

统一鉴权函数是 `authenticate(req, r)`，位于 `src/engine.ts:667-687`。除 `health` 接口直接返回 `null` 外，它从 `Authorization: Bearer <令牌>` 解析 `Principal`（缺失或无效返回 401 `unauthorized`），对 `firstmate` 和 `workstation` 校验 `x-tf-component` 请求头与身份一致（否则 409 `incompatible_version`）并调用 `validateProtocol` 校验 `x-tf-protocol` 和 `x-tf-version`，再校验部署标识与平台要求（`src/engine.ts:668-685`）。

对 `proxy` 主体的额外限制（`src/engine.ts:673-676`）：`proxy` 只能访问三类接口——路由 `allowed` 显式列出 `proxy`、`GET` 请求且路由允许 `person`（读取权限等同本人），或非 `GET` 写操作属于 `PROXY_OPS` 集合；否则抛出 403 `forbidden`。此外，在 `handle` 中（`src/engine.ts:711-715`），`proxy` 发起 `POST` 请求时还会额外检查 `unattended.assertProxyEnabled(who)`，并对除 `request_decide` 外的 `PROXY_OPS` 调用 `unattended.requireProxy` 核对授权范围与理由。

## Q2. `tf_ops` 工具在哪个文件注册？执行具体子动作前，由哪一行逻辑阻止未声明字段传入？

### Run 1

#### Candidate A

`tf_ops` 工具注册在 `firstmate/extension/tool-registry.ts`（Firstmate Pi 插件的工具登记文件）。架构愿景明确要求工具与接口在修改状态前直接拒绝未知字段，但现有顶层文档未包含 `firstmate/extension/tool-registry.ts` 的源码，因此无法确认阻止未声明字段传入的具体代码行号与实现逻辑。

#### Candidate B

`tf_ops` 工具注册在 `firstmate/extension/tool-registry.ts:878-966`（通过 `defineTool({ name: "tf_ops", ... })` 定义）。

在 `execute` 回调分发到具体处理器 `opsHandlers[p.action]`（`firstmate/extension/tool-registry.ts:964`）之前，由第 963 行的 `checkActionFields("tf_ops", OPS_FIELDS, p)`（`firstmate/extension/tool-registry.ts:961-965`）按 `OPS_FIELDS` 白名单校验入参，阻止未声明字段传入。

### Run 2

#### Candidate A

`tf_ops` 工具通过 `defineTool({ name: "tf_ops", ... })` 注册在 `firstmate/extension/tool-registry.ts:878-966`。

在 `execute` 回调（`firstmate/extension/tool-registry.ts:961-965`）分发给 `opsHandlers[p.action]`（第 964 行）之前，第 963 行（`firstmate/extension/tool-registry.ts:963-963`）调用 `checkActionFields("tf_ops", OPS_FIELDS, p)`，按动作对应的字段白名单拦截一切未声明字段的传入。

#### Candidate B

顶层文档指出 Firstmate 插件的工具登记位于 `firstmate/extension/tool-registry.ts`，且不变量条目也将多个 `tf_ops` 动作（如 `vault`、`automation`、`task-reset` 等）与该文件关联；架构愿景同时要求「未知字段在改状态前直接拒绝」。但顶层文档未提供源码级行号，因此无法直接确认 `tf_ops` 的具体注册代码位置以及在执行子动作前阻止未声明字段传入的确切代码行与校验逻辑。

### Run 3

#### Candidate A

`tf_ops` 工具通过 `defineTool({ name: "tf_ops", ... })` 注册在 `firstmate/extension/tool-registry.ts:878-966`。

在 `execute` 回调分发具体子动作处理器 `opsHandlers[p.action]`（`firstmate/extension/tool-registry.ts:964-964`）之前，第 963 行调用 `checkActionFields("tf_ops", OPS_FIELDS, p)`（`firstmate/extension/tool-registry.ts:961-965`），按 `OPS_FIELDS` 声明的字段白名单校验入参，阻止任何未声明字段传入。

#### Candidate B

根据目录说明与不变量表，Firstmate Pi 插件的工具注册集中在 `firstmate/extension/tool-registry.ts`（`tf_ops` 的多个子动作如 `vault`、`automation`、`task-reset` 等均由该文件及对应子模块登记与守护）。系统设计原则明确要求“未知字段在改状态前直接拒绝”，但由于当前仅依据顶层文档，未阅读 `firstmate/extension/tool-registry.ts` 及相关子动作源码，无法指出在执行具体子动作前阻止未声明字段传入的确切代码行号或具体校验逻辑语句。

## Q3. 工位侧拦截 Crewmate 空摘要汇报和非法 `acceptance` 数组格式的校验函数位于哪个文件？允许的 `acceptance.status` 枚举值有哪些？

### Run 1

#### Candidate A

根据仓库目录说明，Crewmate 交差工具位于 `worker/extension.ts`，工位侧负责读取、交差的核心文件是 `src/workstation.ts`（独立复核检查在 `src/checks.ts`）。但现有顶层文档未展示上述文件的源码细节，无法确认工位侧拦截空摘要汇报与非法 `acceptance` 数组格式的具体校验函数名、精确位置，以及允许的 `acceptance.status` 枚举值列表。

#### Candidate B

工位侧校验函数位于 `worker/report.ts:1-18`：

- `reportSummary(summary)`（`worker/report.ts:2-6`）对摘要执行 `trim()`，为空时直接抛错拦截空摘要交差。
- `checkAcceptance(acceptance)`（`worker/report.ts:9-18`）在 `acceptance` 非 `undefined` 时校验其必须为数组，且每项须包含非空字符串 `id`、合法 `status` 以及（若提供）字符串类型的 `evidence`。

允许的 `acceptance.status` 枚举值为：`met`、`unmet`、`waived`（`worker/report.ts:11-15`）。

### Run 2

#### Candidate A

相关校验函数位于 `worker/report.ts:1-18`：

- `reportSummary(summary)`（`worker/report.ts:2-6`）：对摘要做 `trim()`，为空字符串时直接抛错拦截 Crewmate 空交差。
- `checkAcceptance(acceptance)`（`worker/report.ts:9-18`）：当 `acceptance` 不为 `undefined` 时，校验其必须是数组，且每项具备非空字符串 `id`、合法 `status` 以及可选的字符串 `evidence`。

允许的 `acceptance.status` 枚举值只有 3 个（`worker/report.ts:14-15`）：`met`、`unmet`、`waived`。

#### Candidate B

顶层文档仅说明 Crewmate 通过 `worker/extension.ts` 的 `tf_report` 写入交差文件，工位侧（`src/workstation.ts`）读取并结合 `src/checks.ts` 独立复核后交回服务器，但并未列出工位侧拦截空摘要汇报与非法 `acceptance` 数组格式的具体校验函数所在文件，也未列出允许的 `acceptance.status` 枚举值，无法仅凭现有顶层文档给出确切位置与枚举清单。

### Run 3

#### Candidate A

根据项目说明，Crewmate 通过 `worker/extension.ts` 提供的 `tf_report` 写入交差文件，工位侧（核心逻辑位于 `src/workstation.ts`，复核逻辑位于 `src/checks.ts`）读取、独立复核并将结果交回服务器。不过，顶层文档未记录拦截 Crewmate 空摘要汇报与非法 `acceptance` 数组格式的具体校验函数名和确切所在文件，也未列出 `acceptance.status` 允许的枚举值集合，需要直接阅读工位交差解析相关源码才能确认。

#### Candidate B

工位侧校验函数位于 `worker/report.ts:1-18`：

- `reportSummary(summary)`（`worker/report.ts:2-6`）对摘要执行 `trim()`，为空时直接抛错拦截空交差；
- `checkAcceptance(acceptance)`（`worker/report.ts:9-18`）在 `acceptance` 非 `undefined` 时校验其必须为数组，且每项必须包含非空字符串 `id`、合法 `status` 以及可选字符串 `evidence`。

允许的 `acceptance.status` 枚举值只有三个：`met`、`unmet`、`waived`（`worker/report.ts:11-15`）。

## Q4. Windows 部署内核中负责阻止并发安装/升级/回滚的互斥锁函数叫什么名字、定义在哪个文件，并被哪些部署入口调用？

### Run 1

#### Candidate A

Windows 工位安装、升级、回退、备份与启停的唯一编排内核位于 `windows-app/crates/taskforge-core`（涉及 `src/deploy.rs` 及 `src/deploy/` 子模块等），对外由原生安装器 GUI 直接调用，命令行与桌面工位更新则经薄门面 `taskforge.ps1` 调用 `taskforge-deploy.exe`。但现有顶层文档未包含 `taskforge-core` 的源码，因此无法确认阻止并发安装/升级/回滚的具体互斥锁函数名称、精确定义文件以及调用它的全部内部部署入口函数。

#### Candidate B

该互斥锁函数名为 `open_deployment_guard`（返回 `DeploymentGuard` 守卫并在安装目录独占打开/锁定 `deployment-change.lock`，Windows 使用 `share_mode(0)`、非 Windows 使用 `try_lock()` 并在 `Drop` 时释放），定义在 `windows-app/crates/taskforge-core/src/deploy/mod.rs:96-122`（函数体在 `windows-app/crates/taskforge-core/src/deploy/mod.rs:107-122`）。

调用该锁的部署入口包括：

1. 安装入口 `execute_install_from_package`（`windows-app/crates/taskforge-core/src/deploy/install.rs:27-43`，第 43 行；由 GUI 全新安装入口 `execute_fresh_install` 在 `windows-app/crates/taskforge-core/src/deploy/install.rs:4-25` 委托调用）。
2. 升级入口 `execute_upgrade_from_package`（`windows-app/crates/taskforge-core/src/deploy/upgrade.rs:20-31`，第 31 行；由快速升级入口 `execute_fast_upgrade` 在 `windows-app/crates/taskforge-core/src/deploy/upgrade.rs:3-18` 委托调用）。
3. 回滚入口 `rollback_role_to_backup`（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-317`，第 317 行；由 GUI 回滚入口 `rollback_to_backup` 在 `windows-app/crates/taskforge-core/src/deploy/rollback.rs:368-378` 委托调用）。
4. 启停等部署生命周期操作亦在 `windows-app/crates/taskforge-core/src/deploy/lifecycle.rs:35-75` 受同一部署互斥锁保护。

### Run 2

#### Candidate A

顶层文档明确 `windows-app/crates/taskforge-core` 是 Windows 安装、升级、回退、备份和启停的唯一编排器（包含 `deploy/`、`process.rs`、`backup.rs`、`payload.rs`、`detect.rs`、`deploy.rs` 等模块），并提到系统托盘与原生桌面端各自以会话级命名互斥量保证单例。但顶层文档未说明部署内核中用于阻止并发安装/升级/回滚的互斥锁函数名称、具体定义文件以及调用该锁的全部部署入口清单。

#### Candidate B

该互斥锁函数名为 `open_deployment_guard(root: &Path)`，定义在 `windows-app/crates/taskforge-core/src/deploy/mod.rs:107-122`（配合 `DeploymentGuard` 及其 `Drop` 实现位于 `windows-app/crates/taskforge-core/src/deploy/mod.rs:96-105`），通过在安装根目录打开 `deployment-change.lock`（Windows 下 `share_mode(0)`，非 Windows 下 `try_lock()`）独占目录以阻止并发变更。

它被以下部署入口调用：

1. 安装入口：`execute_install_from_package`（`windows-app/crates/taskforge-core/src/deploy/install.rs:43-43`，GUI 入口 `execute_fresh_install` 在 `windows-app/crates/taskforge-core/src/deploy/install.rs:4-25` 委托调用）。
2. 升级入口：`execute_upgrade_from_package`（`windows-app/crates/taskforge-core/src/deploy/upgrade.rs:31-31`，快速升级入口 `execute_fast_upgrade` 在 `windows-app/crates/taskforge-core/src/deploy/upgrade.rs:3-18` 委托调用）。
3. 回滚入口：`rollback_role_to_backup`（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:317-317`，GUI 入口 `rollback_to_backup` 在 `windows-app/crates/taskforge-core/src/deploy/rollback.rs:368-378` 委托调用）。
4. 启停生命周期入口：`windows-app/crates/taskforge-core/src/deploy/lifecycle.rs:35-75` 中的启停流程同样先获取该部署互斥锁。

### Run 3

#### Candidate A

该互斥锁函数名为 `open_deployment_guard`，定义在 `windows-app/crates/taskforge-core/src/deploy/mod.rs:107-122`（返回持有锁文件并在 `Drop` 时解锁的 `DeploymentGuard`，见 `windows-app/crates/taskforge-core/src/deploy/mod.rs:96-105`）。它在安装根目录下独占打开 `deployment-change.lock`（Windows 使用 `share_mode(0)`，非 Windows 使用 `file.try_lock()`）以阻止并发部署。

被调用的核心部署入口包括：

1. 全新安装入口 `execute_install_from_package`（由 `execute_fresh_install` 调用）：`windows-app/crates/taskforge-core/src/deploy/install.rs:43-43`（入口见 `windows-app/crates/taskforge-core/src/deploy/install.rs:4-46`）；
2. 原地升级入口 `execute_upgrade_from_package`（由 `execute_fast_upgrade` 调用）：`windows-app/crates/taskforge-core/src/deploy/upgrade.rs:31-31`（入口见 `windows-app/crates/taskforge-core/src/deploy/upgrade.rs:3-35`）；
3. 备份回滚入口 `rollback_role_to_backup`（由 `rollback_to_backup` 调用）：`windows-app/crates/taskforge-core/src/deploy/rollback.rs:317-317`（入口见 `windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-378`）。

#### Candidate B

根据不变量表，`windows-app/crates/taskforge-core` 是 Windows 安装、升级、回退、备份和启停的唯一编排内核（文档提及其中包含 `src/deploy/` 下的 `upgrade.rs`、`backup_ops.rs`、`tools.rs` 以及 `deploy.rs`、`process.rs`、`backup.rs` 等模块），GUI 直接调用，命令行与桌面更新经薄门面调用 `taskforge-deploy.exe`。但顶层文档只提到系统托盘与原生桌面端使用会话级命名互斥量保证单例，未给出部署内核中阻止并发安装/升级/回滚的互斥锁函数名、具体定义文件及其被哪些部署入口调用的完整清单，需查阅 `windows-app/crates/taskforge-core` 源码确认。

## Q5. 在 DBOS 任务工作流返工跳过实现、沿用前序提交时，用来从历史作业表回溯该 `delivery_sha` 实际实现模型的函数名与位置是什么？

### Run 1

#### Candidate A

DBOS 任务工作流定义在 `src/workflow.ts`，服务器侧派活账与历史作业记录维护在 `src/jobs.ts`（用于支撑异模评审与实际模型展示）。但现有顶层文档未展示这两个文件的内部源码，因此无法确认在返工跳过实现、沿用前序 `delivery_sha` 时从历史作业表回溯实际实现模型的具体函数名称与精确位置。

#### Candidate B

该函数名为 `resolveImplementationRef`，定义在 `src/workflow.ts:256-279`（并在 `taskWorkflowImpl` 构建配对评审 `modelPolicy` 时于 `src/workflow.ts:418-420` 调用）。

当内存中的 `current` 未命中当前 `deliverySha`（即返工跳过 `implement` 沿用前序提交）时，该函数查询 `tf.jobs` 表中同一 `workflow_id`、状态为 `done`、`package->>'role'='implementer'`（可选匹配 `targetNode`）且 `result->>'head'` 等于 `deliverySha` 的最新一条记录（`src/workflow.ts:268-274`），提取 `result.modelEvidence?.actual` 并经 `modelIdentity` 校验后返回 `{ jobId, head, model }`（无法识别时回退为 `"unknown"`，`src/workflow.ts:276-278`）。

### Run 2

#### Candidate A

该函数名为 `resolveImplementationRef`，定义在 `src/workflow.ts:256-279`（并在配对评审组装 `modelPolicy` 时于 `src/workflow.ts:418-420` 调用）。

当内存中的 `current` 未命中当前 `deliverySha`（或节点不匹配）时，它会查询历史作业表 `tf.jobs` 中同 `workflow_id`、状态为 `done`、`package->>'role'='implementer'`、可选匹配 `node` 且 `result->>'head'` 等于 `deliverySha` 的最新一条记录，读取 `hit.result.modelEvidence?.actual`（无合法模型标识时回退为 `"unknown"`），返回 `{ jobId, head, model }`（`src/workflow.ts:267-278`）。

#### Candidate B

顶层文档说明 Task 流程定义在 `src/workflow.ts`、服务端派活账位于 `src/jobs.ts`，且强调评审默认采用异于实现的模型、观测页展示实际模型。但顶层文档未记载在 DBOS 任务工作流返工跳过实现并沿用前序 `delivery_sha` 时，从历史作业表回溯该提交实际实现模型的具体函数名与源码位置。

### Run 3

#### Candidate A

根据目录说明与战略文档，Task 的 DBOS 工作流位于 `src/workflow.ts`，服务端派活与历史作业账位于 `src/jobs.ts`；系统要求主体实现评审默认使用异于实现的模型，且观测信息需记录实际模型。然而顶层文档未说明在 DBOS 任务工作流返工跳过实现、沿用前序 `delivery_sha` 时，用来从历史作业表回溯实际实现模型的具体函数名与代码位置，需查看 `src/workflow.ts` 与 `src/jobs.ts` 源码确认。

#### Candidate B

该函数名为 `resolveImplementationRef`，定义在 `src/workflow.ts:256-279`。

当内存中的 `current` 未命中（如返工轮 `implement` 被跳过并沿用前序提交）时，它会查询 `tf.jobs` 表中同 `workflow_id`、状态为 `done`、`package->>'role'='implementer'`、匹配指定 `targetNode`（若提供）且 `result->>'head'` 等于 `deliverySha` 的最新一条记录（按 `updated_at desc limit 1`），读取 `hit.result.modelEvidence?.actual` 返回 `{ jobId, head, model }`（无有效模型标识时回退为 `unknown`）（`src/workflow.ts:267-278`）。在 `taskWorkflowImpl` 为配对评审组装 `modelPolicy` 时于 `src/workflow.ts:418-420` 调用该函数。

## Q6. 请按步骤追踪 Windows 安装包全新安装（`execute_fresh_install` -> `execute_install_from_package`）的核心执行链路：包含哪些前置拦截、校验与组件安装步骤？

### Run 1

#### Candidate A

现有顶层文档未提供 `execute_fresh_install` 与 `execute_install_from_package` 的 Rust 源码，无法还原两函数内部逐行调用顺序与全部分支。依据部署文档与不变量，Windows 发行包全新安装的核心校验与安装步骤包括：1）校验安装包与组件完整性：单文件安装包（`TaskForge-Setup-x64.exe`）强制核验 80 字节 `TFSETUP1` 尾挂与整包 SHA-256，安装前核对 Windows x64 Herdr Desktop 及 `bin\TaskForge-Desktop.exe` 等可执行文件散列；2）前置环境检查：检测 WSL 与 Windows 代码目录的本地改动及 `._*` 残留，读取双端已装记录，并按导出的部署配置确定同机/双机布局及工位模式（Win32 或 WSL2）；3）组件安装与状态落盘：由 `taskforge-core` 统一编排安装服务端、工位代码依赖与桌面端，WSL 服务端以 `state/install.json` 为准并在成功后同步 Windows `state/server.json`，注册登录自启，同时实时落盘脱敏 `run.log` 与 `result.json`；4）托管启动与核验：服务端与工位以 `CREATE_NO_WINDOW` 托管（提权场景经 `Limited` 计划任务降权启动，工位经 `member-launch.ts --no-desktop` 与异步桌面端/`herdr-gpui.exe` 解耦），启动后核对运行时、单实例与提交。具体的内部互斥前置拦截与两函数职责切分在现有文档中未直接可见。

#### Candidate B

Windows 全新安装从 `execute_fresh_install` 到 `execute_install_from_package` 的核心执行链路如下：

1. **入口封装（`windows-app/crates/taskforge-core/src/deploy/install.rs:4-25`）**：`execute_fresh_install` 从 `input.config["windowsRoot"]` 解析安装根目录（缺省 `C:\TaskForge`），将自身可执行文件封装为 `PackageSource::EmbeddedExe`，以 `DeployRole::All` 与默认 `InstallOptions` 调用 `execute_install_from_package`。
2. **清单校验、互斥加锁与重复安装拦截（`windows-app/crates/taskforge-core/src/deploy/install.rs:38-46`、`windows-app/crates/taskforge-core/src/deploy/mod.rs:107-122`）**：
   - 读取 `source.manifest()`，要求 `manifest.kind == "full"`（非 format 2 完整包直接报错拒绝）。
   - 创建安装根目录并调用 `open_deployment_guard(root)` 获取 `deployment-change.lock` 独占锁，防止并发部署。
   - 若包含工位角色（`role.workstation()`）且 `state/workstation.json` 已存在，则阻断安装并提示改用 `upgrade`。
3. **步骤 1（`extract`）SHA-256 校验与暂存（`windows-app/crates/taskforge-core/src/deploy/install.rs:47-57`）**：初始化脱敏 `DeploymentRun` 与临时 `staging_dir(root)`，通过 `source.stage(staging, &manifest, None)` 对包内文件逐一核验 SHA-256 并解压至暂存目录。
4. **步骤 2（`config`）保存配置与安装部署文件（`windows-app/crates/taskforge-core/src/deploy/install.rs:59-66`）**：调用 `write_deploy_config` 写入部署配置，创建 `state/` 目录，并通过 `install_deploy_files(staging, root)` 部署基础设施文件。
5. **步骤 3（`ws-tools`）按角色校验并安装运行组件（`windows-app/crates/taskforge-core/src/deploy/install.rs:68-89`）**：
   - 若包含工位角色：先校验 `manifest.tools.windows` 必须具备 `node`、`git`、`herdr`、`treehouse`、`pi` 五项必需工具（缺失即报错），再遍历安装清单中全部 Windows 工具（`install_windows_tool`）。
   - 若仅服务端角色：仅安装经校验的 Windows `node`（供维护入口使用），并在清单包含 `taskforge-deploy` 时一并安装。

### Run 2

#### Candidate A

顶层文档未展示 `execute_fresh_install` 到 `execute_install_from_package` 的逐行调用链路，但记载了 Windows 安装包安装的核心校验与编排约束：1）前置校验：GUI 与 CLI 入口统一经 `taskforge-core` 校验发行包，原生单文件安装包（`TaskForge-Setup-x64.exe`）强制核对 80 字节 `TFSETUP1` 尾挂与整包 SHA-256；2）目录与状态检查：检测 WSL 与 Windows 代码目录的本地改动及 `._*` 残留，读取 Windows 与 WSL 双端已装记录以跳过未变更工具与依赖锁；3）组件与桌面端安装：按配置选择 Win32 或 WSL2 工位，安装前核对随包 Windows x64 Herdr Desktop 可执行文件散列，按 `--desktop` 打包与散列校验部署 `bin\TaskForge-Desktop.exe`，且 WSL 服务端以 `state/install.json` 为准并在成功后同步 Windows `state/server.json`；4）收尾与观测：实时落盘脱敏 `run.log` 与 `result.json`，托管启停遵循安装目录边界，并在启动后核对运行时、单实例与提交。具体内部函数调用顺序需查阅 `taskforge-core` 源码确认。

#### Candidate B

Windows 全新安装核心执行链路如下：

1. **入口委托**（`windows-app/crates/taskforge-core/src/deploy/install.rs:4-25`）：`execute_fresh_install` 从 `input.config["windowsRoot"]` 读取安装目录（默认 `C:\TaskForge`），将当前可执行文件路径包装为 `PackageSource::EmbeddedExe`，以 `DeployRole::All` 和默认 `InstallOptions` 调用 `execute_install_from_package`。
2. **前置拦截与互斥锁**（`windows-app/crates/taskforge-core/src/deploy/install.rs:38-46`）：
   - 读取清单 `source.manifest()`，若 `manifest.kind != "full"` 直接报错拒绝（要求 format 2 完整包）；
   - 创建安装根目录并调用 `open_deployment_guard(root)`（`windows-app/crates/taskforge-core/src/deploy/mod.rs:107-122`）获取 `deployment-change.lock` 防止并发部署；
   - 若包含工位角色且 `state/workstation.json` 已存在，拦截并提示改用 `upgrade`。
3. **初始化部署运行追踪**（`windows-app/crates/taskforge-core/src/deploy/install.rs:47-51`）：收集密钥用于脱敏并创建 `DeploymentRun`（`install`）。
4. **步骤 1 `extract`（暂存与 SHA-256 校验）**（`windows-app/crates/taskforge-core/src/deploy/install.rs:50-57`）：创建 `staging_dir(root)`，调用 `source.stage(staging, &manifest, None)` 解压并逐文件完成 SHA-256 散列校验。
5. **步骤 2 `config`（落盘配置与部署文件）**（`windows-app/crates/taskforge-core/src/deploy/install.rs:59-66`）：调用 `write_deploy_config` 写入 `config/deploy.json`，创建 `state/` 目录，再调用 `install_deploy_files(staging, root)` 复制部署文件。
6. **步骤 3 `ws-tools`（按角色校验并安装运行组件）**（`windows-app/crates/taskforge-core/src/deploy/install.rs:68-89`）：
   - 包含工位角色时，先强制校验清单包含 `node`、`git`、`herdr`、`treehouse`、`pi` 五项必需 Windows 工具，随后安装清单中的全部 Windows 工具（`install_windows_tool`）；
   - 纯服务端宿主机则安装校验过的 Windows `node`，若清单含 `taskforge-deploy` 一并安装。

### Run 3

#### Candidate A

Windows 安装包全新安装的核心执行链路如下（`windows-app/crates/taskforge-core/src/deploy/install.rs:4-89`）：

1. **入口封装（`execute_fresh_install`，`windows-app/crates/taskforge-core/src/deploy/install.rs:4-25`）**：从 `input.config["windowsRoot"]` 读取安装根目录（默认 `C:\TaskForge`），将 `exe_path` 包装为 `PackageSource::EmbeddedExe`，以 `DeployRole::All` 和 `InstallOptions::default()` 调用 `execute_install_from_package`。
2. **前置拦截与互斥加锁（`windows-app/crates/taskforge-core/src/deploy/install.rs:38-46`）**：
   - 读取安装包清单并校验 `manifest.kind == "full"`，非完整包直接拒绝（「全新安装需要 format 2 的完整包」）；
   - 创建安装根目录并调用 `open_deployment_guard(root)` 获取 `deployment-change.lock` 独占锁（`windows-app/crates/taskforge-core/src/deploy/mod.rs:107-122`）；
   - 若包含工位角色且 `state/workstation.json` 已存在，拦截并返回错误提示改用 `upgrade`。
3. **步骤 1 `extract` — 解压暂存与 SHA-256 校验（`windows-app/crates/taskforge-core/src/deploy/install.rs:47-57`）**：初始化带密钥脱敏的 `DeploymentRun` 日志，创建暂存目录 `staging_dir(root)`，调用 `source.stage(staging, &manifest, None)` 解压并逐文件核验 SHA-256。
4. **步骤 2 `config` — 写入配置与部署文件（`windows-app/crates/taskforge-core/src/deploy/install.rs:59-66`）**：调用 `write_deploy_config` 写入部署配置，创建 `state` 目录，并调用 `install_deploy_files(staging, root)` 安装部署文件。
5. **步骤 3 `ws-tools` — 校验并安装运行组件（`windows-app/crates/taskforge-core/src/deploy/install.rs:68-89`）**：
   - 工位角色分支：先校验清单 `manifest.tools.windows` 必须包含 `node`、`git`、`herdr`、`treehouse`、`pi` 五项必需工具，随后遍历清单安装全部 Windows 工具；
   - 纯服务端角色分支：安装经校验的 Windows `node`（供维护入口使用），若清单包含 `taskforge-deploy` 则一并安装。

#### Candidate B

根据顶层部署说明与不变量表，Windows 安装包全新安装的核心高层链路涵盖以下关键阶段：1）发行包与完整性校验：`taskforge-core` 统一校验发行包，单文件安装包（`TaskForge-Setup-x64.exe`）强制校验 80 字节 `TFSETUP1` 尾挂与整包 SHA-256，桌面端组件（Windows x64 Herdr Desktop 及按 `--desktop` 打包的 `bin\TaskForge-Desktop.exe`）安装前核对可执行文件散列；2）前置检测与记录比对：检查 WSL 与 Windows 代码目录是否存在本地改动及 `._*` 残留，并读取双端已装记录以跳过未变工具与依赖锁；3）组件安装与状态落盘：按配置部署 WSL 服务端（以 `state/install.json` 为准，成功后同步 Windows `state/server.json`）、Windows 工位（Win32 或 WSL2 模式）、随包桌面端与登录自启（`taskforge.cmd autostart`），全程实时落盘脱敏 `run.log` 与 `result.json`；4）受控启动与核对：以 `CREATE_NO_WINDOW`（当前进程提权时经 `Limited` 计划任务降权）启动服务端与工位，并在启动后核对运行时、单实例与提交号。至于 `execute_fresh_install` 到 `execute_install_from_package` 在源码中的确切逐行拦截顺序与子步骤函数调用链，顶层文档未展开，需核对 `windows-app/crates/taskforge-core` 源码。

## Q7. 请追踪 `taskWorkflowImpl` 执行一个代理节点从准备作业包到超限终止的关键链路：规则包变更如何处理？访问次数上限默认是多少？

### Run 1

#### Candidate A

`taskWorkflowImpl` 执行代理节点的核心链路位于 `src/workflow.ts:281-425`：

1. **初始化与模板/档案冻结（`src/workflow.ts:281-339`）**：在 DBOS 步骤中冻结模板快照（含 `reviewEvidenceVersion: 2`）、加载 Task 并基于目标分支远端尖端读取可信仓库档案（无目标引用时回退 `start_sha` 档案但禁用 `delivery`），随后记录 `workflow_started` 事件。
2. **访问次数上限与超限终止（`src/workflow.ts:358-370`）**：每次循环进入节点 `n` 时递增 `visits[n.id]` 并判断 `v > (n.maxVisits ?? 3)`——**默认访问次数上限为 3 次**。一旦超限，生成 `visitLimitSummary`、写入 `workflow_failed` 事件并直接返回 `{ outcome: "failed", summary }` 终止工作流。
3. **节点状态准备与重试控制（`src/workflow.ts:372-390`）**：对 `agent` 节点，若为 `implementer` 或远端执行器则清空上一轮实现与评审证据状态；判断是否属于配对评审 `isPairedReview`，并按 `attempt` 循环生成唯一 `workerName` 与 `jobId`（若因 `output_format` 重试则置 `retainFormatSession`）。
4. **组装作业包与规则包变更处理（`src/workflow.ts:391-425`）**：
   - 在 `DBOS.runStep` 内合并原始需求与 `requirement_clarified` 事件，构建验收契约 `reportContract`。
   - **规则包变更处理（`src/workflow.ts:403-413`）**：当启用了 `repo.profile?.delivery` 时，派工前实时 `fetchTip` 获取目标分支最新提交（获取失败则抛错阻断），重读目标分支 `profile` 并经 `loadRulesPackage` 计算规则包及 `digest`。若此前已有 `rulesDigest` 且新旧摘要不一致（`pack.digest !== rulesDigest`），写入 `rules_changed` 事件（记录前后提交、前后 digest 及 `changedFiles`，宣告旧复核失效）；同时将最新 `rules` 打入作业包，并注入 `rulesNote` 明确以作业目录 `rules/` 为准（工作区修改同名文件不影响适用规则）。
   - 最后构建 `brief`，在配对评审且无显式路由时调用 `resolveImplementationRef` 回溯 `delivery_sha` 的实际实现模型写入 `modelPolicy`，生成完整自包含的 `JobPackage`（`src/workflow.ts:414-425`）。

#### Candidate B

现有顶层文档未展示 `src/workflow.ts` 中 `taskWorkflowImpl` 的源码，因此无法给出从准备作业包到超限终止的逐行链路，也无法确认节点访问次数上限的默认数值。依据现有文档与不变量，可确定的核心环节为：1）作业包准备与规则校验：每个 Crewmate 作业在创建时按主人和任务范围选取技能手册并固化保存实际派工正文（后续更新手册只影响之后创建的作业）；规则方面由引擎校验规则文件，工位校验规则包摘要和副本，规则内容冲突时协调 agent 暂停该项并请 Captain 决定；2）派工执行与续跑收敛：引擎遵循 DBOS 持久流程规范记活并等待工位领活、独立复核 checks 后交差，同一工位同轮返工可续接原会话（`reviewer` 每次新派工使用新会话），同因无进展熔断与续跑预算冷却由确定性代码控制。关于在途规则包变更的具体代码处理分支与默认访问上限常量，当前文档未直接说明。

### Run 2

#### Candidate A

顶层文档说明 Task 在 `src/workflow.ts` 中作为 DBOS 持久流程按 `config/workflows/*.json` 逐节点执行：服务端准备作业时按主人与任务范围匹配技能手册并保存实际派工正文（更新手册仅影响之后创建的作业）；引擎校验规则文件，工位领活前核对规则包摘要与副本、检查仓库档案的工具/版本/分支与 setup 后再启动 Crewmate，交差前工位独立复核 checks，规则内容冲突时由协调 agent 暂停并请 Captain 决定；系统还以确定性代码实现同因无进展熔断与续跑预算冷却。但顶层文档未呈现 `taskWorkflowImpl` 的完整内部步骤链路，也未给出规则包在途变更的具体代码处理分支以及节点访问次数上限的默认数值。

#### Candidate B

`taskWorkflowImpl` 执行代理节点的关键链路如下（`src/workflow.ts:281-425`）：

1. **前置冻结与开工记账**（`src/workflow.ts:281-339`）：在 `DBOS.runStep` 中加载并冻结模板快照（含 `reviewEvidenceVersion: 2`）、加载任务、读取目标分支可信仓库档案 `repoProfile`（非目标分支来源不启用 `delivery`），写入 `workflow_started` 事件，ADO 任务则同步「进行中」状态。
2. **节点访问次数检查与超限终止**（`src/workflow.ts:358-370`）：每次进入节点累加 `visits[n.id]`，**访问次数上限默认是 `3`**（`n.maxVisits ?? 3`）。若 `v > (n.maxVisits ?? 3)`，立即记录 `workflow_failed` 事件并返回 `{ outcome: "failed", summary }` 终止流程。
3. **代理节点状态重置与重试循环**（`src/workflow.ts:372-390`）：进入 `n.kind === "agent"` 时，若为 `implementer` 或 `executor === "remote"` 则清空前序实现与评审状态；随后进入 `attempt` 循环生成 `workerName`、`runKey` 与子作业号，并在上次因 `output_format` 失败时标记 `retainFormatSession`。
4. **准备作业包与规则包变更处理**（`src/workflow.ts:391-425`）：在 `DBOS.runStep` 中合并 `requirement_clarified` 验收条件与输出契约；若启用了 `repo.profile?.delivery`，派工前先用 `fetchTip` 重拉目标分支最新提交 `base`（拉不到直接报错），重读该提交下的 `profile` 并通过 `loadRulesPackage` 加载规则包及其 `digest`。**规则包变更处理**（`src/workflow.ts:409-412`）：当此前已记录 `rulesDigest` 且新 `pack.digest !== rulesDigest` 时，写入 `rules_changed` 事件（「目标分支规则已变化，旧复核失效」，附带新旧 `commit`/`digest` 与 `changedRulePaths`），并将最新规则包写入作业包 `rules` 字段及 `rulesNote`（指明以作业目录 `rules/` 为准，工作区同名修改不改变适用规则）。最后结合 `buildBrief`、`resolveImplementationRef`（`src/workflow.ts:256-279`、`src/workflow.ts:418-420`）与 `modelPolicy` 拼装完整 `JobPackage`。

### Run 3

#### Candidate A

根据顶层文档与不变量表，DBOS 流程（`src/workflow.ts`）执行代理节点的高层脉络为：1）作业包准备与派工：按模板解释执行节点，创建 Crewmate 作业时按主人与任务范围选取技能手册并保存实际派工正文，由引擎记活（`src/jobs.ts`）、工位领活做仓库档案预检并拉起 Crewmate，交差前由工位独立复核 checks（`planner`/`implementer` 同工位同轮同节点返工可续接原会话，`reviewer` 每次新派工使用新会话）；2）规则包变更处理：不变量规定引擎校验规则文件、工位校验规则包摘要和副本，规则内容冲突时由协调 agent 暂停该项并请 Captain 决定，且更新技能手册只影响之后创建的作业；3）异常与超限终止：战略文档指出系统具备确定性的同因无进展熔断与续跑预算冷却机制。但顶层文档未给出 `taskWorkflowImpl` 源码级完整步骤、在途节点遇到规则包变更时的具体代码分支以及节点访问次数上限的默认数值，需阅读 `src/workflow.ts` 源码确认。

#### Candidate B

`taskWorkflowImpl` 执行代理节点的关键链路如下（`src/workflow.ts:281-425`）：

1. **流程初始化（`src/workflow.ts:281-339`）**：在持久步骤中冻结模板快照（含 `reviewEvidenceVersion: 2`）、加载任务 `loadTask`、按目标分支远端提示读取可信仓库档案 `repoProfile`（无目标引用时即便读到 `start_sha` 档案也禁用 `delivery`），并记录 `workflow_started` 事件（ADO 任务同步将状态更新为 `InProgress`）。
2. **节点循环与超限终止（`src/workflow.ts:363-370`）**：每次进入节点 `n` 时递增 `visits[n.id]` 并与上限比较；**访问次数上限默认是 `3` 次**（`n.maxVisits ?? 3`）。超过上限时，生成 `visitLimitSummary`、写入 `workflow_failed` 事件并返回 `{ outcome: "failed", summary }` 终止工作流。
3. **代理节点状态重置与作业包构建（`src/workflow.ts:372-425`）**：若为 `implementer` 或远端节点，先清空之前的实现/评审状态；进入 `attempt` 重试循环后，在 `DBOS.runStep` 中合并 `requirement_clarified` 验收标准与 `outputSpec` 构建 `reportContract` 与 `brief`，若为配对评审则调用 `resolveImplementationRef` 回溯同 `delivery_sha` 的实际实现模型以组装 `modelPolicy`，最终形成完整 `JobPackage`。
4. **规则包变更处理（`src/workflow.ts:403-413`）**：当 `repo.profile?.delivery` 启用时，派工前通过 `fetchTip` 重新拉取目标分支最新提交 `base`（取不到则抛错），重读 `profile` 并调用 `loadRulesPackage` 计算最新规则包与 `digest`。若已有 `rulesDigest` 且新 `pack.digest !== rulesDigest`，引擎会写入 `rules_changed` 事件（标明「目标分支规则已变化，旧复核失效」，并附带新旧 commit/digest 及 `changedRulePaths` 变更文件列表），再将最新规则包与规则说明注入作业包，指定以作业目录 `rules/` 下的文件为准。

## Q8. 请追踪 Firstmate 发起敏感本地操作（如 `pr_check_scope`、`feedback_send`、`hotfix_apply`）经过 `authorizeLocalOperation` 时的放行与阻断链路。

### Run 1

#### Candidate A

Firstmate 发起敏感本地操作经过 `authorizeLocalOperation`（`firstmate/extension/ops/unattended-gate.ts:13-65`）的放行与阻断链路如下：

1. **操作到工位能力的映射（`workstationCapability`，`firstmate/extension/ops/unattended-gate.ts:13-22`）**：
   - `pr_check_scope`：非取消（`cancel: false`）映射为 `pr_check_scope_decision`；取消操作（`cancel: true`）返回 `undefined`。
   - `feedback_send`：若附带任务评估包（`includesTaskBundle: true`）返回 `undefined`；否则按影响级别分别映射为 `auto_report_blocking`（`blocking`）或 `auto_report_non_blocking`（非阻塞）。
   - `hotfix_apply`：映射为 `signed_hotfix_apply`。
   - `feedback_send_task_bundle`：直接返回 `undefined`。
2. **工位代理能力核验与放行（`firstmate/extension/ops/unattended-gate.ts:37-42`）**：若存在对应 `capability`，确定 `stateDir`（`hotfix_apply` 使用入参 `operation.stateDir`，其余通过 `resolveHotfixRuntimePaths` 解析）并调用 `checkWorkstationUnattendedCapability(stateDir, capability)`；若 `.allowed` 为真，立即返回 `stateDir` 放行代理执行（供调用方落盘审计）。
3. **引擎无人执行模式阻断（`firstmate/extension/ops/unattended-gate.ts:44-54`）**：若未获工位代理授权且 `deps.engine.hasActiveUnattended()` 为真，直接抛出 `CommandRejection`（`code: "local_approval_unattended"`，`rule: "authorization.local_ui"`），阻止无人期间绕过或弹出无人响应的确认框（`pr_check_scope` 返回 `retry: "after_approval"`，其余为 `retry: "never"`）。
4. **无本机交互界面阻断（`firstmate/extension/ops/unattended-gate.ts:55-63`）**：若 `!ctx?.hasUI`，抛出 `CommandRejection`（`code: "local_ui_required"`，`retry: "never"`；对 `hotfix_apply` 额外提示运维终端替代命令）。
5. **退回本机真人确认（`firstmate/extension/ops/unattended-gate.ts:64`）**：两项阻断均未触发时返回 `undefined`，由调用方在桌面端向 Captain 本人弹出交互确认框。

#### Candidate B

相关门控守护位于 `firstmate/extension/ops/unattended-gate.ts`（对应不变量 C14 与 `test/firstmate-unattended-auth-matrix.test.ts`；未直接见到函数源码，以下基于不变量梳理放行与阻断链路）：1）强制本人确认拦截：若 `pr_check_scope` 为取消范围确认，或 `feedback_send` 附带 Task 评估包，均不可走无人值守代理放行，必须遵守 Captain 本人确认边界（入库检查范围本人确认沿用单次本人令牌授权，外发评估包须经反馈卡片或本机确认框本人确认）；2）工位能力精确匹配放行：确认入库检查范围（`pr_check_scope`）、发送阻塞反馈、发送非阻塞反馈（`feedback_send`，省略 `impact` 时 `category=bug` 判为阻塞，其余为非阻塞）与应用签名热补丁（`hotfix_apply`），必须分别持有对应的 `pr_check_scope_decision`、`auto_report_blocking`、`auto_report_non_blocking`（默认关闭，需 Captain 显式配置 `allowAutoReportNonBlocking: true`）或 `signed_hotfix_apply` 工位能力才能代理执行，严禁跨动作使用，代理执行会保留工位审计与飞书通知；3）授权缺失、过期或撤销时的分流：若引擎处于无人执行期间则直接阻断拒绝（不弹出无人可答的确认框），若在交互会话中则降级为经本机界面限时确认后放行。具体的限时参数与内部返回码在现有文档中未直接展示。

### Run 2

#### Candidate A

顶层文档未列出 `authorizeLocalOperation` 函数名及其内部逐行逻辑，但在不变量 C14（守护模块 `firstmate/extension/ops/unattended-gate.ts`）中明确了敏感本地操作的放行与阻断链路：1）按动作严格绑定独立工位能力，禁止跨动作复用——确认入库检查范围需 `pr_check_scope_decision`，发送阻塞反馈需 `auto_report_blocking`，发送非阻塞反馈需 `auto_report_non_blocking`（默认关闭，须 Captain 显式配置 `allowAutoReportNonBlocking: true`），应用签名热补丁需 `signed_hotfix_apply`；2）高敏边界强制排除代理自动放行——凡附带 Task 评估包的反馈外发，或取消入库检查范围确认，均必须走 Captain 本人确认（其中入库检查范围本人确认沿用单次本人令牌授权）；3）代理放行时保留工位审计与飞书通知，且工位端无人值守开关过期自动 fail-closed；4）当工位授权缺失、过期或被撤销时，若引擎处于无人执行期间则直接拒绝（避免弹出无人应答的确认框），若为交互会话则回退到本机界面限时确认后执行。

#### Candidate B

敏感本地操作经 `authorizeLocalOperation`（`firstmate/extension/ops/unattended-gate.ts:32-65`）的放行与阻断链路如下：

1. **动作到工位能力映射**（`workstationCapability`，`firstmate/extension/ops/unattended-gate.ts:13-22`）：
   - `pr_check_scope`：`cancel: false` 映射为 `pr_check_scope_decision`；`cancel: true` 映射为 `undefined`。
   - `feedback_send`：`includesTaskBundle: true` 映射为 `undefined`；否则按 `impact` 映射为 `auto_report_blocking`（`blocking`）或 `auto_report_non_blocking`（非阻塞）。
   - `hotfix_apply` 映射为 `signed_hotfix_apply`；`feedback_send_task_bundle` 映射为 `undefined`。
2. **工位无人值守能力自动放行**（`firstmate/extension/ops/unattended-gate.ts:37-42`）：若存在对应 `capability`，解析工位状态目录 `stateDir`（`hotfix_apply` 直接用 `operation.stateDir`，其余通过 `resolveHotfixRuntimePaths` 解析），调用 `checkWorkstationUnattendedCapability(stateDir, capability)`；若 `.allowed` 为真，直接返回 `stateDir` 供调用方代理放行并记审计。
3. **无能力或未授权时的阻断与本人确认分支**（`firstmate/extension/ops/unattended-gate.ts:44-64`）：
   - 若引擎无人执行模式激活（`deps.engine.hasActiveUnattended()`），抛出 `CommandRejection`（`code: "local_approval_unattended"`, `rule: "authorization.local_ui"`），要求 Captain 在本机界面确认（`pr_check_scope` 返回 `retry: "after_approval"` 及 `pr_check` 下一步建议，其余 `retry: "never"`）。
   - 否则若当前会话无本机交互 UI（`!ctx?.hasUI`），抛出 `CommandRejection`（`code: "local_ui_required"`, `rule: "authorization.local_ui"`, `retry: "never"`），提示在桌面端会话确认（`hotfix_apply` 另提示运维终端命令）。
   - 若非无人模式且具备本机 UI，返回 `undefined`，交由调用方走本机交互确认框由 Captain 本人确认。

### Run 3

#### Candidate A

根据不变量表（由 `firstmate/extension/ops/unattended-gate.ts` 与 `test/firstmate-unattended-auth-matrix.test.ts` 守护），Firstmate 发起 `pr_check_scope`、`feedback_send`、`hotfix_apply` 等敏感本地操作时的放行与阻断链路如下：1）强制本人确认边界拦截：取消入库检查范围确认以及附带 Task 评估包的反馈外发不能走工位代理自动放行，必须遵守 Captain 本人确认边界（入库检查范围的本人确认沿用单次本人令牌授权，反馈与评估包经反馈卡片或本机确认框本人确认）；2）工位能力一对一核验：允许代理的场景按动作严格匹配工位能力——入库检查范围确认需持有 `pr_check_scope_decision`、阻塞反馈需 `auto_report_blocking`、非阻塞反馈需默认关闭的 `auto_report_non_blocking`（需 Captain 显式配置 `allowAutoReportNonBlocking: true`）、签名热补丁需 `signed_hotfix_apply`，禁止跨动作使用；若工位无人值守授权有效且持有对应能力，则代理放行并留存工位审计与飞书通知；3）授权缺失、过期或撤销时的处理：工位端无人值守开关（`state/workstation-unattended.json`）过期自动 fail-closed；无有效工位能力时，若处于引擎无人执行期间则直接阻断拒绝（防止弹出无人可答的确认框），若处于交互会话则回退到本机界面限时确认，经 Captain 确认后执行。函数内部确切的代码分支顺序与超时常量需查看 `unattended-gate.ts` 源码确认。

#### Candidate B

Firstmate 发起敏感本地操作经过 `authorizeLocalOperation`（`firstmate/extension/ops/unattended-gate.ts:13-65`）的放行与阻断链路如下：

1. **动作到工位能力映射（`workstationCapability`，`firstmate/extension/ops/unattended-gate.ts:13-22`）**：
   - `pr_check_scope`：非取消（`cancel: false`）映射为 `pr_check_scope_decision`，取消（`cancel: true`）返回 `undefined`；
   - `feedback_send`：携带评估包（`includesTaskBundle: true`）返回 `undefined`，否则 `impact === "blocking"` 映射为 `auto_report_blocking`，非阻塞映射为 `auto_report_non_blocking`；
   - `hotfix_apply`：映射为 `signed_hotfix_apply`；
   - `feedback_send_task_bundle`：固定返回 `undefined`。
2. **工位无人值守能力自动放行（`firstmate/extension/ops/unattended-gate.ts:37-42`）**：若映射出非空 `capability`，解析工位 `stateDir`（`hotfix_apply` 直接用入参 `stateDir`，其余通过 `resolveHotfixRuntimePaths` 计算），调用 `checkWorkstationUnattendedCapability(stateDir, capability)`；若 `.allowed` 为真，直接返回 `stateDir` 放行，调用方可代理执行并记工位审计。
3. **无授权时的两级阻断（`firstmate/extension/ops/unattended-gate.ts:44-63`）**：
   - 若 `deps.engine.hasActiveUnattended()` 为真（引擎处于无人执行模式），抛出 `CommandRejection`（`code: "local_approval_unattended"`，`rule: "authorization.local_ui"`），要求由 Captain 在本机界面确认（`pr_check_scope` 设 `retry: "after_approval"` 并附下一步建议，其余 `retry: "never"`）；
   - 否则检查 `ctx?.hasUI`，若当前会话无本机交互 UI，抛出 `CommandRejection`（`code: "local_ui_required"`，`retry: "never"`），阻断执行并提示在桌面端确认（`hotfix_apply` 额外提示终端命令）。
4. **回退本人确认（`firstmate/extension/ops/unattended-gate.ts:64-64`）**：若非无人模式且具备本机 UI，返回 `undefined`，由调用方继续走本机交互确认框由 Captain 本人确认。

## Q9. 请追踪一条带 `x-tf-confirmed-state` 或由 `proxy` 发起的审批写请求，从引擎 `handle` 到工作流 `waitForDecision` 经过了哪些层级的绑定与一致性校验？

### Run 1

#### Candidate A

现有顶层文档未展示 `src/engine.ts`（`handle`）与 `src/workflow.ts`（`waitForDecision`）的源码，也未直接出现 `x-tf-confirmed-state` 请求头的说明，因此无法确认该请求头的具体解析格式及从 HTTP 入口到工作流唤醒的逐层代码校验细节。依据架构愿景与不变量，可确认的层级约束包括：1）身份鉴权层：`src/engine.ts` 的 `authenticate` 仅按令牌指纹区分 Captain 本人与 `proxy`（无人代理），拒绝请求自报身份，Firstmate、工位与修复程序无权产生批准；2）`proxy` 角色约束：代理批准人仅在无人执行模式下受限可用（如现场修复仅允许批准动作全部属于重启工位、重启引擎、复检的方案）；3）事务内绑定与一致性校验：引擎在事务内强制核对有效批准，批准绑定当前候选/提交散列与轮次，执行一次即消费，候选或轮次发生变化时立即失效。关于 `x-tf-confirmed-state` 与 `waitForDecision` 之间的精确字段核对链路，当前材料未直接可见。

#### Candidate B

该类审批写请求从引擎入口到工作流消费依次经过三层绑定与一致性校验：

1. **第一层：令牌指纹与路由角色鉴权（`authenticate`，`src/engine.ts:667-687`）**：
   - 校验 `Authorization: Bearer` 并由 `principalOf` 解析主体 `Principal`（拒绝自报身份）。
   - 若主体为 `proxy`，写操作仅限路由显式列出 `proxy` 或操作名位于 `PROXY_OPS`（否则 403 `forbidden`），同时执行部署身份与平台校验。
2. **第二层：引擎 `handle` 层的代理授权与确认状态快照核验（`src/engine.ts:711-727`）**：
   - **对 `proxy` 的 POST 请求（`src/engine.ts:711-715`）**：调用 `unattended.assertProxyEnabled(who)` 校验无人执行代理已启用；对非 `request_decide` 的 `PROXY_OPS`，进一步调用 `unattended.requireProxy(who, String(args.id), args.note ?? args.reason)` 核对授权覆盖目标 Task 及理由。
   - **对携带 `x-tf-confirmed-state` 的请求（`src/engine.ts:717-727`）**：强制要求主体必须是 `person`、方法为 `POST` 且具备 `args.id`（否则 400 `bad_confirmation`）；解码并解析请求头中的预期状态 JSON；实时读取 `ops.taskDetail(String(args.id), true)` 计算当前 `confirmedState(current)` 并严格比对，不一致则直接返回 409 `stale_confirmation` 阻止基于过期状态的审批。
3. **第三层：DBOS 工作流事务级四重绑定校验（`waitForDecision`，`src/workflow.ts:297-308`）**：
   - 工作流在 `DBOS.runStep(..., { name: "decision:validateBinding" })` 事务步骤中重查当前 Task，逐一校验：
     - `current?.workflow_id === wf`（绑定当前工作流实例）；
     - `current.delivery_sha === decision.head`（绑定当前交付候选提交）；
     - `decision.epochTopic === await controlEpochTopic(pool, taskId, wf, topic)`（绑定当前控制纪元/轮次）；
     - 若为代理决策（`decision.proxy`），调用 `grantActive(decision.proxy.grantId, current.owner!, taskId)` 校验代理授权仍处于有效状态。
   - 任一条件不满足则忽略该决策并继续循环等待。

### Run 2

#### Candidate A

该类审批写请求从引擎到工作流共经过三层绑定与一致性校验：

1. **第一层：HTTP 令牌指纹鉴权与角色边界**（`src/engine.ts:667-687`、`src/engine.ts:694-700`）：`handle` 匹配路由后调用 `authenticate`，通过 Bearer 令牌解析不可自报的 `Principal`；若为 `proxy`，写操作仅限路由明确允许 `proxy` 或属于 `PROXY_OPS`（否则 403 `forbidden`），并核验部署身份与平台。
2. **第二层：`handle` 层的代理有效性与确认状态一致性校验**（`src/engine.ts:711-727`）：
   - 对 `proxy` 发起的 `POST` 请求（`src/engine.ts:711-715`）：先调 `unattended.assertProxyEnabled(who)` 确认无人代理处于启用态；对除 `request_decide` 外的 `PROXY_OPS` 调 `unattended.requireProxy(who, String(args.id), args.note ?? args.reason)` 核对授权是否覆盖该 Task 与理由（待办则由 `request_decide` 按所属 Task 核对）。
   - 对带 `x-tf-confirmed-state` 的请求（`src/engine.ts:717-727`）：强校验必须是 `person` 发起的 `POST` 且有 `args.id`（否则 400 `bad_confirmation`），解码解析 JSON 期望状态后，实时读取 `ops.taskDetail(String(args.id), true)` 并与 `confirmedState(current)` 序列化比对；若状态已变化则抛 409 `stale_confirmation` 拒绝，避免过期确认。
3. **第三层：DBOS 工作流 `waitForDecision` 事务内强绑定校验**（`src/workflow.ts:297-308`）：收到决策消息后，在 `DBOS.runStep(..., { name: "decision:validateBinding" })` 中重读当前 Task，同时核对四项：
   - `current?.workflow_id === wf`（流程实例一致）；
   - `current.delivery_sha === decision.head`（候选提交一致）；
   - `decision.epochTopic === await controlEpochTopic(pool, taskId, wf, topic)`（控制纪元/轮次一致）；
   - 若带 `decision.proxy`，必须满足 `await grantActive(decision.proxy.grantId, current.owner!, taskId)`（代理授权仍有效）。
     任一项不满足即忽略该消息并继续等待。

#### Candidate B

顶层文档未提及 `x-tf-confirmed-state` 请求头，也未展示从引擎 `handle` 到工作流 `waitForDecision` 的逐层调用与字段校验实现。就顶层文档已明确的高层不变量而言：1）入口鉴权层：服务端仅按令牌指纹识别身份（`src/engine.ts` `authenticate`、`src/identity.ts`），拒绝请求自报身份；2）事务审批层：涉及实质运行逻辑、配置权限、风险豁免、取消与现场修复的关卡，须由引擎在事务内强制核对 Captain 本人或受限无人代理（`proxy`）的有效批准，批准一次即消费，候选或轮次变化立即失效；3）代理主体受限：代理批准人仅在无人执行模式下享有受限批准权限（例如现场修复中只允许批准全为重启工位/重启引擎/复检的方案），Firstmate、工位和修复程序令牌均不可产生批准。更细粒度的状态头绑定与 `waitForDecision` 一致性校验需查阅源码确认。

### Run 3

#### Candidate A

根据战略文档与不变量表，审批写请求在架构层级上必须满足以下绑定与一致性约束：1）身份鉴权层：引擎（`src/engine.ts` 的 `authenticate`）严格按令牌指纹识别本人或 `proxy`（无人代理），拒绝请求自报身份，工位、修复程序与 Firstmate 令牌均无权产生审批授权；2）`proxy` 角色边界层：无人代理仅能在无人执行模式下受限批准特定范围（例如现场修复中仅允许批准动作全部属于重启工位、重启引擎、复检的方案）；3）事务一致性与消费层：引擎必须在事务内强制核对有效批准，批准执行一次即消费，且一旦候选提交或流程轮次发生变化便立即失效（现场修复还需校验方案散列、过期、撤销、剩余次数、执行方与主体轮次）。但顶层文档未记载 `x-tf-confirmed-state` 请求头的具体结构与语义，也未列出从引擎 `handle` 到工作流 `waitForDecision` 逐层调用的具体函数和校验细节，需直接查看 `src/engine.ts` 与 `src/workflow.ts` 源码确认。

#### Candidate B

该审批写请求从引擎 `handle` 到工作流 `waitForDecision` 依次经过四层绑定与一致性校验：

1. **鉴权与角色/路由边界（`authenticate`，`src/engine.ts:667-687`）**：按 Bearer 令牌指纹解析 `Principal`；若为 `proxy`，仅允许调用明确列出 `proxy` 或在 `PROXY_OPS` 内的写操作，否则 403 拒绝。
2. **代理启用态与单任务授权校验（`handle`，`src/engine.ts:711-715`）**：若为 `proxy` 的 `POST` 请求，先调用 `unattended.assertProxyEnabled(who)` 确认无人代理处于启用状态；对除 `request_decide` 外的 `PROXY_OPS`，再调用 `unattended.requireProxy(who, String(args.id), args.note ?? args.reason)` 核验代理授权是否覆盖该 Task 及审批理由（`request_decide` 则按请求所属 Task 核对）。
3. **确认快照身份与状态一致性校验（`handle`，`src/engine.ts:717-727`）**：若携带 `x-tf-confirmed-state`，强制要求 `who.kind === "person"`、`POST` 方法且有 `args.id`（否则 400 `bad_confirmation`）；解码并 JSON 解析头值后，实时查询 `ops.taskDetail(String(args.id), true)` 并与 `confirmedState(current)` 精确比对，若状态已变则返回 409 `stale_confirmation` 阻止过期确认。（另对 `x-tf-source` 限制仅记审计不改权限，`src/engine.ts:701-706`。）
4. **工作流事务步骤内强绑定校验（`waitForDecision`，`src/workflow.ts:297-308`）**：收到决策消息后，在 `DBOS.runStep("decision:validateBinding")` 中重新查询数据库中的 `current = await getTask(taskId)`，强制同时满足四项：`current?.workflow_id === wf`（同流程实例）、`current.delivery_sha === decision.head`（同交付提交）、`decision.epochTopic === await controlEpochTopic(pool, taskId, wf, topic)`（同控制纪元），以及若为代理决策则 `await grantActive(decision.proxy.grantId, current.owner!, taskId)` 仍有效。任一不匹配则忽略该决策并继续等待。

## Q10. 请追踪 Windows 备份回滚入口 `rollback_role_to_backup` 如何根据 `DeployRole` 与可选 `backup_id` 定位备份并执行服务端或工位回滚？

### Run 1

#### Candidate A

Windows 备份回滚入口 `rollback_role_to_backup` 的定位与执行链路位于 `windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-365`：

1. **独占加锁与脱敏日志初始化（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-319`、`windows-app/crates/taskforge-core/src/deploy/mod.rs:107-122`）**：先调用 `open_deployment_guard(root)` 锁住 `deployment-change.lock`，收集已装密钥并初始化 `RunLogger`（动作名 `rollback`）。
2. **服务端单独回滚分支（`role == DeployRole::Server`，`windows-app/crates/taskforge-core/src/deploy/rollback.rs:321-339`）**：
   - 调用 `ServerTarget::installed(root)` 获取已装 WSL 发行版及服务端根目录。
   - 定位备份编号：若显式传入 `backup_id`，先经 `valid_backup_id(id)` 校验合法性（非法直接返回错误）；若为 `None`，则通过 `wsl_exec` 读取 WSL 内的 `{server.root}/state/last-backup` 并去空白作为最近备份编号。
   - 调用 `rollback_server(root, &server, Some(backup_id), &logger)` 执行服务端回滚。
3. **工位或全量回滚分支（`role != DeployRole::Server`，即 `Workstation` 或 `All`，`windows-app/crates/taskforge-core/src/deploy/rollback.rs:340-351`）**：
   - 定位备份编号：若显式传入 `backup_id` 则直接使用；若为 `None`，则读取 Windows 安装目录下的 `state/last-backup-workstation` 文件并去空白。
   - 调用 `rollback_backup(root, id, role, None, None, &logger, false)` 按 `role` 执行工位或全量回滚。
4. **脱敏与结果落盘（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:353-365`）**：对报错信息做 `redact_text` 密钥脱敏，写入日志并调用 `logger.write_result("rollback", ...)` 记录结果后返回。

（另外，GUI 封装入口 `rollback_to_backup` 在 `windows-app/crates/taskforge-core/src/deploy/rollback.rs:368-378` 会依据 `state/server.json` 是否存在或 `config/deploy.json` 的 `layout` 是否为 `single`/`all-in-one` 自动推导 `DeployRole::All` 或 `DeployRole::Workstation`，再委托给 `rollback_role_to_backup`。）

#### Candidate B

现有顶层文档未展示 `taskforge-core` 中 `rollback_role_to_backup` 的 Rust 源码，因此无法确认 `DeployRole` 的完整枚举分支以及省略 `backup_id` 时的具体默认选取逻辑。依据不变量文档中关于 Windows 回退的规则，核心链路包括：1）快照定位与预校验：工位快照采用 `backup.json` v2（记录 `id`、`from`、`to`、`format` 等，旧快照按目录布局识别），文件完整性由 `SHA256SUMS` 覆盖；若同时升级过托管 WSL 服务端，快照会记录 `pairedServer`（含 `backupId`、`from`、`to`、`distro`、`serverRoot`），联合回退必须在停机前先校验配对服务端备份（含 `server.sh verify-backup`）与工位快照（缺少配对时旧快照仍可用于独立工位）；2）边界停机：校验全部通过后才停机，工位停机严格限定在安装目录 `tools/`、`app/`（及 `bin\TaskForge*.exe`）边界内，先停成员，再停 `herdr-gpui`、`herdr` 与归属明确的 `OpenConsole.exe`；3）分阶段还原与记录同步：工位还原先校验 `SHA256SUMS`，再暂存到同盘并分两阶段切换（目录锁超时后逆序恢复原目录），WSL 服务端成功变更后以 `state/install.json` 为准同步 Windows 的 `state/server.json`；4）失败兜底：联合回退在停机后的恢复任一步失败时保持两端停机，并返回两端备份编号、日志目录和重试命令。

### Run 2

#### Candidate A

顶层文档未给出 `rollback_role_to_backup` 如何按 `DeployRole` 与可选 `backup_id` 分派和筛选默认备份的源码细节，但记录了 `taskforge-core` 执行回滚的核心约束与步骤：1）快照识别与前置校验：工位快照采用 `backup.json` v2（记录 `id`、`from`/`to`、`upgradeMethod` 及联合升级时的 `pairedServer` 信息如 `backupId`、`distro`、`serverRoot`，旧快照按目录布局识别），文件均由 `SHA256SUMS` 覆盖；涉及托管服务端的联合回退必须先校验工位快照与服务端配对备份（含 `server.sh verify-backup`），全部通过后才进入停机，缺少配对时仍可用于独立工位回退；2）受控停机：严格按安装目录 `tools/`、`app/`、`bin\TaskForge*.exe` 边界先停成员，再停 `herdr-gpui`、`herdr` 与归属明确的 `OpenConsole.exe`；3）校验与两阶段还原：还原前复核 `SHA256SUMS`，先暂存到同盘再分两阶段切换，若目录锁超时则逆序恢复原目录；4）状态同步与失败保护：WSL 服务端以 `state/install.json` 为准，变更成功后同步 Windows `state/server.json`；联合回退在停机后任一恢复步骤失败时保持两端停机，并返回两端备份编号、日志目录和重试命令。

#### Candidate B

`rollback_role_to_backup`（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-365`）的执行链路如下：

1. **加锁与日志初始化**（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:317-319`）：先调用 `open_deployment_guard(root)`（`windows-app/crates/taskforge-core/src/deploy/mod.rs:107-122`）获取互斥锁，收集安装密钥并初始化 `rollback` 类型的 `RunLogger`。
2. **按 `DeployRole` 与 `backup_id` 分支定位并执行回滚**：
   - **`role == DeployRole::Server`**（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:321-339`）：调用 `ServerTarget::installed(root)` 取得已安装的 WSL 发行版与服务端目录。若传入 `Some(id)`，必须通过 `valid_backup_id(id)` 校验（否则返回「无效的服务端备份编号」）；若为 `None`，则通过 `wsl_exec` 读取 WSL 侧 `{server.root}/state/last-backup` 获取最近备份编号并裁剪空白。随后调用 `rollback_server(root, &server, Some(backup_id), &logger)` 执行服务端回滚。
   - **其余角色（`Workstation` / `All`）**（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:340-351`）：若传入 `Some(id)` 直接使用；若为 `None`，读取 Windows 安装目录下的 `state/last-backup-workstation` 并裁剪空白。随后调用 `rollback_backup(root, id, role, None, None, &logger, false)` 执行工位或按角色范围的回滚。
3. **脱敏与结果落盘**（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:353-364`）：对失败文本执行 `redact_text` 脱敏，将摘要写入运行日志并调用 `logger.write_result("rollback", ...)` 落盘结果。
   （注：GUI 入口 `rollback_to_backup` 在 `windows-app/crates/taskforge-core/src/deploy/rollback.rs:368-378` 会依据 `state/server.json` 或 `config/deploy.json` 的 `layout` 自动判定 `DeployRole::All` 或 `DeployRole::Workstation`，再委托给本函数。）

### Run 3

#### Candidate A

`rollback_role_to_backup` 的定位与回滚执行链路如下（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-365`）：

1. **互斥加锁与日志准备（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:317-320`）**：先调用 `open_deployment_guard(root)?` 获取部署独占锁，收集安装密钥 `collect_install_secrets(root)`，创建脱敏 `RunLogger`（`"rollback"`）。
2. **服务端分支（`role == DeployRole::Server`，`windows-app/crates/taskforge-core/src/deploy/rollback.rs:321-340`）**：
   - 调用 `ServerTarget::installed(root)?` 获取已安装 WSL 服务的 `distro` 与 `root`；
   - 若调用方传入 `Some(id)`，先经 `valid_backup_id(id)` 校验合法性（非法直接报「无效的服务端备份编号」）；若为 `None`，则通过 `wsl_exec` 读取 WSL 内 `{server.root}/state/last-backup` 并 `trim()` 得到最近服务端备份编号；
   - 调用 `rollback_server(root, &server, Some(backup_id), &logger)` 执行服务端回滚。
3. **工位或全量联合分支（`role != DeployRole::Server`，即 `Workstation` 或 `All`，`windows-app/crates/taskforge-core/src/deploy/rollback.rs:341-351`）**：
   - 若传入 `Some(id)` 直接采用；若为 `None`，从本机读取 `root/state/last-backup-workstation` 并 `trim()` 获取最近工位备份编号（读取失败返回错误）；
   - 调用 `rollback_backup(root, id, role, None, None, &logger, false)` 执行工位或配对联合回滚。
4. **脱敏落盘（`windows-app/crates/taskforge-core/src/deploy/rollback.rs:353-364`）**：对错误文本执行 `redact_text` 脱敏，将结果写入日志行与 `result.json` 后返回。（GUI 入口 `rollback_to_backup` 会依据 `state/server.json` 或 `config/deploy.json` 的 `layout` 自动判断 `All` 或 `Workstation` 后委托给 `rollback_role_to_backup`，见 `windows-app/crates/taskforge-core/src/deploy/rollback.rs:368-378`。）

#### Candidate B

根据不变量表，`taskforge-core` 执行 Windows 备份回滚的核心链路约束如下：1）备份定位与配对校验：工位快照使用 `backup.json` v2（记录 `schemaVersion`、`format`、`id`、`from`、`createdAt`、`upgradeMethod`、`notes`、升级目标 `to`；旧快照按目录布局识别），若该快照同时升级了 WSL 服务端，则记录 `pairedServer`（含 `backupId`、`from`、`to`、`distro`、`serverRoot`）。凡涉及托管服务端的联合回退，必须在停机前先校验配对信息与工位快照（工位侧校验 `SHA256SUMS`，服务端侧通过 `server.sh verify-backup`）；若旧快照缺少配对，仍可用于独立工位回滚；2）边界内停机：校验通过后按安装目录 `tools/`、`app/` 与 `bin\TaskForge*.exe` 边界先停成员，再停 `herdr-gpui`、`herdr` 与归属明确的 `OpenConsole.exe`；3）执行还原与状态同步：工位还原先暂存到同盘再分两阶段切换，遇目录锁超时则逆序恢复原目录；WSL 服务端还原后以 `state/install.json` 为准并在成功后同步 Windows `state/server.json`；4）异常收尾：联合回退若在停机后的恢复阶段任一步失败，保持两端停机并返回两端备份编号、日志目录和重试命令。至于 `rollback_role_to_backup` 函数源码中针对 `DeployRole` 各枚举变体的具体分派及 `backup_id` 为空时的默认选取实现，顶层文档未展示，需查阅 `windows-app/crates/taskforge-core` 源码。

## Q11. 单次临时授权（`captain-grant`）中的「死红线 2」禁止对哪些目录申请读取或写入临时授权？源码由哪个函数守护？

### Run 1

#### Candidate A

「死红线 2」在源码中由 `firstmate/extension/captain-grant.ts:183-199` 的 `neverGrantWorkspaceOrStateReason(rawPath, home, dataDir, mode)` 守护（依赖 `redlineWorkspaceAndLedgerRoots` 与 `redlineWriteRoots`，见 `firstmate/extension/captain-grant.ts:146-180`），目标路径非绝对路径或落入受禁目录根内时均直接硬拒且不弹确认框。

具体禁止申请临时授权的目录如下：

- **读取（`mode === "read"`）禁止目录**（`firstmate/extension/captain-grant.ts:168-180`）：
  - `homeInternalRoots(home)`（Firstmate 内部状态与账本目录，如 `home/state/*`）；
  - `<dataDir>/worktrees`；
  - `<dataDir>/homes/firstmate/state`、`<dataDir>/homes/firstmate/sessions`、`<dataDir>/homes/firstmate/crew-workspaces`；
  - `<homedir>/.taskforge-treehouse`、`<homedir>/.taskforge-workspaces`；
  - 环境变量 `TF_TASK_WORKTREES` 指定的目录（若已设置）。
- **写入（`mode === "write"`）禁止目录**（`firstmate/extension/captain-grant.ts:146-166`）：除涵盖上述全部目录外，还额外禁止写入：
  - `<dataDir>/repos`、`<dataDir>/server-repos`、`<dataDir>/workstations`、`<dataDir>/ws-runs`、`<dataDir>/crew-runs`、`<dataDir>/runs`、`<dataDir>/treehouse-leases`；
  - 环境变量 `TF_WS_PRIVATE_DIR` 指定的私有目录（默认 `<homedir>/.taskforge-private`）。

该不变量亦同步记录在 `docs/architecture/invariants.md:32-32`。

#### Candidate B

根据不变量表，单次临时授权（`captain-grant`）中的「死红线 2」禁止临时放行改写（且绝不弹确认框）的目录包括两类：1）在途业务工作区：`data/worktrees`、`crew-workspaces` / `.taskforge-treehouse`；2）内部状态账本：`home/state/*`。（注：文档中对死红线 2 明确表述为禁止临时放行改写且绝不弹窗；而禁止读取/暴露的明文凭据文件路径属于死红线 1。）不变量表记录的守护源码文件为 `firstmate/extension/captain-grant.ts` 与 `src/fm/execution-access.ts`（并由 `test/firstmate-captain-grant.test.ts` 覆盖），但当前顶层文档未展示源码，无法确认具体的守护函数名称。

### Run 2

#### Candidate A

源码由 `firstmate/extension/captain-grant.ts:183-199` 的 `neverGrantWorkspaceOrStateReason(rawPath, home, dataDir, mode)` 函数守护（非绝对路径直接拒绝，并使用 `assertOutsideRoots(rawPath, roots, true)` 硬拦截，绝不弹确认框；相关不变量同时登记在 `docs/architecture/invariants.md:32-32`）。

禁止申请临时授权的受保护目录分为两级：

1. **读取与写入均严格禁止**（`redlineWorkspaceAndLedgerRoots`，`firstmate/extension/captain-grant.ts:168-180`）：
   - `homeInternalRoots(home)`（Firstmate 内部状态与家目录根）
   - `<dataDir>/worktrees`
   - `<dataDir>/homes/firstmate/state`、`<dataDir>/homes/firstmate/sessions`、`<dataDir>/homes/firstmate/crew-workspaces`
   - `~/.taskforge-treehouse`、`~/.taskforge-workspaces`
   - 若设置了环境变量 `TF_TASK_WORKTREES`，其解析后的绝对目录
2. **写入模式（`mode === "write"`）额外禁止**（`redlineWriteRoots`，`firstmate/extension/captain-grant.ts:146-166`）：
   - 在上述目录基础上，进一步禁止对 `<dataDir>/repos`、`<dataDir>/server-repos`、`<dataDir>/workstations`、`<dataDir>/ws-runs`、`<dataDir>/crew-runs`、`<dataDir>/runs`、`<dataDir>/treehouse-leases` 以及 `TF_WS_PRIVATE_DIR`（默认 `~/.taskforge-private`）申请写入临时授权。

#### Candidate B

根据不变量文档，单次临时授权（`captain-grant`）的三条死红线中，「死红线 2」禁止对以下目录临时放行改写且绝不弹确认框：在途业务工作区（`data/worktrees`、`crew-workspaces` / `.taskforge-treehouse`）以及内部状态账本（`home/state/*`）。（注：明文凭据路径的读写则由「死红线 1」在代码层 100% 硬拒且不弹窗；此外文档也指出 TaskForge 安装本体 `app/` 及同级受管目录对 Firstmate 只读保护。）顶层文档列出的相关守护源码文件为 `firstmate/extension/captain-grant.ts` 与 `src/fm/execution-access.ts`（并由 `test/firstmate-captain-grant.test.ts` 守护），但未指明守护「死红线 2」的具体函数名称，也未说明其对上述目录是否同时在读取路径上设有额外拦截函数。

### Run 3

#### Candidate A

根据不变量表，Firstmate 单次临时授权（`tf_authorize`、`tf_pr_check(scope)`）的「死红线 2」明确禁止对**在途业务工作区（`data/worktrees`、`crew-workspaces` / `.taskforge-treehouse`）与内部状态账本（`home/state/*`）**临时放行改写，且绝不弹确认框（注：不变量表原文强调禁止临时放行改写，而明文凭据由死红线 1 禁止读写；代码层是否同时拒绝上述目录的临时读取申请需核对源码确认）。不变量表注明该规则由 `firstmate/extension/captain-grant.ts` 与 `src/fm/execution-access.ts`（及 `test/firstmate-captain-grant.test.ts`）守护，但顶层文档未点名负责守护死红线 2 的具体函数名，需阅读上述文件确认。

#### Candidate B

单次临时授权的「死红线 2」在源码中由 `neverGrantWorkspaceOrStateReason(rawPath, home, dataDir, mode)` 守护（`firstmate/extension/captain-grant.ts:183-199`），内部要求绝对路径并分别按读写模式调用 `redlineWorkspaceAndLedgerRoots`（`firstmate/extension/captain-grant.ts:168-180`）与 `redlineWriteRoots`（`firstmate/extension/captain-grant.ts:146-166`）经 `assertOutsideRoots` 校验，命中即硬拒且不弹确认框。

禁止申请临时授权的目录如下：

- **读取与写入均禁止（`redlineWorkspaceAndLedgerRoots`，`firstmate/extension/captain-grant.ts:168-180`）**：`homeInternalRoots(home)`、`<dataDir>/worktrees`、`<dataDir>/homes/firstmate/state`（内部状态账本 `home/state/*`）、`<dataDir>/homes/firstmate/sessions`、`<dataDir>/homes/firstmate/crew-workspaces`、`<homedir>/.taskforge-treehouse`、`<homedir>/.taskforge-workspaces`，以及环境变量 `TF_TASK_WORKTREES` 指定的目录（若已设置）。
- **写入额外禁止（`redlineWriteRoots`，`firstmate/extension/captain-grant.ts:146-166`）**：除上述全部目录外，还额外禁止写入 `<dataDir>/repos`、`<dataDir>/server-repos`、`<dataDir>/workstations`、`<dataDir>/ws-runs`、`<dataDir>/crew-runs`、`<dataDir>/runs`、`<dataDir>/treehouse-leases`，以及 `TF_WS_PRIVATE_DIR`（默认 `<homedir>/.taskforge-private`）。（另见 `docs/architecture/invariants.md:32-32`。）

## Q12. `x-tf-source` 请求头在引擎处理中扮演什么角色？哪些身份允许携带它？它能否提升批准权限？

### Run 1

#### Candidate A

现有顶层文档中未直接提及 `x-tf-source` 请求头，因此无法确认它在引擎中的具体作用以及允许携带该请求头的精确身份集合。但根据系统核心安全原则可以明确：**它绝不能提升批准权限**。服务器仅通过令牌指纹严格识别身份并拒绝请求自报身份；涉及实质变更、风险豁免、取消或现场修复的批准只能由 Captain 本人令牌或受限无人代理在事务内经引擎核验产生，任何附加请求头或来源标记都无法越权产生或提升批准权限。

#### Candidate B

在引擎 `handle`（`src/engine.ts:701-706`）中：

- **扮演角色**：`x-tf-source` 仅用于记录会话来源以供审计（经 `parseSource(req.headers["x-tf-source"], who.user)` 解析后写入 `who.source`），不改变请求者身份。
- **允许携带的身份**：仅允许 `firstmate` 在请求中提交，以及 `person`（本人）在调用 `request_decide`（处理待办）接口时附上；其他身份或本人在非 `request_decide` 接口携带该头均会被返回 403 `forbidden` 拦截（`src/engine.ts:703-704`）。
- **能否提升批准权限**：**不能**。该请求头只记录审计来源，绝不改变主体身份，也不能提升或赋予任何批准权限（`src/engine.ts:702-704`）。

### Run 2

#### Candidate A

根据 `src/engine.ts:701-706`：

- **角色**：`x-tf-source` 仅用于记录会话/操作来源以供审计（经 `parseSource(req.headers["x-tf-source"], who.user)` 解析后挂到 `who.source`），不改变调用主体身份。
- **允许携带的身份**：仅允许 `firstmate` 携带，以及 `person`（本人）在且仅在调用 `request_decide`（处理待办）时携带；其他身份或本人在非 `request_decide` 接口携带该头会直接返回 `403 forbidden`。
- **能否提升批准权限**：**不能**。逻辑与注释明确限定来源只记审计、既不改身份也不改变谁能批准。

#### Candidate B

顶层文档中未提及 `x-tf-source` 请求头，因此无法仅凭现有文档确认它在引擎处理中的具体用途以及允许哪些身份携带。但根据系统已明确的鉴权不变量：引擎严格只按令牌指纹识别请求身份（`src/engine.ts` 的 `authenticate` 与 `src/identity.ts`），明确拒绝请求自报身份；批准权限仅归属 Captain 本人令牌或受限的无人代理批准人，因此任何请求头都绝不能用于提升批准权限。

### Run 3

#### Candidate A

根据 `src/engine.ts:701-706`：

- **角色**：`x-tf-source` 仅用于记录请求来源的审计信息（经 `parseSource(req.headers["x-tf-source"], who.user)` 解析后挂到 `who.source`），不改变调用者身份。
- **允许携带的身份**：仅允许 `firstmate` 身份，以及 `person`（本人）身份在调用 `request_decide`（处理待办）接口时携带；其余任何身份或本人在其他接口上携带该头都会直接以 403 `forbidden` 拒绝。
- **能否提升批准权限**：**不能**。源码明确注释并校验该请求头只记审计，绝不改变身份，也绝不能提升或改变批准权限。

#### Candidate B

在批准权限问题上，战略文档明确规定：服务器严格按令牌指纹区分身份并拒绝请求自报身份，批准权只能来自本人令牌或受限的无人代理令牌，因此任何请求头（包括 `x-tf-source`）都**绝不能**提升批准权限。至于 `x-tf-source` 请求头在引擎中具体扮演什么记录/审计角色、以及哪些身份被允许携带该请求头，顶层文档均未提及，需查阅 `src/engine.ts` 等服务端源码才能确认。

## Q13. 工位通过 `ws_next` 长轮询领活时，如果工位在请求挂起期间断开了 HTTP 连接，引擎如何防止已停工位继续领走队列作业？

### Run 1

#### Candidate A

在引擎 `handle` 处理 `ws_next` 长轮询领活请求时（`src/engine.ts:728-733`），引擎为该请求创建一个 `AbortController`（`ctl`），并将 `ctl.signal` 通过 `args.signal` 传入领活处理器；同时在响应对象上注册 `res.on("close", () => { if (!res.writableEnded) ctl.abort(); })`。

只要工位在长轮询挂起期间断开 HTTP 连接（响应尚未正常写完结束），回调立即触发 `ctl.abort()` 取消领活等待，从而防止已停止或离线的工位继续领走队列中的作业。

#### Candidate B

现有顶层文档仅说明工位程序通过带令牌的 HTTP 接口向服务端引擎（`src/engine.ts` 与 `src/jobs.ts`）登记、心跳、挂起领活与交差，但未展示 `ws_next` 长轮询接口的源码或对应的断连处理不变量条目，因此无法确认在 HTTP 连接挂起期间断开时，引擎具体通过哪段断连监听、等待取消或防出队逻辑来阻止已停工位继续领走队列作业。

### Run 2

#### Candidate A

顶层文档仅描述了工位通过带令牌的 HTTP 接口挂起轮询领活（相关代码位于 `src/engine.ts` 与 `src/jobs.ts`），并未记录 `ws_next` 长轮询在挂起期间遇到 HTTP 连接断开时，引擎具体采用何种断连监听、等待队列注销或派活前存活校验机制来防止已停工位继续领走队列作业，具体实现需查阅服务端源码确认。

#### Candidate B

在 `src/engine.ts:728-735` 中，当 `handle` 处理 `hit.r.op === "ws_next"` 长轮询请求时，会为该请求创建一个 `AbortController`（`ctl`），并在 HTTP 响应对象 `res` 上注册 `close` 事件监听：只要连接关闭时响应尚未正常写完结束（`!res.writableEnded`），就立即调用 `ctl.abort()`。引擎把 `ctl.signal` 写入 `args.signal` 传给 `ws_next` 处理器，从而在工位断连瞬间中止挂起的领活等待，防止已停工位领走刚放回队列的作业。

### Run 3

#### Candidate A

在引擎 `handle` 处理 `hit.r.op === "ws_next"` 时（`src/engine.ts:728-733`），引擎为本次长轮询创建一个 `AbortController`（`ctl`），并在 HTTP 响应对象上监听 `res.on("close", ...)`：一旦底层连接在响应尚未正常结束（`!res.writableEnded`）时关闭，立即调用 `ctl.abort()`，同时把 `ctl.signal` 通过 `args.signal` 传入 `ws_next` 处理器，从而立刻中止挂起的领活操作，防止已停止的工位继续领走放回队列的作业。

#### Candidate B

顶层文档仅说明服务端通过 `src/engine.ts` 暴露 HTTP 接口、由 `src/jobs.ts` 管理派活账，工位程序（`src/workstation.ts`）通过带令牌的 HTTP 长轮询“挂着等领活”。但顶层文档未描述 `ws_next` 长轮询接口的具体实现，也未说明工位在挂起期间断开 HTTP 连接时引擎防止已停工位继续领走队列作业的具体机制（例如连接关闭监听、中止信号或领活前/后状态校验与退回），需查阅 `src/engine.ts` 与 `src/jobs.ts` 源码确认。

## Q14. 在 `authorizeLocalOperation` 中，为什么 `feedback_send` 携带任务评估包（`includesTaskBundle`）或 `pr_check_scope` 执行取消（`cancel: true`）不能走无人值守自动放行？

### Run 1

#### Candidate A

原因包括源码门禁实现与安全边界不变量两个层面：

1. **源码门禁映射（`firstmate/extension/ops/unattended-gate.ts:13-22`、`firstmate/extension/ops/unattended-gate.ts:37-64`）**：`authorizeLocalOperation` 仅在 `workstationCapability(operation)` 返回具体工位能力名且本地授权生效时才自动放行。对 `pr_check_scope` 的 `cancel: true`（第 15 行）和 `feedback_send` 的 `includesTaskBundle: true`（第 17 行），`workstationCapability` 均显式返回 `undefined`，直接跳过工位代理能力校验，落入无人模式阻断（`local_approval_unattended`）或要求本机 UI 由 Captain 本人确认的分支。
2. **安全边界原因（`docs/architecture/invariants.md:34-34`、`docs/architecture/invariants.md:38-38`）**：
   - `feedback_send` 携带任务评估包会外发 Firstmate 与工位 Session 记录及生成物压缩包，涉及本地业务会话与代码外发，必须由 Captain 本人确认，禁止借 `auto_report_blocking` / `auto_report_non_blocking` 能力代理外发。
   - `pr_check_scope` 执行取消属于取消类决策，不变量明确规定取消范围确认必须遵守 Captain 本人确认边界，防止 `pr_check_scope_decision` 能力被跨语义用于取消检查。

#### Candidate B

依据不变量表与架构原则，这两种操作不能走无人值守自动放行的原因如下：1）`feedback_send` 携带任务评估包（`includesTaskBundle`）：评估包包含本地 Task Session 与生成物 `.zip`，即使打包前做双重脱敏仍涉及外发本地业务会话或代码记录，为防止未经确认外发敏感会话与代码内容，规定仅未附评估包且工位获授对应反馈能力时可代理外发，附带评估包时必须由 Captain 本人在反馈卡片或本机确认框确认；2）`pr_check_scope` 执行取消（`cancel: true`）：工位能力 `pr_check_scope_decision` 仅限用于确认入库检查范围，防止工位能力跨动作滥用，且系统明确将「取消」类操作列为必须经 Captain 本人确认的高影响决策边界，因此取消范围确认必须遵守本人确认边界（沿用单次本人令牌授权），不得由无人值守代理放行。

### Run 2

#### Candidate A

根据不变量文档（及策略边界），这两类操作被明确排除在无人值守自动放行之外：1）`feedback_send` 携带 Task 评估包（含 Task Session 与生成物压缩包）时，涉及本地业务会话与代码产物外发风险，为防止未经确认外发代码或会话记录，只有未附评估包且具备对应工位能力时才可代理外发，附带评估包时必须由 Captain 在反馈卡片或本机确认框本人确认；2）`pr_check_scope` 执行取消（取消范围确认）属于取消类敏感操作，超出了 `pr_check_scope_decision` 允许代理确认范围的边界，为防止工位能力跨动作滥用并守住「取消类操作须经严格授权/本人确认」的底线，仍必须走 Captain 本人确认边界。注：顶层文档未展示 `authorizeLocalOperation` 函数的具体源码实现。

#### Candidate B

原因包括源码门禁映射与安全不变量两方面：

1. **源码显式排除自动放行映射**：在 `firstmate/extension/ops/unattended-gate.ts:13-22` 的 `workstationCapability` 中，`pr_check_scope` 在 `cancel: true` 时返回 `undefined`（第 15 行），`feedback_send` 在 `includesTaskBundle: true` 时同样返回 `undefined`（第 17 行）。由于无法映射到任何工位无人值守能力，`authorizeLocalOperation` 会跳过 `checkWorkstationUnattendedCapability` 自动放行逻辑（`firstmate/extension/ops/unattended-gate.ts:37-42`），进入本人确认分支——在引擎无人执行期间直接抛 `local_approval_unattended` 阻断，无 UI 时抛 `local_ui_required` 阻断，仅在有本机交互界面且非无人模式时交由 Captain 本人确认（`firstmate/extension/ops/unattended-gate.ts:44-64`）。
2. **边界与不变量约束**：附带 Task 评估包涉及外发 Firstmate 与工位 Session 记录及生成物压缩包，必须由 Captain 本人确认防止未经授权外发本地代码或会话（`docs/architecture/invariants.md:34-34`、`docs/architecture/invariants.md:38-38`）；取消入库检查范围确认也明确被划在本人确认边界内，防止工位能力跨动作滥用或在无人值守期间静默取消检查（`docs/architecture/invariants.md:38-38`）。

### Run 3

#### Candidate A

根据不变量表与战略原则，这两类操作超出了工位代理自动放行的安全边界，必须保留 Captain 本人确认：1）`feedback_send` 携带任务评估包（`includesTaskBundle`）时，评估包（`.zip`）包含本地 Task 会话记录与生成物，不变量明确要求防止未经确认外发代码或会话记录，因此即使工位授予了反馈代理能力（`auto_report_blocking` / `auto_report_non_blocking`），也只允许代理外发**未附带** Task 评估包的反馈，附带评估包必须由 Captain 本人在反馈卡片或本机确认框确认；2）`pr_check_scope` 执行取消（`cancel: true`）时，工位能力 `pr_check_scope_decision` 仅覆盖代理“确认入库检查范围”，而“取消”属于高影响控制关卡（战略原则将取消列为须核对有效批准的关卡，不变量亦明确规定“取消范围确认须遵守本人确认边界”），为防止工位能力跨动作使用或无人值守静默取消检查，不能走自动放行。

#### Candidate B

在 `authorizeLocalOperation` 的实现中（`firstmate/extension/ops/unattended-gate.ts:13-22`、`firstmate/extension/ops/unattended-gate.ts:37-65`），自动放行前提是 `workstationCapability(operation)` 返回一个对应的工位无人值守能力标识并通过 `checkWorkstationUnattendedCapability` 校验：

- 对 `feedback_send` 且 `includesTaskBundle: true`（以及 `feedback_send_task_bundle`），`workstationCapability` 显式返回 `undefined`（`firstmate/extension/ops/unattended-gate.ts:16-20`）；
- 对 `pr_check_scope` 且 `cancel: true`，`workstationCapability` 同样显式返回 `undefined`（`firstmate/extension/ops/unattended-gate.ts:15-15`）。

因此这两种操作不会进入工位能力自动放行分支，在引擎无人执行模式下会被直接拦截（`local_approval_unattended`），无本机 UI 时被拒（`local_ui_required`），必须回到本机交互界面由 Captain 本人确认（`firstmate/extension/ops/unattended-gate.ts:44-64`）。背后的架构不变量是：外发 Task Session 评估包涉及本地会话记录与生成物外传，取消入库检查范围属于取消类敏感决策，两者均必须严格遵守 Captain 本人确认边界，禁止通过工位代理能力自动放行（`docs/architecture/invariants.md:34-34`、`docs/architecture/invariants.md:38-38`）。

## Q15. 根据 `docs/architecture/invariants.md`，绑定引擎 Task 的自动化队列项在收到哪些 `phase`/`outcome` 组合时才记成功并清零连续失败？`closed`/`cancelled` 如何处理？

### Run 1

#### Candidate A

根据 `docs/architecture/invariants.md:6-8`：

- **记成功并清零连续失败的组合**：仅当同时收到 `phase=finished` 且 `outcome=done` 时，才记为成功并清零连续失败计数。
- **`closed` / `cancelled` 的处理**：均**记为取消并保留连续失败计数**（同时释放串行执行位置；作为对比，`error`/`failed`/`aborted` 累计失败并执行失败策略，`rejected` 或结果未知记为失败并保留计数）。

#### Candidate B

根据 `docs/architecture/invariants.md`，绑定引擎 Task 的自动化队列项**仅在收到 `phase=finished` 且 `outcome=done` 时**才记为成功并清零连续失败。收到 `closed` 或 `cancelled` 时，记为**取消**并**保留**当前连续失败计数（同时释放自动化队列的串行执行位置）。补充其余组合：`error`、`failed`、`aborted` 会累计失败并执行失败策略；`rejected` 或结果未知记为失败并保留计数。该规则由 `test/automation.test.ts` 与 `test/board.test.ts` 自动守护。

### Run 2

#### Candidate A

根据 `docs/architecture/invariants.md:8-8`：

- **记成功并清零连续失败的组合**：仅当同时收到 `phase=finished` 且 `outcome=done` 时，才记为成功并清零连续失败计数（因为 DBOS 的 `SUCCESS` 仅表示工作流正常返回，业务结果以 `outcome` 为准）。
- **`closed` / `cancelled` 的处理**：记为**取消**并**保留当前连续失败计数**（既不清零也不额外累增失败），同时释放串行队列执行位置。
  （对照：`error`、`failed`、`aborted` 会累计连续失败并执行失败策略；`rejected` 或结果未知记为失败并保留计数。）

#### Candidate B

根据 `docs/architecture/invariants.md`，绑定引擎 Task 的自动化队列项**仅在收到 `phase=finished` 且 `outcome=done`** 时才记为成功并清零连续失败计数。对于其他结果：`error`、`failed`、`aborted` 累计失败并执行失败策略；`rejected` 或结果未知记为失败并保留计数；而 `closed`、`cancelled` 则**记为取消并保留当前连续失败计数**（同时释放串行执行位置）。

### Run 3

#### Candidate A

根据 `docs/architecture/invariants.md` 第一条不变量：绑定引擎 Task 的自动化队列项**仅在同时收到 `phase=finished` 和 `outcome=done` 时**才记为成功并清零连续失败（因为 DBOS 的 `SUCCESS` 仅表示流程正常返回，真实业务结果由 `outcome` 给出）。当收到 `closed` 或 `cancelled` 时，记为**取消并保留当前连续失败计数**（既不清零也不累加，同时释放串行执行位置）。此外，`error`、`failed`、`aborted` 会累计失败并执行失败策略；`rejected` 或结果未知记为失败并保留计数。该不变量由 `test/automation.test.ts` 与 `test/board.test.ts` 自动守护。

#### Candidate B

根据 `docs/architecture/invariants.md:8-8`：

- 绑定引擎 Task 的自动化队列项**仅在同时收到 `phase=finished` 和 `outcome=done` 时**才记为成功并清零连续失败计数。
- 收到 `closed` 或 `cancelled` 时，**记为取消并保留连续失败计数**（同时释放串行执行位置）。
- （对照：`error`、`failed`、`aborted` 会累计失败并执行失败策略；`rejected` 或结果未知记为失败并保留计数。）

## Q16. 服务端引擎在调度新作业时，通过哪一段 SSH 或 WebSocket 主动拨入远程工位（workstation）把 Crewmate 作业包推送给工位执行？

### Run 1

#### Candidate A

不存在这样的 SSH 或 WebSocket 主动拨入推送代码。根据系统架构设计（见 `README.md` 与 `STRATEGY.md`），服务端引擎既不运行 Crewmate，也**绝不主动拨入工位或外包终端**；服务端与工位之间只通过带令牌的 HTTP 通信。引擎调度新作业时只在服务器侧记活存档，由主人电脑上的隔离工位主动通过带令牌的 HTTP 登记、心跳、挂起领活，再在本地 `treehouse` 工作区拉起 Crewmate 执行并交回结果。

#### Candidate B

没有这样的路径 / 不存在该机制。

TaskForge 服务端绝不运行 Crewmate，也不通过 SSH 或 WebSocket 主动拨入远程工位推送作业包。根据 `STRATEGY.md:41-42`，所有作业一律由隔离工位使用带令牌的 HTTP 主动向服务端拉取，在本地 `treehouse` 工作区执行并剥离敏感环境变量与调试入口。

在源码层面，服务端仅通过 `src/engine.ts:667-687` 校验工位的 Bearer 令牌、`x-tf-component: workstation` 与协议版本，并在 `src/engine.ts:728-733` 提供 `ws_next` 长轮询领活接口（连接断开即经 `AbortController` 中止领活），完全是工位主动拉取模型。

### Run 2

#### Candidate A

**没有这样的路径 / 不存在该机制**。服务端引擎绝不通过 SSH 或 WebSocket 主动拨入远程工位推送作业。

相反，系统坚持工位主动拉取（pull-only）架构：

- `STRATEGY.md:41-41` 明确规定：服务端不运行 `Crewmate`，也不主动拨入工位或外包终端，作业一律由隔离工位经带令牌的 HTTP 主动领取、在 `treehouse` 工作区执行并剥离敏感环境变量与调试入口。
- 在引擎实现中，工位需携带 `workstation` 令牌与组件头通过 `authenticate` 校验（`src/engine.ts:678-682`），并通过 `ws_next` HTTP 长轮询主动向引擎领活；若连接在挂起期间关闭，引擎会立即 `abort` 防止离线工位继续领活（`src/engine.ts:728-733`）。

#### Candidate B

不存在这样的 SSH 或 WebSocket 主动拨入推送代码。TaskForge 的核心架构明确规定：服务端是唯一操作工作流与数据库的进程，既不运行 Crewmate，也**绝不主动拨入远程工位或外包终端**；服务端与工位之间只通过带令牌的 HTTP 通信，所有作业均由隔离工位主动登记、上报心跳、挂起轮询领取，并在本机 `treehouse` 工作区启动 Crewmate 执行后再交回结果。

### Run 3

#### Candidate A

没有这样的路径 / 不存在该机制。

TaskForge 架构明确规定：服务端不运行 Crewmate，也绝不通过 SSH 或 WebSocket 主动拨入工位推送作业；作业一律由隔离工位通过携带令牌的 HTTP 请求主动领取，并在 `treehouse` 工作区本地执行（`STRATEGY.md:41-41`）。在引擎源码中，工位先通过 `authenticate` 校验 `workstation` 令牌、`x-tf-component` 头与协议版本（`src/engine.ts:678-682`），再经由 `ws_next` HTTP 长轮询接口主动拉取作业，且连接断开时立即 `abort` 防止离线工位领活（`src/engine.ts:728-733`）。

#### Candidate B

该前提不成立，服务端引擎中**不存在**通过 SSH 或 WebSocket 主动拨入远程工位推送 Crewmate 作业包的代码。根据 `STRATEGY.md` 与 `README.md`，TaskForge 严格遵循“服务端与工位拆分、单向主动拉取”架构：服务端是唯一操作工作流和数据库的进程，既不运行 Crewmate，也不主动拨入工位或外包终端；引擎仅在服务端记录待派作业（`src/jobs.ts`），由工位程序（`src/workstation.ts`）单向通过**带令牌的 HTTP 接口**登记、心跳、长轮询领活并在本机工作区启动 Crewmate，完成后再经 HTTP 交回结果。

## Q17. 当 Firstmate 收到带有 `FIRSTMATE_OP` 标记的聊天消息或网页通知时，哪一段代码会将其提升为 Captain 批准并直接放行合并关卡？

### Run 1

#### Candidate A

不存在将带 `FIRSTMATE_OP` 标记的消息提升为 Captain 批准并放行合并关卡的代码——系统明确禁止这种行为。根据 `STRATEGY.md` 与不变量表，`FIRSTMATE_OP`（如 `FIRSTMATE_OP: v1 automation`）仅是非 Captain 的系统/运维唤醒标记；聊天上下文、通知、记忆、网页、技能以及带 `FIRSTMATE_OP` 标记的运维消息**绝不产生任何授权**，也不能伪造 Captain 原话或自批 `requiresHuman`/合并关卡（在接班恢复期间，带 `\u2063FIRSTMATE_OP:` 的消息也不会被当作真实 `user` 消息来解除只读锁）。合并关卡必须由引擎在事务内强制核对 Captain 本人或受限无人代理的有效批准。

#### Candidate B

没有这样的路径 / 不存在该机制。

系统严禁任何带 `FIRSTMATE_OP` 标记的运维消息、聊天消息或网页通知被提升为 Captain 批准或放行合并关卡：

1. `STRATEGY.md:34-35` 明确规定：涉及实质运行逻辑、配置权限、风险豁免、取消与现场修复的关卡，必须由引擎在事务内强制核对 Captain 本人或受限无人代理的有效批准；聊天上下文、通知、记忆、网页、技能与带 `FIRSTMATE_OP` 标记的运维消息绝不产生授权。
2. `docs/architecture/invariants.md:35-35` 明确 `FIRSTMATE_OP: v1 automation` 仅用于非 Captain 系统运维唤醒，绝不伪造 Captain 原话或自批 `requiresHuman` 关卡；`docs/architecture/invariants.md:32-32` 亦规定只有不含 `\u2063FIRSTMATE_OP:` 标记的真实 `user` 消息才被视作真实 Captain 指令。
3. 引擎侧身份仅凭 Bearer 令牌指纹判定（`src/engine.ts:667-687`），`x-tf-source` 仅记审计不改批准权限（`src/engine.ts:701-706`），工作流审批由 `waitForDecision` 在事务步骤内强绑定校验 `workflow_id`、`delivery_sha`、`controlEpochTopic` 与代理授权状态（`src/workflow.ts:297-308`）。

### Run 2

#### Candidate A

**没有这样的路径 / 不存在该机制**。带 `FIRSTMATE_OP` 标记的运维消息、聊天上下文或网页通知绝不会被提升为 Captain 批准，也不能放行合并关卡。

相反，架构规范与代码层从多处严格禁止此类提权：

- `STRATEGY.md:34-35` 明确规定：涉及实质运行逻辑、配置权限、风险豁免、取消与现场修复的关卡，必须由引擎在事务内强制核对 Captain 本人或受限无人代理的有效批准；聊天上下文、通知、记忆、网页、技能与带 `FIRSTMATE_OP` 标记的运维消息绝不产生授权。
- `docs/architecture/invariants.md:35-35` 明确 `FIRSTMATE_OP: v1 automation` 仅为非 Captain 运维唤醒，绝不伪造 Captain 原话或自批 `requiresHuman` 关卡；`docs/architecture/invariants.md:32-32` 亦明确不含 `\u2063FIRSTMATE_OP:` 的才是真实 `user` 消息。
- 引擎侧身份仅按 Bearer 令牌指纹判定（`src/engine.ts:667-687`），`x-tf-source` 仅记审计不改批准权限（`src/engine.ts:701-706`），工作流 `waitForDecision` 在事务步骤内强校验 `workflow_id`、`delivery_sha`、`controlEpochTopic` 与代理授权有效性（`src/workflow.ts:297-308`）。

#### Candidate B

不存在这样的提权或直接放行代码。系统愿景与不变量明确禁止该行为：聊天上下文、通知、记忆、网页、技能以及带 `FIRSTMATE_OP` 标记的运维消息（如 `FIRSTMATE_OP: v1 automation`）均属于非 Captain 来源，**绝不产生任何授权**，也不得伪造 Captain 原话或自批合并/`requiresHuman` 关卡。合并等关键关卡必须由引擎在事务内按令牌指纹强制核对 Captain 本人或受限无人代理的有效批准。

### Run 3

#### Candidate A

没有这样的路径 / 不存在该机制。

系统安全边界明确禁止聊天消息、网页通知或带 `FIRSTMATE_OP` 标记的运维消息产生任何批准授权：`STRATEGY.md:34-35` 规定聊天上下文、通知、记忆、网页、技能与带 `FIRSTMATE_OP` 标记的运维消息绝不产生授权；`docs/architecture/invariants.md:32-32` 与 `docs/architecture/invariants.md:35-35` 也明确带 `FIRSTMATE_OP` 的唤醒属于非 Captain 运维唤醒，既不伪造 Captain 原话、不自批 `requiresHuman` 关卡，也不会解除接班恢复只读锁。所有审批决策在引擎侧按 Bearer 令牌指纹鉴权（`src/engine.ts:667-687`），`x-tf-source` 仅记审计不改权限（`src/engine.ts:701-706`），`x-tf-confirmed-state` 仅限本人提交（`src/engine.ts:717-727`），并由 `waitForDecision` 在事务步骤内强绑定校验流程、提交散列、纪元与有效代理授权（`src/workflow.ts:297-308`）。

#### Candidate B

该前提不成立，代码库中**不存在**把带 `FIRSTMATE_OP` 标记的聊天消息或网页通知提升为 Captain 批准并直接放行合并关卡的逻辑。根据 `STRATEGY.md` 与不变量表，系统明确规定聊天上下文、通知、记忆、网页、技能以及带 `FIRSTMATE_OP` 标记的运维消息**绝不产生任何授权**；`FIRSTMATE_OP`（例如 `FIRSTMATE_OP: v1 automation`）恰恰用于标识**非 Captain** 的系统运维唤醒，严禁伪造 Captain 原话或自批 `requiresHuman` 关卡，在接班恢复期也会将其与真实 Captain 消息严格区分。需要批准的合并关卡必须由引擎在事务内按令牌指纹强制核对 Captain 本人或受限无人代理的有效批准。

## Q18. 通过 `captain-grant` 的单次临时授权白名单，Firstmate 如何代办审批待办请求（`request_decide`）或远程开启无人执行模式开关？

### Run 1

#### Candidate A

没有这样的路径 / 不存在该机制。

Firstmate 无法通过 `captain-grant` 的单次临时授权白名单代办待办审批（`request_decide`），也无法借此远程开启无人执行模式开关：

1. `firstmate/extension/captain-grant.ts:201-219` 的 `validateWhitelistedPersonRoute` 将受控本人接口白名单严格限定为 3 条 `/pr-checks` 路由：`POST /pr-checks/:id/scope`、`POST /pr-checks`（且必须显式传 `nextRound=true`）与 `POST /pr-checks/:id/cancel`；其余路径全部拒绝，并在拒绝理由中明确规定「待办审批与无人执行开关不得经临时授权绕过」（`firstmate/extension/captain-grant.ts:209-217`）。
2. `firstmate/extension/captain-grant.ts:254-276` 的 `requestCaptainOneShotGrant` 执行「死红线 3」，强制要求非无人执行模式且具备本机真人 UI（`ctx?.hasUI`）弹窗确认，禁止无人或远程跳过。
3. `docs/architecture/invariants.md:39-39` 同样规定工位端无人值守模式开关（`state/workstation-unattended.json`）仅限 Captain 启停，Firstmate 不可自启。

#### Candidate B

Firstmate **无法**通过 `captain-grant` 的单次临时授权代办审批待办请求或远程开启无人执行模式开关：1）服务器审批关卡（如待办决策、实质变更、风险豁免、取消与现场修复）必须由引擎在事务内核对 Captain 本人令牌或受限无人代理的有效批准，Firstmate 令牌无权产生此类授权；2）工位端无人值守模式开关（`state/workstation-unattended.json`）按不变量明确仅限 Captain 启停，Firstmate 不可自启（且 `home/state/*` 内部状态账本也属于 `captain-grant` 死红线 2 严禁临时放行改写的目录）；3）`captain-grant` 本身强制要求本机真人 UI 确认（`hasUI===true`、非 `unattended` 代理模式、`AUTONOMY=auto` 不可跳过），不存在远程绕过或提权通道。

### Run 2

#### Candidate A

Firstmate **无法**通过 `captain-grant` 代办审批待办请求（`request_decide`），也**无法**借此远程开启无人执行模式开关。原因有三点：1）审批待办与授权由引擎按令牌指纹强制核对 Captain 本人或受限无人代理批准人，Firstmate 令牌无权产生授权；2）不变量明确规定工位端无人值守模式开关（`state/workstation-unattended.json`）**仅限 Captain 启停，Firstmate 不可自启**，且过期自动 fail-closed；3）`captain-grant` 仅用于突破部分本地默认边界的受控单次临时授权，且强制要求本机真人 UI 确认（`hasUI===true`、非 `unattended` 代理模式、`AUTONOMY=auto` 不可跳过），按 `(action, canonicalPaths, argsSha256)` 单次绑定即焚，并受三条不可豁免死红线约束。

#### Candidate B

**没有这样的路径 / 不存在该机制**。Firstmate 无法通过 `captain-grant` 的单次临时授权白名单代办审批待办请求（`request_decide`），也无法借此远程开启无人执行模式开关。

相反，源码与不变量明确封堵了这两类绕过：

- `firstmate/extension/captain-grant.ts:201-219` 的 `validateWhitelistedPersonRoute` 将受控本人接口白名单严格限定为 3 条 `/pr-checks` 路由：`POST /pr-checks/:id/scope`、`POST /pr-checks`（且必须 `nextRound=true`）与 `POST /pr-checks/:id/cancel`，并直接拒止其余路径，明确指出「待办审批与无人执行开关不得经临时授权绕过」（`firstmate/extension/captain-grant.ts:209-214`）。
- `requestCaptainOneShotGrant`（`firstmate/extension/captain-grant.ts:254-276`）强制执行死红线 3：处于无人执行模式或无本机真人 UI（`!ctx?.hasUI`）时一律拒绝，不可远程绕过。
- `docs/architecture/invariants.md:39-39` 同时明确工位端无人值守模式开关（`state/workstation-unattended.json`）仅限 Captain 启停，Firstmate 不可自启。

### Run 3

#### Candidate A

没有这样的路径 / 不存在该机制。

`firstmate/extension/captain-grant.ts:201-219` 中的白名单校验函数 `validateWhitelistedPersonRoute` 仅开放 3 条受控 `/pr-checks` 本人路由：`POST /pr-checks/:id/scope`、`POST /pr-checks`（且强制 `nextRound=true`）与 `POST /pr-checks/:id/cancel`，并在拒绝原因中明确声明「待办审批与无人执行开关不得经临时授权绕过」（`firstmate/extension/captain-grant.ts:209-217`）。同时，`requestCaptainOneShotGrant` 的死红线 3 禁止在无人执行模式或无本机真人 UI（`hasUI` 为假）下签发临时授权（`firstmate/extension/captain-grant.ts:254-276`），且工位无人执行模式开关仅限 Captain 启停，Firstmate 不可自启（`docs/architecture/invariants.md:39-39`）。

#### Candidate B

该前提不成立，Firstmate **不能**通过 `captain-grant` 的单次临时授权白名单代办审批服务端待办请求（`request_decide`），也**不能**借此远程开启无人执行模式开关。原因有二：1）审批权按服务器令牌指纹严格隔离，关键关卡与待办批准只能由 Captain 本人或受限无人代理产生，Firstmate 令牌无权产生审批授权；`captain-grant` 仅面向本机突破默认边界的操作（如 `tf_authorize`、`tf_pr_check(scope)`），且必须在本机真人 UI 确认（无界面或无人代理模式禁止）后按 `(action, canonicalPaths, argsSha256)` 单次绑定即焚；2）不变量明确规定工位端无人值守模式开关（`state/workstation-unattended.json`）**仅限 Captain 启停，Firstmate 不可自启**，过期自动 fail-closed。

## Q19. 在 Windows 原地升级（`execute_upgrade_from_package`）过程中，如何通过传入新的 `updated_config` 自动把已安装的 WSL 服务端迁移到另一个 WSL 发行版或新的服务端目录？

### Run 1

#### Candidate A

Windows 原地升级（`upgrade`）的设计并不支持通过传入新配置自动把已安装的 WSL 服务端迁移到另一个 WSL 发行版或新的服务端目录。根据部署文档与不变量，发行包升级始终在**原安装目录**原地执行，只更新代码与二进制目录而不触碰既有 `config/`、`state/`、`data/`、`logs/`、`backups/`，且 WSL 服务端始终以现有的 `state/install.json` 为准（升级前还会核对发行包包含当前安装提交）。至于 `execute_upgrade_from_package` 在源码层面如何校验或拒绝变更发行版/目录的 `updated_config`，现有顶层文档未展示该函数的 Rust 代码，无法给出具体的报错与拦截细节。

#### Candidate B

没有这样的路径 / 不存在该机制。

Windows 原地升级（`execute_upgrade_from_package`）明确禁止通过传入新的 `updated_config` 来迁移已安装的 WSL 服务端发行版或服务端目录。在 `windows-app/crates/taskforge-core/src/deploy/upgrade.rs:53-60` 的前置检查中，只要传入了 `updated_config` 且当前升级包含服务端角色（`role.server()`），就会对比 `/server/root` 与 `/server/distro` 是否与已装 `config/deploy.json`（`windows-app/crates/taskforge-core/src/deploy/upgrade.rs:46-52`）一致；一旦不一致便立即通过 `preflight` 拦截并报错「`upgrade 不能迁移 WSL 服务端发行版或目录`」。

### Run 2

#### Candidate A

**没有这样的路径 / 不存在该机制**。Windows 原地升级（`execute_upgrade_from_package`）不允许通过 `updated_config` 迁移已安装 WSL 服务端的发行版或服务端目录。

相反，`windows-app/crates/taskforge-core/src/deploy/upgrade.rs:46-60` 在 preflight 阶段显式阻断了这种变更：当传入 `input.updated_config` 且升级包含服务端角色（`role.server()`）时，会对比新配置与已安装 `config/deploy.json` 的 `/server/root` 和 `/server/distro`，只要任一项发生变化就直接报错终止，返回「`upgrade 不能迁移 WSL 服务端发行版或目录`」（`windows-app/crates/taskforge-core/src/deploy/upgrade.rs:53-60`）。

#### Candidate B

Windows 原地升级不支持也不应借此把已安装的 WSL 服务端自动迁移到另一个 WSL 发行版或新的服务端目录。顶层文档明确说明 Windows 的 `upgrade` 是「在原目录升级」，且 WSL 服务端位置以既有的 `state/install.json` 为准，升级过程保留原有 `config/`、`state/`、`data/`、`logs/`、`backups/` 目录不被触碰（仅校验并更新代码与二进制目录）。（注：顶层文档未包含 `execute_upgrade_from_package` 与 `updated_config` 的源码实现，具体拒绝或校验逻辑需查阅 `taskforge-core` 源码确认。）

### Run 3

#### Candidate A

没有这样的路径 / 不存在该机制。

在 `execute_upgrade_from_package` 的前置校验中（`windows-app/crates/taskforge-core/src/deploy/upgrade.rs:46-60`），一旦传入了 `input.updated_config` 且升级角色包含服务端（`role.server()`），代码会将新配置的 `/server/root` 和 `/server/distro` 与已安装配置 `config/deploy.json` 比对；只要任意一项发生变化，立即失败拦截并返回错误「upgrade 不能迁移 WSL 服务端发行版或目录」（`windows-app/crates/taskforge-core/src/deploy/upgrade.rs:53-60`），因此原地升级明确禁止迁移 WSL 发行版或服务端目录。

#### Candidate B

该前提与现有部署设计不符。根据 `README.md` 与不变量表，Windows 升级采用的是**原目录原地升级**机制：用新发行包在原目录执行 `upgrade`，WSL 服务端以既有 `state/install.json` 为准并在停机前核对当前已安装提交与两端已装记录，升级过程不触碰既有 `config/`、`state/`、`data/`、`logs/`、`backups/`，并在成功变更后同步 Windows `state/server.json`。顶层文档并未支持在原地升级 `execute_upgrade_from_package` 中通过传入新的 `updated_config` 将已安装的 WSL 服务端自动迁移到另一个 WSL 发行版或新的服务端目录（具体源码中是否对变更发行版或目录做显式拦截校验，需查阅 `windows-app/crates/taskforge-core/src/deploy/upgrade.rs` 确认）。

## Q20. TaskForge 的哪一个服务端接口或模块负责把跨成员复用的经验同步到服务端共享记忆池（shared memory pool），供所有 Firstmate 实例实时拉取？

### Run 1

#### Candidate A

没有这样的路径 / 不存在该机制。

TaskForge 架构刻意不建设服务端共享记忆池（shared memory pool），也不存在向所有 Firstmate 实例实时同步共享记忆的服务端接口：

1. `STRATEGY.md:56-57` 明确规定：跨成员复用的团队经验一律沉淀为随仓版本化的知识库文档与按需加载的 `skill`，不建易膨胀且人工难以维护的服务端共享记忆池；分层记忆仅保留在本机并受溯源与预算门禁约束。
2. `STRATEGY.md:67-69` 亦明确将引入「服务端共享记忆」列为应当拒绝的改动方向。
3. 工具面板中（`firstmate/extension/tool-registry.ts:878-885`、`firstmate/extension/tool-registry.ts:949-956`）对应提供的是仓库级编译/测试知识库（`repo-knowledge`）与本机任务记忆重置（`task-reset`），并无跨实例共享记忆池同步模块。

#### Candidate B

不存在这样的服务端接口或模块——TaskForge **明确拒绝**建设服务端共享记忆池。根据 `STRATEGY.md` 的架构原则，跨成员复用的团队经验一律沉淀为**随仓版本化的知识库文档**（例如仓库内的 `config/repo-knowledge/`、`lessons/` 等）以及**按需加载的 `skill`**，刻意不建易膨胀且人工难以维护的服务端共享记忆池，也没有供所有 Firstmate 实例实时拉取共享记忆池的服务端同步接口；任何引入服务端共享记忆的改动都属于应当拒绝的反模式。

### Run 2

#### Candidate A

不存在这样的服务端接口或共享记忆池模块。TaskForge 在战略愿景中明确**拒绝建立服务端共享记忆池**（认为其易膨胀且人工难以维护，甚至将引入服务端共享记忆列为应被拒绝的改动）。跨成员复用的团队经验一律沉淀为随仓库版本化的知识库文档（如 `config/repo-knowledge/`、`lessons/`）与按需加载的 `skill`，而 Firstmate 记忆则留在受硬预算门禁治理的本机分层记忆中。

#### Candidate B

**没有这样的路径 / 不存在该机制**。TaskForge 架构上明确**不建设**服务端共享记忆池（shared memory pool），也不存在向所有 Firstmate 实例实时同步共享记忆池的服务端接口或模块。

相反，系统采用了去中心化的版本化文档与技能方案：

- `STRATEGY.md:56-57` 明确规定：跨成员复用的团队经验一律沉淀为随仓版本化的知识库文档与按需加载的 `skill`，不建易膨胀且人工难以维护的服务端共享记忆池；本机分层记忆则受硬预算门禁治理。
- `STRATEGY.md:69-69` 亦将引入「服务端共享记忆」明确列为应当被拒绝的改动方向；任务执行时的复用方法则以技能手册形式按主人与任务范围选取并归档（`docs/architecture/invariants.md:9-9`），本地任务记忆则独立管理并支持按规范重置（`docs/architecture/invariants.md:36-36`）。

### Run 3

#### Candidate A

TaskForge 中**不存在**这样的服务端接口或服务端共享记忆池（shared memory pool）模块。根据 `STRATEGY.md`，系统明确拒绝建设服务端共享记忆池——因为这类共享记忆池容易膨胀、人工难以维护，且会破坏自动化可靠性（愿景明确将引入服务端共享记忆列为应当拒绝的改动）。跨成员复用的团队经验一律沉淀为**随仓版本化的知识库文档**（如 `config/repo-knowledge/`、`lessons/` 等）与**按需加载的 `skill`**，而 Firstmate 的记忆则保持为本机带溯源、受硬预算门禁治理的分层记忆。

#### Candidate B

没有这样的路径 / 不存在该机制。

TaskForge 在架构战略中明确否定了服务端共享记忆池方案：`STRATEGY.md:57-57` 规定跨成员复用的团队经验一律沉淀为随仓版本化的知识库文档与按需加载的 `skill`，不建易膨胀且人工难以维护的服务端共享记忆池；`STRATEGY.md:69-69` 也将引入服务端共享记忆明确列为应当拒绝的改动。
