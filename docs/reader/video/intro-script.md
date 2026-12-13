# TaskForge Reader｜订单已经付款，还能取消吗？

## 开场钩子

> 订单已经付款，还能取消吗？点开取消函数，只有一行，直接返回「已取消」。这次改动，你敢点通过吗？

## 分镜

预计 2 分 30 秒。开场钩子计入第一镜。画面链接均指向仓库里的 Web 实测截图，路径相对于 `docs/reader/m3-evidence/`。订单和借书是两个独立的示例项目。

| 时间        | 画面                                                                                                                                                                                                                                   | 旁白                                                                                                                                                       | 字幕 / 屏幕文字                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 00:00–00:11 | [atlas/branches.png](../m3-evidence/atlas/branches.png) 只露出第 6 行。停在 `cancelled`，再拉开，让上方的 `paid` 进入画面。                                                                                                            | 订单已经付款，还能取消吗？点开取消函数，只有一行，直接返回「已取消」。这次改动，你敢点通过吗？                                                             | 已付款，还能取消吗？                          |
| 00:11–00:25 | [atlas/overview.png](../m3-evidence/atlas/overview.png) 从左上角产品名移到「最近变更」，停在 `feat: add cancel order`。                                                                                                                | 接手项目第一天，就碰上这样的评审。打开 TaskForge Reader，先弄清楚一件事。这套系统里，谁在管订单？                                                          | TaskForge Reader · 读懂系统，评审改动         |
| 00:25–00:40 | [atlas/overview.png](../m3-evidence/atlas/overview.png) 依次框出「已提交版本」、项目简介、建议先读的 Order service 和系统剖面里的 `order`。                                                                                            | 不用先生成 Wiki。打开仓库，系统地图会根据当前提交，告诉你项目是做什么的，用了哪些技术，建议从哪儿读起。我们先看订单模块。                                  | 系统地图 · 从项目目标读到模块                 |
| 00:40–00:57 | [atlas/branches.png](../m3-evidence/atlas/branches.png) 先读第 2、3 行，再看「不成立」对应的第 3 行。保留静态推演提示。                                                                                                                | 先看提交订单。状态是「已付款」，返回「已确认」。把条件切到「不成立」，就走到下一行，返回「待处理」。这是照着源码推演，代码没有实际运行。                   | 提交订单 · 已付款 → 已确认，其他情况 → 待处理 |
| 00:57–01:11 | [atlas/branches.png](../m3-evidence/atlas/branches.png) 对照 `submit` 的条件和第 6 行的 `cancel`，再停在「查看直接引用此文件的测试」。                                                                                                 | 再看取消。这个函数连订单状态都没接收。那付款状态在哪儿检查？是调用之前就查过了，还是压根没查？                                                             | 谁检查了付款状态？                            |
| 01:11–01:26 | 切到借书示例。[real-repo/choose.png](../m3-evidence/real-repo/choose.png) 只取「生成本地导览」选项，再切 [focus/reading.png](../m3-evidence/focus/reading.png) 的「仓库总览」「草稿」和「关键调用」。                                  | 光看函数名，很容易想当然。换个借书的例子。选「生成本地导览」，不用调用模型，就能读到一份带源码引用的 Wiki 草稿。                                           | 借书示例 · 本地生成，人工确认                 |
| 01:26–01:42 | [focus/right-focus.png](../m3-evidence/focus/right-focus.png) 只取右栏高亮的 `borrow`，再切 [focus/written.png](../m3-evidence/focus/written.png) 的页面引用和输入框，最后回到 [focus/reading.png](../m3-evidence/focus/reading.png)。 | 点开引用。这个叫「借书」的函数，直接把 available 的结果传了回来。那借阅记录写在哪儿？带着当前页面，在原会话里追问 AI。收起浮窗，接着往下读。               | 借阅记录写在哪儿？                            |
| 01:42–01:59 | 回到订单示例。[atlas/review.png](../m3-evidence/atlas/review.png) 从「PR 评审」页的两个提交移到 `checkout.ts`，再看候选测试 `checkout.test.ts`。                                                                                       | 回到订单评审。这个文件改了，Reader 却没找到和它一起改的相关测试。倒是有个现成的测试文件。里面测过取消订单吗？                                              | 找到了测试文件。它测了什么？                  |
| 01:59–02:18 | [atlas/review.png](../m3-evidence/atlas/review.png) 停在「取消订单」下的「证据不足 · 待人工核实」，再移到「复制 Markdown」与「保存到项目记忆」。评审问题用片中字幕呈现。                                                               | 证据还不够。我会问作者，「订单付过款，再点取消，应该发生什么？能给我看看对应的测试和运行结果吗？」这份报告可以存进自己的项目记忆，也可以复制给接手的同事。 | 已付款再取消，预期是什么？哪条测试验证了它？  |
| 02:18–02:30 | [atlas/overview.png](../m3-evidence/atlas/overview.png) 回到「添加仓库」，最后定格在「从这里开始」和产品名。                                                                                                                           | 打开 TaskForge Reader，选一个熟悉的仓库。挑一条你以为自己懂的规则，看看代码里到底怎么写。                                                                  | TaskForge Reader · 从这里开始                 |

