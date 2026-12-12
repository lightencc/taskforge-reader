# Grading sheet

Pack 3c2ae3ac2c35629b2782e17c6f9aab69fa92c9ff9d05e93b61cee308f89c93f5

## 1. M1-3 correctness

| Trial   | Score (0/1) | Notes |
| ------- | ----------- | ----- |
| Q1.1.A  |             |       |
| Q1.1.B  |             |       |
| Q1.2.A  |             |       |
| Q1.2.B  |             |       |
| Q1.3.A  |             |       |
| Q1.3.B  |             |       |
| Q2.1.A  |             |       |
| Q2.1.B  |             |       |
| Q2.2.A  |             |       |
| Q2.2.B  |             |       |
| Q2.3.A  |             |       |
| Q2.3.B  |             |       |
| Q3.1.A  |             |       |
| Q3.1.B  |             |       |
| Q3.2.A  |             |       |
| Q3.2.B  |             |       |
| Q3.3.A  |             |       |
| Q3.3.B  |             |       |
| Q4.1.A  |             |       |
| Q4.1.B  |             |       |
| Q4.2.A  |             |       |
| Q4.2.B  |             |       |
| Q4.3.A  |             |       |
| Q4.3.B  |             |       |
| Q5.1.A  |             |       |
| Q5.1.B  |             |       |
| Q5.2.A  |             |       |
| Q5.2.B  |             |       |
| Q5.3.A  |             |       |
| Q5.3.B  |             |       |
| Q6.1.A  |             |       |
| Q6.1.B  |             |       |
| Q6.2.A  |             |       |
| Q6.2.B  |             |       |
| Q6.3.A  |             |       |
| Q6.3.B  |             |       |
| Q7.1.A  |             |       |
| Q7.1.B  |             |       |
| Q7.2.A  |             |       |
| Q7.2.B  |             |       |
| Q7.3.A  |             |       |
| Q7.3.B  |             |       |
| Q8.1.A  |             |       |
| Q8.1.B  |             |       |
| Q8.2.A  |             |       |
| Q8.2.B  |             |       |
| Q8.3.A  |             |       |
| Q8.3.B  |             |       |
| Q9.1.A  |             |       |
| Q9.1.B  |             |       |
| Q9.2.A  |             |       |
| Q9.2.B  |             |       |
| Q9.3.A  |             |       |
| Q9.3.B  |             |       |
| Q10.1.A |             |       |
| Q10.1.B |             |       |
| Q10.2.A |             |       |
| Q10.2.B |             |       |
| Q10.3.A |             |       |
| Q10.3.B |             |       |
| Q11.1.A |             |       |
| Q11.1.B |             |       |
| Q11.2.A |             |       |
| Q11.2.B |             |       |
| Q11.3.A |             |       |
| Q11.3.B |             |       |
| Q12.1.A |             |       |
| Q12.1.B |             |       |
| Q12.2.A |             |       |
| Q12.2.B |             |       |
| Q12.3.A |             |       |
| Q12.3.B |             |       |
| Q13.1.A |             |       |
| Q13.1.B |             |       |
| Q13.2.A |             |       |
| Q13.2.B |             |       |
| Q13.3.A |             |       |
| Q13.3.B |             |       |
| Q14.1.A |             |       |
| Q14.1.B |             |       |
| Q14.2.A |             |       |
| Q14.2.B |             |       |
| Q14.3.A |             |       |
| Q14.3.B |             |       |
| Q15.1.A |             |       |
| Q15.1.B |             |       |
| Q15.2.A |             |       |
| Q15.2.B |             |       |
| Q15.3.A |             |       |
| Q15.3.B |             |       |
| Q16.1.A |             |       |
| Q16.1.B |             |       |
| Q16.2.A |             |       |
| Q16.2.B |             |       |
| Q16.3.A |             |       |
| Q16.3.B |             |       |
| Q17.1.A |             |       |
| Q17.1.B |             |       |
| Q17.2.A |             |       |
| Q17.2.B |             |       |
| Q17.3.A |             |       |
| Q17.3.B |             |       |
| Q18.1.A |             |       |
| Q18.1.B |             |       |
| Q18.2.A |             |       |
| Q18.2.B |             |       |
| Q18.3.A |             |       |
| Q18.3.B |             |       |
| Q19.1.A |             |       |
| Q19.1.B |             |       |
| Q19.2.A |             |       |
| Q19.2.B |             |       |
| Q19.3.A |             |       |
| Q19.3.B |             |       |
| Q20.1.A |             |       |
| Q20.1.B |             |       |
| Q20.2.A |             |       |
| Q20.2.B |             |       |
| Q20.3.A |             |       |
| Q20.3.B |             |       |

