# Questions

Q1. 在 taskforge-mvp 中，HTTP 引擎解析 Bearer 令牌、校验组件身份头与协议版本的统一鉴权函数在哪个文件及大致行号范围？它对 `proxy` 主体做了什么额外限制？ (location)

Q2. `tf_ops` 工具在哪个文件注册？执行具体子动作前，由哪一行逻辑阻止未声明字段传入？ (location)

Q3. 工位侧拦截 Crewmate 空摘要汇报和非法 `acceptance` 数组格式的校验函数位于哪个文件？允许的 `acceptance.status` 枚举值有哪些？ (location)

Q4. Windows 部署内核中负责阻止并发安装/升级/回滚的互斥锁函数叫什么名字、定义在哪个文件，并被哪些部署入口调用？ (location)

Q5. 在 DBOS 任务工作流返工跳过实现、沿用前序提交时，用来从历史作业表回溯该 `delivery_sha` 实际实现模型的函数名与位置是什么？ (location)

Q6. 请按步骤追踪 Windows 安装包全新安装（`execute_fresh_install` -> `execute_install_from_package`）的核心执行链路：包含哪些前置拦截、校验与组件安装步骤？ (flow)

Q7. 请追踪 `taskWorkflowImpl` 执行一个代理节点从准备作业包到超限终止的关键链路：规则包变更如何处理？访问次数上限默认是多少？ (flow)

Q8. 请追踪 Firstmate 发起敏感本地操作（如 `pr_check_scope`、`feedback_send`、`hotfix_apply`）经过 `authorizeLocalOperation` 时的放行与阻断链路。 (flow)

Q9. 请追踪一条带 `x-tf-confirmed-state` 或由 `proxy` 发起的审批写请求，从引擎 `handle` 到工作流 `waitForDecision` 经过了哪些层级的绑定与一致性校验？ (flow)

Q10. 请追踪 Windows 备份回滚入口 `rollback_role_to_backup` 如何根据 `DeployRole` 与可选 `backup_id` 定位备份并执行服务端或工位回滚？ (flow)

Q11. 单次临时授权（`captain-grant`）中的「死红线 2」禁止对哪些目录申请读取或写入临时授权？源码由哪个函数守护？ (invariant)

Q12. `x-tf-source` 请求头在引擎处理中扮演什么角色？哪些身份允许携带它？它能否提升批准权限？ (invariant)

Q13. 工位通过 `ws_next` 长轮询领活时，如果工位在请求挂起期间断开了 HTTP 连接，引擎如何防止已停工位继续领走队列作业？ (invariant)

Q14. 在 `authorizeLocalOperation` 中，为什么 `feedback_send` 携带任务评估包（`includesTaskBundle`）或 `pr_check_scope` 执行取消（`cancel: true`）不能走无人值守自动放行？ (invariant)

Q15. 根据 `docs/architecture/invariants.md`，绑定引擎 Task 的自动化队列项在收到哪些 `phase`/`outcome` 组合时才记成功并清零连续失败？`closed`/`cancelled` 如何处理？ (invariant)

Q16. 服务端引擎在调度新作业时，通过哪一段 SSH 或 WebSocket 主动拨入远程工位（workstation）把 Crewmate 作业包推送给工位执行？ (location)

Q17. 当 Firstmate 收到带有 `FIRSTMATE_OP` 标记的聊天消息或网页通知时，哪一段代码会将其提升为 Captain 批准并直接放行合并关卡？ (location)

Q18. 通过 `captain-grant` 的单次临时授权白名单，Firstmate 如何代办审批待办请求（`request_decide`）或远程开启无人执行模式开关？ (location)

Q19. 在 Windows 原地升级（`execute_upgrade_from_package`）过程中，如何通过传入新的 `updated_config` 自动把已安装的 WSL 服务端迁移到另一个 WSL 发行版或新的服务端目录？ (location)

Q20. TaskForge 的哪一个服务端接口或模块负责把跨成员复用的经验同步到服务端共享记忆池（shared memory pool），供所有 Firstmate 实例实时拉取？ (location)