## 产品定位

TaskForge Reader 是一款面向开发者的代码阅读与评审工作台。接手项目时，你可以从系统地图出发，循着设计和源码找到相关测试，读到疑点就地追问 AI。评审改动时，把已经核实的结论和还缺的证据一起记下来，下一次交接就有了起点。

## 备选标题

1. 《这行代码写着「已取消」，你敢点通过吗？》
2. 《接手陌生仓库，从一个好问题开始》

## 依据对照表

| 对应段落                 | 说法与边界                                                                                                                                                        | 依据                                                                                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 定位、开场、结尾         | 面向理解系统与评审改动。可添加仓库，从系统地图开始。                                                                                                              | [设计 v0.3 §1、§2](../design-v0.3.md)、[界面删减清单](../m3-ui-subtraction.md)、[系统地图](../m3-evidence/atlas/overview.png)、[PR #44](https://github.com/lightencc/taskforge-reader/pull/44) |
| 00:00–00:25、00:57–01:11 | 示例最近新增取消订单。第 6 行的 `cancel` 不接收参数，直接返回 `cancelled`。付款后是否允许取消是评审者提出的问题，单凭此处无法断定业务规则。                       | [最近变更](../m3-evidence/atlas/overview.png)、[功能剖面](../m3-evidence/atlas/branches.png)                                                                                                   |
| 00:25–00:40              | 系统地图基于本地 Git 已提交版本，展示项目目标、技术栈、建议起点及按目录推断的分层。无需先生成 Wiki。                                                              | [地图实测第 1 步及范围](../m3-evidence/atlas/README.md)、[PR #44](https://github.com/lightencc/taskforge-reader/pull/44)                                                                       |
| 00:40–01:11              | 订单示例中，`submit` 的条件成立时第 2 行返回 `confirmed`，否则第 3 行返回 `pending`。可切换条件，查看直接引用该文件的测试。仅做静态推演。                         | [功能剖面](../m3-evidence/atlas/branches.png)、[地图实测第 2 步](../m3-evidence/atlas/README.md)                                                                                               |
| 01:11–01:26              | 本地导览不调用模型。生成的是带引用的草稿，需另行人工确认。                                                                                                        | [已确认修订 §3–4](../m3-spec-revision.md)、[实仓复测](../m3-evidence/real-repo/README.md)、[PR #41](https://github.com/lightencc/taskforge-reader/pull/41)                                     |
| 01:26–01:42              | 点引用可在右栏查看对应代码。Bookshop 示例中 `borrow` 直接返回 `available(id)`。借阅记录写在哪儿是旁白追问，浮窗实拍草稿为「请解释这条借阅流程。」不展示回放回复。 | [右栏代码](../m3-evidence/focus/right-focus.png)、[引用实测](../m3-evidence/real-repo/guide-code.png)、[PR #36](https://github.com/lightencc/taskforge-reader/pull/36)                         |
| 01:26–01:42              | 中栏全高阅读，浮窗带上页面引用，沿用当前会话。收起后继续阅读。                                                                                                    | [已确认修订 §2](../m3-spec-revision.md)、[浮窗实测](../m3-evidence/focus/README.md)、[PR #43](https://github.com/lightencc/taskforge-reader/pull/43)                                           |
| 01:42–02:18              | 评审保留比较版本，列出改动路径与候选测试。此例按文件名和导入关系未找到同步改动的相关测试。Reader 未运行测试，取消订单仍待人工核实。                               | [评审截图](../m3-evidence/atlas/review.png)、[地图实测第 3–4 步](../m3-evidence/atlas/README.md)、[PR #44](https://github.com/lightencc/taskforge-reader/pull/44)                              |
| 01:59–02:18              | 报告可复制为 Markdown 或保存到项目记忆。个人保存默认私有，交给他人需主动分享。片中问题为评审者拟稿。                                                              | [评审操作](../m3-evidence/atlas/review.png)、[交接与记忆实测](../m3-evidence/atlas/README.md)、[PR #44](https://github.com/lightencc/taskforge-reader/pull/44)                                 |