## 2. M1-1 flow anchors

| Sample | Group                      | Claim                                                                                                                                                       | Anchor                                                           | Excerpt summary                                                                                                                                                  | 支持/不支持 | Notes |
| ------ | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----- |
| F1.1   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 - 关键论断与步骤 1（从安装器或命令行入口出发，经互斥锁、清单校验、分阶段解压配置、升级前置护栏到备份回滚。）                 | windows-app/crates/taskforge-core/src/deploy/install.rs:4-25     | 符号 execute_fresh_install，已核验区间 windows-app/crates/taskforge-core/src/deploy/install.rs:4-25（不复制源码原文，请在本机 taskforge-mvp 对应行核对）         |             |       |
| F1.2   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 - 关键论断与步骤 5（从安装器或命令行入口出发，经互斥锁、清单校验、分阶段解压配置、升级前置护栏到备份回滚。）                 | windows-app/crates/taskforge-core/src/deploy/lifecycle.rs:35-75  | 符号 start_role，已核验区间 windows-app/crates/taskforge-core/src/deploy/lifecycle.rs:35-75（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                 |             |       |
| F1.3   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 - 关键论断与步骤 3（从安装器或命令行入口出发，经互斥锁、清单校验、分阶段解压配置、升级前置护栏到备份回滚。）                 | windows-app/crates/taskforge-core/src/deploy/upgrade.rs:20-70    | 符号 execute_upgrade_from_package，已核验区间 windows-app/crates/taskforge-core/src/deploy/upgrade.rs:20-70（不复制源码原文，请在本机 taskforge-mvp 对应行核对） |             |       |
| F1.4   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 - 关键论断与步骤 2（从安装器或命令行入口出发，经互斥锁、清单校验、分阶段解压配置、升级前置护栏到备份回滚。）                 | windows-app/crates/taskforge-core/src/deploy/install.rs:27-85    | 符号 execute_install_from_package，已核验区间 windows-app/crates/taskforge-core/src/deploy/install.rs:27-85（不复制源码原文，请在本机 taskforge-mvp 对应行核对） |             |       |
| F1.5   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 - 关键论断与步骤 4（从安装器或命令行入口出发，经互斥锁、清单校验、分阶段解压配置、升级前置护栏到备份回滚。）                 | windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-378 | 符号 rollback_role_to_backup，已核验区间 windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-378（不复制源码原文，请在本机 taskforge-mvp 对应行核对）   |             |       |
| F2.1   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 - 关键论断与步骤 1（跟踪 DBOS 任务主流程从加载模板、打包规则、工位长轮询领取、结果校验到访问上限终止。）                     | src/workflow.ts:256-279                                          | 符号 resolveImplementationRef，已核验区间 src/workflow.ts:256-279（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                           |             |       |
| F2.2   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 - 关键论断与步骤 3（跟踪 DBOS 任务主流程从加载模板、打包规则、工位长轮询领取、结果校验到访问上限终止。）                     | src/workflow.ts:360-419                                          | 符号 (block)，已核验区间 src/workflow.ts:360-419（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                                            |             |       |
| F2.3   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 - 关键论断与步骤 5（跟踪 DBOS 任务主流程从加载模板、打包规则、工位长轮询领取、结果校验到访问上限终止。）                     | worker/report.ts:1-18                                            | 符号 reportSummary，已核验区间 worker/report.ts:1-18（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                                        |             |       |
| F2.4   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 - 关键论断与步骤 2（跟踪 DBOS 任务主流程从加载模板、打包规则、工位长轮询领取、结果校验到访问上限终止。）                     | src/workflow.ts:281-339                                          | 符号 taskWorkflowImpl，已核验区间 src/workflow.ts:281-339（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                                   |             |       |
| F2.5   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 - 关键论断与步骤 4（跟踪 DBOS 任务主流程从加载模板、打包规则、工位长轮询领取、结果校验到访问上限终止。）                     | src/engine.ts:728-735                                            | 符号 handle，已核验区间 src/engine.ts:728-735（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                                               |             |       |
| F3.1   | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 - 关键论断与步骤 2（追踪 `tf_ops` 工具从参数白名单校验、动作路由分发到无人值守本地能力门禁的完整路径。）    | firstmate/extension/tool-registry.ts:954-965                     | 符号 (block)，已核验区间 firstmate/extension/tool-registry.ts:954-965（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                       |             |       |
| F3.2   | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 - 关键论断与步骤 3（追踪 `tf_ops` 工具从参数白名单校验、动作路由分发到无人值守本地能力门禁的完整路径。）    | firstmate/extension/ops/unattended-gate.ts:13-43                 | 符号 authorizeLocalOperation，已核验区间 firstmate/extension/ops/unattended-gate.ts:13-43（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                   |             |       |
| F3.3   | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 - 关键论断与步骤 4（追踪 `tf_ops` 工具从参数白名单校验、动作路由分发到无人值守本地能力门禁的完整路径。）    | firstmate/extension/ops/unattended-gate.ts:44-65                 | 符号 (block)，已核验区间 firstmate/extension/ops/unattended-gate.ts:44-65（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                   |             |       |
| F3.4   | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 - 关键论断与步骤 1（追踪 `tf_ops` 工具从参数白名单校验、动作路由分发到无人值守本地能力门禁的完整路径。）    | firstmate/extension/tool-registry.ts:878-920                     | 符号 (block)，已核验区间 firstmate/extension/tool-registry.ts:878-920（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                       |             |       |
| F3.5   | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 - 关键论断与步骤 5（追踪 `tf_ops` 工具从参数白名单校验、动作路由分发到无人值守本地能力门禁的完整路径。）    | firstmate/extension/ops/workstation-ops.ts:14-53                 | 符号 workstationStatus，已核验区间 firstmate/extension/ops/workstation-ops.ts:14-53（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                         |             |       |
| F4.1   | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 - 关键论断与步骤 1（说明引擎令牌鉴权、确认态校验、工作流审批绑定与 Firstmate 单次临时授权红线如何协同防绕过。） | src/engine.ts:667-687                                            | 符号 authenticate，已核验区间 src/engine.ts:667-687（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                                         |             |       |
| F4.2   | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 - 关键论断与步骤 5（说明引擎令牌鉴权、确认态校验、工作流审批绑定与 Firstmate 单次临时授权红线如何协同防绕过。） | firstmate/extension/captain-grant.ts:254-304                     | 符号 requestCaptainOneShotGrant，已核验区间 firstmate/extension/captain-grant.ts:254-304（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                    |             |       |
| F4.3   | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 - 关键论断与步骤 4（说明引擎令牌鉴权、确认态校验、工作流审批绑定与 Firstmate 单次临时授权红线如何协同防绕过。） | firstmate/extension/captain-grant.ts:183-219                     | 符号 validateWhitelistedPersonRoute，已核验区间 firstmate/extension/captain-grant.ts:183-219（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                |             |       |
| F4.4   | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 - 关键论断与步骤 3（说明引擎令牌鉴权、确认态校验、工作流审批绑定与 Firstmate 单次临时授权红线如何协同防绕过。） | src/workflow.ts:297-308                                          | 符号 waitForDecision，已核验区间 src/workflow.ts:297-308（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                                    |             |       |
| F4.5   | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 - 关键论断与步骤 2（说明引擎令牌鉴权、确认态校验、工作流审批绑定与 Firstmate 单次临时授权红线如何协同防绕过。） | src/engine.ts:700-727                                            | 符号 handle，已核验区间 src/engine.ts:700-727（不复制源码原文，请在本机 taskforge-mvp 对应行核对）                                                               |             |       |

## 3. M1-7 wiki checks

| Sample | Group                      | Claim                                                                          | Anchor                                                           | Excerpt summary                                                                                    | 支持/不支持 | Notes |
| ------ | -------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------- | ----- |
| W1.1   | overview                   | TaskForge MVP 总览 锚点 [^3] 支撑页内对应事实论断                              | src/workflow.ts:281-319                                          | src/workflow.ts:281-319（符号 taskWorkflowImpl）                                                   |             |       |
| W1.2   | overview                   | TaskForge MVP 总览 锚点 [^4] 支撑页内对应事实论断                              | firstmate/extension/tool-registry.ts:878-965                     | firstmate/extension/tool-registry.ts:878-965（符号 block）                                         |             |       |
| W1.3   | overview                   | TaskForge MVP 总览 锚点 [^2] 支撑页内对应事实论断                              | src/engine.ts:667-687                                            | src/engine.ts:667-687（符号 authenticate）                                                         |             |       |
| W1.4   | overview                   | TaskForge MVP 总览 锚点 [^1] 支撑页内对应事实论断                              | STRATEGY.md#授权显式绑定，按实质影响过滤决策                     | STRATEGY.md#授权显式绑定，按实质影响过滤决策                                                       |             |       |
| W1.5   | overview                   | TaskForge MVP 总览 锚点 [^5] 支撑页内对应事实论断                              | windows-app/crates/taskforge-core/src/deploy/install.rs:27-67    | windows-app/crates/taskforge-core/src/deploy/install.rs:27-67（符号 execute_install_from_package） |             |       |
| W2.1   | intent.core                | 目标、非目标与核心术语 锚点 [^5] 支撑页内对应事实论断                          | STRATEGY.md#自述不算完成，证据绑定提交并异模制衡                 | STRATEGY.md#自述不算完成，证据绑定提交并异模制衡                                                   |             |       |
| W2.2   | intent.core                | 目标、非目标与核心术语 锚点 [^3] 支撑页内对应事实论断                          | STRATEGY.md#重启无感接班，精准供给上下文与经验                   | STRATEGY.md#重启无感接班，精准供给上下文与经验                                                     |             |       |
| W2.3   | intent.core                | 目标、非目标与核心术语 锚点 [^1] 支撑页内对应事实论断                          | STRATEGY.md#授权显式绑定，按实质影响过滤决策                     | STRATEGY.md#授权显式绑定，按实质影响过滤决策                                                       |             |       |
| W2.4   | intent.core                | 目标、非目标与核心术语 锚点 [^2] 支撑页内对应事实论断                          | STRATEGY.md#主管主动统筹协同，工位隔离承载执行                   | STRATEGY.md#主管主动统筹协同，工位隔离承载执行                                                     |             |       |
| W2.5   | intent.core                | 目标、非目标与核心术语 锚点 [^4] 支撑页内对应事实论断                          | src/engine.ts:667-687                                            | src/engine.ts:667-687（符号 authenticate）                                                         |             |       |
| W3.1   | intent.invariants          | 核心不变量清单 锚点 [^3] 支撑页内对应事实论断                                  | src/workflow.ts:297-308                                          | src/workflow.ts:297-308（符号 waitForDecision）                                                    |             |       |
| W3.2   | intent.invariants          | 核心不变量清单 锚点 [^1] 支撑页内对应事实论断                                  | docs/architecture/invariants.md#不变量                           | docs/architecture/invariants.md#不变量                                                             |             |       |
| W3.3   | intent.invariants          | 核心不变量清单 锚点 [^5] 支撑页内对应事实论断                                  | windows-app/crates/taskforge-core/src/deploy/upgrade.rs:48-60    | windows-app/crates/taskforge-core/src/deploy/upgrade.rs:48-60（符号 execute_upgrade_from_package） |             |       |
| W3.4   | intent.invariants          | 核心不变量清单 锚点 [^4] 支撑页内对应事实论断                                  | firstmate/extension/captain-grant.ts:183-219                     | firstmate/extension/captain-grant.ts:183-219（符号 validateWhitelistedPersonRoute）                |             |       |
| W3.5   | intent.invariants          | 核心不变量清单 锚点 [^2] 支撑页内对应事实论断                                  | src/engine.ts:667-687                                            | src/engine.ts:667-687（符号 authenticate）                                                         |             |       |
| W4.1   | arch.overview              | 架构总览与依赖规则 锚点 [^3] 支撑页内对应事实论断                              | windows-app/crates/taskforge-core/src/deploy/mod.rs:73-120       | windows-app/crates/taskforge-core/src/deploy/mod.rs:73-120（符号 block）                           |             |       |
| W4.2   | arch.overview              | 架构总览与依赖规则 锚点 [^4] 支撑页内对应事实论断                              | worker/report.ts:1-18                                            | worker/report.ts:1-18（符号 reportSummary）                                                        |             |       |
| W4.3   | arch.overview              | 架构总览与依赖规则 锚点 [^1] 支撑页内对应事实论断                              | src/engine.ts:689-741                                            | src/engine.ts:689-741（符号 handle）                                                               |             |       |
| W4.4   | arch.overview              | 架构总览与依赖规则 锚点 [^2] 支撑页内对应事实论断                              | firstmate/extension/tool-registry.ts:878-965                     | firstmate/extension/tool-registry.ts:878-965（符号 block）                                         |             |       |
| W4.5   | arch.overview              | 架构总览与依赖规则 锚点 [^5] 支撑页内对应事实论断                              | src/workflow.ts:281-319                                          | src/workflow.ts:281-319（符号 taskWorkflowImpl）                                                   |             |       |
| W5.1   | module.engine              | 模块：核心引擎与流程编排（engine） 锚点 [^5] 支撑页内对应事实论断              | worker/report.ts:1-18                                            | worker/report.ts:1-18（符号 reportSummary）                                                        |             |       |
| W5.2   | module.engine              | 模块：核心引擎与流程编排（engine） 锚点 [^2] 支撑页内对应事实论断              | src/engine.ts:689-741                                            | src/engine.ts:689-741（符号 handle）                                                               |             |       |
| W5.3   | module.engine              | 模块：核心引擎与流程编排（engine） 锚点 [^4] 支撑页内对应事实论断              | src/workflow.ts:360-419                                          | src/workflow.ts:360-419（符号 block）                                                              |             |       |
| W5.4   | module.engine              | 模块：核心引擎与流程编排（engine） 锚点 [^1] 支撑页内对应事实论断              | src/engine.ts:667-687                                            | src/engine.ts:667-687（符号 authenticate）                                                         |             |       |
| W5.5   | module.engine              | 模块：核心引擎与流程编排（engine） 锚点 [^3] 支撑页内对应事实论断              | src/workflow.ts:281-339                                          | src/workflow.ts:281-339（符号 taskWorkflowImpl）                                                   |             |       |
| W6.1   | module.firstmate           | 模块：Firstmate 扩展与运维工具（firstmate） 锚点 [^4] 支撑页内对应事实论断     | firstmate/extension/captain-grant.ts:254-304                     | firstmate/extension/captain-grant.ts:254-304（符号 requestCaptainOneShotGrant）                    |             |       |
| W6.2   | module.firstmate           | 模块：Firstmate 扩展与运维工具（firstmate） 锚点 [^1] 支撑页内对应事实论断     | firstmate/extension/tool-registry.ts:878-965                     | firstmate/extension/tool-registry.ts:878-965（符号 block）                                         |             |       |
| W6.3   | module.firstmate           | 模块：Firstmate 扩展与运维工具（firstmate） 锚点 [^2] 支撑页内对应事实论断     | firstmate/extension/ops/unattended-gate.ts:13-65                 | firstmate/extension/ops/unattended-gate.ts:13-65（符号 authorizeLocalOperation）                   |             |       |
| W6.4   | module.firstmate           | 模块：Firstmate 扩展与运维工具（firstmate） 锚点 [^3] 支撑页内对应事实论断     | firstmate/extension/captain-grant.ts:129-219                     | firstmate/extension/captain-grant.ts:129-219（符号 validateWhitelistedPersonRoute）                |             |       |
| W6.5   | module.firstmate           | 模块：Firstmate 扩展与运维工具（firstmate） 锚点 [^5] 支撑页内对应事实论断     | firstmate/extension/ops/workstation-ops.ts:14-53                 | firstmate/extension/ops/workstation-ops.ts:14-53（符号 workstationStatus）                         |             |       |
| W7.1   | module.deploy              | 模块：Windows 部署内核（taskforge-core） 锚点 [^1] 支撑页内对应事实论断        | windows-app/crates/taskforge-core/src/deploy/install.rs:27-85    | windows-app/crates/taskforge-core/src/deploy/install.rs:27-85（符号 execute_install_from_package） |             |       |
| W7.2   | module.deploy              | 模块：Windows 部署内核（taskforge-core） 锚点 [^3] 支撑页内对应事实论断        | windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-378 | windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-378（符号 rollback_role_to_backup）   |             |       |
| W7.3   | module.deploy              | 模块：Windows 部署内核（taskforge-core） 锚点 [^5] 支撑页内对应事实论断        | windows-app/crates/taskforge-core/src/deploy/mod.rs:73-120       | windows-app/crates/taskforge-core/src/deploy/mod.rs:73-120（符号 block）                           |             |       |
| W7.4   | module.deploy              | 模块：Windows 部署内核（taskforge-core） 锚点 [^2] 支撑页内对应事实论断        | windows-app/crates/taskforge-core/src/deploy/upgrade.rs:20-70    | windows-app/crates/taskforge-core/src/deploy/upgrade.rs:20-70（符号 execute_upgrade_from_package） |             |       |
| W7.5   | module.deploy              | 模块：Windows 部署内核（taskforge-core） 锚点 [^4] 支撑页内对应事实论断        | windows-app/crates/taskforge-core/src/deploy/lifecycle.rs:35-75  | windows-app/crates/taskforge-core/src/deploy/lifecycle.rs:35-75（符号 start_role）                 |             |       |
| W8.1   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 锚点 [^1] 支撑页内对应事实论断                  | windows-app/crates/taskforge-core/src/deploy/install.rs:4-25     | windows-app/crates/taskforge-core/src/deploy/install.rs:4-25（符号 execute_fresh_install）         |             |       |
| W8.2   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 锚点 [^5] 支撑页内对应事实论断                  | windows-app/crates/taskforge-core/src/deploy/lifecycle.rs:35-75  | windows-app/crates/taskforge-core/src/deploy/lifecycle.rs:35-75（符号 start_role）                 |             |       |
| W8.3   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 锚点 [^3] 支撑页内对应事实论断                  | windows-app/crates/taskforge-core/src/deploy/upgrade.rs:20-70    | windows-app/crates/taskforge-core/src/deploy/upgrade.rs:20-70（符号 execute_upgrade_from_package） |             |       |
| W8.4   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 锚点 [^2] 支撑页内对应事实论断                  | windows-app/crates/taskforge-core/src/deploy/install.rs:27-85    | windows-app/crates/taskforge-core/src/deploy/install.rs:27-85（符号 execute_install_from_package） |             |       |
| W8.5   | flow.deploy-orchestration  | 链路：Windows 与 WSL2 部署编排 锚点 [^4] 支撑页内对应事实论断                  | windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-378 | windows-app/crates/taskforge-core/src/deploy/rollback.rs:312-378（符号 rollback_role_to_backup）   |             |       |
| W9.1   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 锚点 [^2] 支撑页内对应事实论断                  | src/workflow.ts:281-339                                          | src/workflow.ts:281-339（符号 taskWorkflowImpl）                                                   |             |       |
| W9.2   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 锚点 [^3] 支撑页内对应事实论断                  | src/workflow.ts:360-419                                          | src/workflow.ts:360-419（符号 block）                                                              |             |       |
| W9.3   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 锚点 [^5] 支撑页内对应事实论断                  | worker/report.ts:1-18                                            | worker/report.ts:1-18（符号 reportSummary）                                                        |             |       |
| W9.4   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 锚点 [^1] 支撑页内对应事实论断                  | src/workflow.ts:256-279                                          | src/workflow.ts:256-279（符号 resolveImplementationRef）                                           |             |       |
| W9.5   | flow.task-execution-retry  | 链路：任务执行、规则校验与重试 锚点 [^4] 支撑页内对应事实论断                  | src/engine.ts:728-735                                            | src/engine.ts:728-735（符号 handle）                                                               |             |       |
| W10.1  | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 锚点 [^3] 支撑页内对应事实论断 | firstmate/extension/ops/unattended-gate.ts:13-43                 | firstmate/extension/ops/unattended-gate.ts:13-43（符号 authorizeLocalOperation）                   |             |       |
| W10.2  | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 锚点 [^1] 支撑页内对应事实论断 | firstmate/extension/tool-registry.ts:878-920                     | firstmate/extension/tool-registry.ts:878-920（符号 block）                                         |             |       |
| W10.3  | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 锚点 [^2] 支撑页内对应事实论断 | firstmate/extension/tool-registry.ts:954-965                     | firstmate/extension/tool-registry.ts:954-965（符号 block）                                         |             |       |
| W10.4  | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 锚点 [^4] 支撑页内对应事实论断 | firstmate/extension/ops/unattended-gate.ts:44-65                 | firstmate/extension/ops/unattended-gate.ts:44-65（符号 block）                                     |             |       |
| W10.5  | flow.firstmate-tf-ops      | 链路：Firstmate `tf_ops` 运维工具分发与本地门禁 锚点 [^5] 支撑页内对应事实论断 | firstmate/extension/ops/workstation-ops.ts:14-53                 | firstmate/extension/ops/workstation-ops.ts:14-53（符号 workstationStatus）                         |             |       |
| W11.1  | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 锚点 [^5] 支撑页内对应事实论断     | firstmate/extension/captain-grant.ts:254-304                     | firstmate/extension/captain-grant.ts:254-304（符号 requestCaptainOneShotGrant）                    |             |       |
| W11.2  | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 锚点 [^3] 支撑页内对应事实论断     | src/workflow.ts:297-308                                          | src/workflow.ts:297-308（符号 waitForDecision）                                                    |             |       |
| W11.3  | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 锚点 [^1] 支撑页内对应事实论断     | src/engine.ts:667-687                                            | src/engine.ts:667-687（符号 authenticate）                                                         |             |       |
| W11.4  | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 锚点 [^2] 支撑页内对应事实论断     | src/engine.ts:700-727                                            | src/engine.ts:700-727（符号 handle）                                                               |             |       |
| W11.5  | flow.captain-approval-gate | 链路：身份认证、审批绑定与 Captain 单次授权 锚点 [^4] 支撑页内对应事实论断     | firstmate/extension/captain-grant.ts:183-219                     | firstmate/extension/captain-grant.ts:183-219（符号 validateWhitelistedPersonRoute）                |             |       |
| W12.1  | changes.hotspots           | 变化层：热点文件与时间耦合概览 锚点 [^4] 支撑页内对应事实论断                  | src/workflow.ts:281-319                                          | src/workflow.ts:281-319（符号 taskWorkflowImpl）                                                   |             |       |
| W12.2  | changes.hotspots           | 变化层：热点文件与时间耦合概览 锚点 [^2] 支撑页内对应事实论断                  | src/engine.ts:667-687                                            | src/engine.ts:667-687（符号 authenticate）                                                         |             |       |
| W12.3  | changes.hotspots           | 变化层：热点文件与时间耦合概览 锚点 [^5] 支撑页内对应事实论断                  | src/engine.ts:689-741                                            | src/engine.ts:689-741（符号 handle）                                                               |             |       |
| W12.4  | changes.hotspots           | 变化层：热点文件与时间耦合概览 锚点 [^3] 支撑页内对应事实论断                  | docs/architecture/invariants.md#不变量                           | docs/architecture/invariants.md#不变量                                                             |             |       |
| W12.5  | changes.hotspots           | 变化层：热点文件与时间耦合概览 锚点 [^1] 支撑页内对应事实论断                  | src/workstation.ts:81-120                                        | src/workstation.ts:81-120（符号 block）                                                            |             |       |
| W13.1  | tour.onboarding            | 导览：快速理解 TaskForge MVP 的阅读路径 锚点 [^3] 支撑页内对应事实论断         | src/workflow.ts:281-319                                          | src/workflow.ts:281-319（符号 taskWorkflowImpl）                                                   |             |       |
| W13.2  | tour.onboarding            | 导览：快速理解 TaskForge MVP 的阅读路径 锚点 [^1] 支撑页内对应事实论断         | STRATEGY.md#授权显式绑定，按实质影响过滤决策                     | STRATEGY.md#授权显式绑定，按实质影响过滤决策                                                       |             |       |
| W13.3  | tour.onboarding            | 导览：快速理解 TaskForge MVP 的阅读路径 锚点 [^4] 支撑页内对应事实论断         | firstmate/extension/tool-registry.ts:878-920                     | firstmate/extension/tool-registry.ts:878-920（符号 block）                                         |             |       |
| W13.4  | tour.onboarding            | 导览：快速理解 TaskForge MVP 的阅读路径 锚点 [^2] 支撑页内对应事实论断         | src/engine.ts:667-687                                            | src/engine.ts:667-687（符号 authenticate）                                                         |             |       |
| W13.5  | tour.onboarding            | 导览：快速理解 TaskForge MVP 的阅读路径 锚点 [^5] 支撑页内对应事实论断         | windows-app/crates/taskforge-core/src/deploy/install.rs:27-67    | windows-app/crates/taskforge-core/src/deploy/install.rs:27-67（符号 execute_install_from_package） |             |       |

Check every diagram for title, legend, source, and glossary names (Q6). Check that the overview explains the system and its parts, with details on child pages (Q9).

| Page                       | Q6 (pass/fail/N/A) | Q9 (pass/fail) | Notes |
| -------------------------- | ------------------ | -------------- | ----- |
| overview                   |                    |                |       |
| intent.core                |                    |                |       |
| intent.invariants          |                    |                |       |
| arch.overview              |                    |                |       |
| module.engine              |                    |                |       |
| module.firstmate           |                    |                |       |
| module.deploy              |                    |                |       |
| flow.deploy-orchestration  |                    |                |       |
| flow.task-execution-retry  |                    |                |       |
| flow.firstmate-tf-ops      |                    |                |       |
| flow.captain-approval-gate |                    |                |       |
| changes.hotspots           |                    |                |       |
| tour.onboarding            |                    |                |       |
