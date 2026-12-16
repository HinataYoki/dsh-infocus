# 开场指导如何影响 InFocus 的工具决策

2026-12-16 · Windows 11 · DSH Desktop `0.3.0-rc.2` · OpenCode Go `opencode-go/deepseek-v4.1-flash` · `high`

**保留原有默认指导。** 候选指导在两组核对中把模型请求从 12 次降到 6 次，两道修复却从 8 次增至 9 次，其中一次需要修正首次写入的内容。两版均通过全部验收。这个小样本能说明有价值的改进方向，还不足以支持全局替换。

[逐会话数据](benchmark-go-guidance.csv) · [逐请求数据](benchmark-go-guidance-requests.csv) · [工具声明拆分](benchmark-go-guidance-tools.csv) · [上一轮回执实验](benchmark-go-receipts.md) · [上下文与缓存](context-cache-audit.md)

## 模型第一步能看到什么

从真实 Desktop 发到本地测试端点的首个请求中提取长度和摘要。此处使用两次离线会话，各让宿主执行同一份本地读取后再发第二个请求。没有调用在线模型，也未把这些请求计入下方实测。

| 系统提示的组成 | 当前基线 I（字节） | 候选 J（字节） |
| --- | ---: | ---: |
| `ToolArgsMap`，含工具说明和参数 | 16,336 | 16,336 |
| `ToolOutputMap`，含返回结构 | 5,592 | 5,592 |
| InFocus 固定指导 | 689 | 669 |
| 其余系统文本 | 6,816 | 6,816 |
| 系统提示合计 | 29,433 | 29,413 |

请求外层只声明 `run_code`，这份 `tools` 的 JSON 另占 4,750 字节。系统提示中仍有 29 个可调用工具。两个接口约占基线系统文本的 74.5%，其中四个辅助工具共 1,711 字节。按条目看，`pwsh` 占 3,019 字节，涉及命令语法、权限和执行环境。不能仅凭长度判断一段说明该删。全部是 UTF-8 字节，未计入用户消息，和分词器报告的 Token 数分开看。

[逐工具明细](benchmark-go-guidance-tools.csv)按完整的生成条目切分，列出注释、参数、返回值三部分，含各自的空白和标点。两个接口外框和分隔共 56 字节未分配到工具。完整组装还取决于宿主版本、已启用的插件和工具。

## 对照设计

只用 `focus_ptc` 默认配置，`sharedOutput` 和 `metrics` 保持关闭。直接从宿主事件、会话用量和模型响应记录中对账。I 是上轮收尾时的开发包，包含回执实验后补的启动失败保护和统计。两个包的运行代码只有 `src/guidance.js` 中三段固定文本不同，J 还更新了 README。工具代码、SDK、权限和模型参数相同。两包都没有发布。

- **I** 提醒按验收条件安排工作、并行读取、逐页核实整份文件、复用未变的输入和已通过的检查。
- **J** 将就地计算、展示依据和判断何时补查放在一起。整份本地文本默认交给读取工具，手动分页仍保留按实际末行推进的规则。没有指定工具调用次数，没有检测题目关键字或提前终止会话。

<details>
<summary>两版完整的静态指导</summary>

**I**

```text
Silently assess scope and acceptance criteria. Handle simple tasks directly. If blocked, probe only the missing fact. Combine known steps in run_code, parallelize independent reads, and pause at real decisions or partial effects. Inspect relevant evidence and errors.
For whole files, read to EOF. With paged tools.read, byte caps can shorten any page. Start at 1 and advance by the actual last line number + 1 until totalLines. Check coverage and stop on gaps, stalled reads or truncated lines.
Verify against the requested criteria and tests. Self-checks cover only what they exercise. Reuse unchanged inputs and passing checks. Recheck affected parts after edits. Deliver once verified.
```

**J**

```text
Silently assess scope and acceptance criteria. Handle simple tasks directly. Combine known steps in run_code, parallelize independent reads and pause at real decisions or partial effects.
Compute from raw tool values in the same program. Show the result, supporting facts and errors. Reuse complete evidence and passing checks. Follow up on gaps, conflicts, changed inputs and requested checks. Verify affected behavior after edits. Deliver once verified.
For whole local text, omit offset and limit. When paging, byte caps can shorten any page. Start at 1 and advance by the actual last line number + 1 until totalLines. Stop on gaps, stalled reads or truncated lines.
```

</details>

实测前确定了四对输入和顺序。每对使用相同的合成工作区路径、文件和题面，独立的临时宿主配置。每个版本每题只跑一次，完全由模型决定首步和后续操作。两道核对使用同一题型的不同数据，不能当成两个独立领域。两道修复沿用原有验收器，更换输入种子。每种任务里先后顺序各反转一次。

- [日志与命令核对](../integration/benchmark_receipts.mjs)检查 JSON 的八个字段、日志访问、指定命令是否执行，以及工作区文件是否保持原样。区分 `WARN` 和 `WARNING`，重复行逐条计数，命令检查记录数、少数差异、摘要和退出码。
- [配送配置与条件导出](../integration/benchmark_delivery.mjs)核对许可范围、终稿内容、原始库存或错误复现，以及对应终稿的检查摘要。直接运行公开命令成功仍需通过独立的隐藏验收。

## 先看是否做对

双方每个任务都达到预先定义的验收条件。核对题共计各 16/16 个字段正确。修复题分别通过 6 项和 12 项内容检查，并且都执行了要求的命令，取得了对应终稿的检查摘要。修复的自然语言报告没有计入隐藏评分。配送题中 I 对一个重新分配的键使用了“先移除再写入”的描述，J 明确列出了它的新旧值。两者的终稿都正确。

| 任务与种子 | 先运行 | 请求 I → J | PTC 内部调用 I → J | 工具文本字节 I → J | 后续未缓存 I → J | 输出 I → J |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 核对 191 | I | 5 → 4 | 6 → 5 | 2,909 → 2,043 | 3,454 → 1,737 | 2,400 → 1,098 |
| 核对 197 | J | 7 → 2 | 8 → 2 | 7,812 → 1,345 | 6,640 → 684 | 3,658 → 481 |
| 配送 199 | J | 4 → 5 | 4 → 8 | 6,726 → 8,755 | 3,080 → 4,522 | 916 → 1,810 |
| 包入口 211 | I | 4 → 4 | 4 → 10 | 3,088 → 3,899 | 2,017 → 2,349 | 1,049 → 1,143 |

### 核对任务中，证据齐全后发生了什么

分开记录两个时间点。先看首次访问日志、执行指定命令两件事是否都已发生。再看回给模型的文字能否按[同一套规则](../integration/benchmark_receipts.mjs)确认日志行号、级别计数、原文、例外值、命令记录数、摘要和退出状态。两者可能相隔一轮。自动规则只识别约定格式，无法证明未识别的自定义计算一定不够。

| 两道核对题合计 | I | J |
| --- | ---: | ---: |
| 两个来源都已访问后的工具调用 | 6 | 1 |
| 这些工具回复的输出 Token | 4,582 | 276 |
| 两份证据均可直接核对后的工具调用 | 6 | 0 |
| 首次取得两份可核对证据后直接作答的会话 | 0/2 | 2/2 |
| 模型写出的程序字节 | 5,989 | 1,062 |
| 最终作答的输出 Token | 501 | 582 |

- **191**。I 先取得命令结果，再读日志。证据齐全后又用 PowerShell 和 Node 计算。J 第一轮读日志，第二轮调用命令但返回内容未达到上述识别条件，第三轮直接运行指定命令后交付。最后一次补查确实带回了新的可核对证据。
- **197**。I 在第二个程序之后已有两份依据，又尝试了四段程序，涉及命令重跑、读脚本和独立计算。J 在第一个程序同时读取日志、运行命令，下一次请求直接回答。

这些数据只标识模型在收到哪些信息之后选择继续调用工具。用户指定的复核、冲突排查和失败恢复都可能需要额外步骤，不能把后续输出全部视为浪费。

### 修复任务中，不能按调用次数评判效率

| 两道修复题的输出 Token | I | J |
| --- | ---: | ---: |
| 首次取得任务指定的依据 | 249 | 261 |
| 修改与验证 | 936 | 1,514 |
| 辅助步骤 | 266 | 452 |
| 最终作答 | 514 | 726 |

- **配送配置**。两版都先取得库存和版本摘要，再读四个文件。I 一次批量读取，J 在一段程序内并行发出四次单读，两边都只需要一个模型回复。J 尝试重新取版本字段，首次写入后配置未通过隐藏检查，随后修正空版本字段并通过终稿验证。这里“修改与验证”增加的输出包含返工。
- **包入口**。两版都先复现失败，再修改、验证。I 用一次 `read_files` 取九个文件，J 分批读六个不同文件，修改后又回读了一个。内部调用从 4 次变成 10 次，模型请求都是 4 次。只奖励低调用数会忽略读取范围和必要回归。

这两道修复中，模型写出的程序合计 2,431 → 3,448 字节。I 和 J 的直接文件读取分别涉及 13 和 10 个不同路径，按会话分别去重后相加。这里仅计 `read` 和 `read_files` 显式参数，未推断命令内的文件访问或实际磁盘读取次数。

## 逐请求用量与缓存

| 组别 | 请求 | 首次未缓存 | 后续未缓存 | 缓存读 | 输出 | 其中推理 | 总 Token |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 核对 I | 12 | 10,188 | 10,094 | 116,608 | 6,058 | 3,259 | 142,948 |
| 核对 J | 6 | 3,520 | 2,421 | 52,992 | 1,579 | 900 | 60,512 |
| 修复 I | 8 | 11,598 | 5,097 | 65,152 | 1,965 | 348 | 83,812 |
| 修复 J | 9 | 11,586 | 6,871 | 78,720 | 2,953 | 974 | 100,130 |

共 8 场、35 次真实请求。27 次相邻请求都保留了前次完整消息前缀，系统消息和外层工具在同一会话内保持不变。不同版本的指导改变了系统提示末尾，初始输入每题相差 6 个 Token。配对时仅在离线对账副本中去掉指导和时间差异，其余初始消息摘要相同。实际发送的请求保持原样。

首个请求的缓存冷热无法控制。以核对 191 为例，I 首次未缓存为 9,192，J 为 2,530。换轮次序、服务端复用和历史长短会影响用量。缓存写均为零，推理已计入输出。此处按实际接口回报核账，不推算费用或长期命中率。没有对其他模型做这轮在线测试。

### 改变的是请求内容还是缓存

本批没有缓存写。对每次后续请求，按服务返回的 Token 数分成两项。第一项是本次输入与上次输入的差，第二项是上次输入与本次缓存读的差。两项相加等于本次未缓存输入。只在每个会话内部计算，再按任务汇总。

| 组别 | 后续请求 | 输入增量 | 上次输入减本次缓存读 | 后续未缓存 | 后续缓存读占输入 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 核对 I | 10 | 9,475 | 619 | 10,094 | 91.48% |
| 核对 J | 4 | 2,131 | 290 | 2,421 | 94.03% |
| 修复 I | 6 | 4,711 | 386 | 5,097 | 91.98% |
| 修复 J | 7 | 6,541 | 330 | 6,871 | 91.30% |

核对组少了 7,673 个后续未缓存 Token，其中 7,344 来自输入增量下降。修复组多了 1,774 个，输入增量增加 1,830，而第二项减少 56。**这次差异主要来自不断加入会话的内容。** 输入增量可能包括上一次模型输出的回传、工具消息和序列化开销。第二项只是核账差值，不能据此确定缓存算法或把每个 Token 指派到具体字段。

## 下一步如何判断改动值得保留

保持现有默认指导。优先验证两件事，分别观察效果。

1. 在已有静态工具说明里说清楚何时可以直接用工具返回的值、何时预览仍有缺口。保留明确要求的复核和对变更的验证。下一次对照只动这一处，避免同时改变分页提示和工具选择。
2. 单独评估读写工具的选择。记录有效路径数、首次写入就正确的比例、必要回归和修改后的返工。一次批量读取实际拿到多少无关文件，也要计入判断。

两类任务各自比较，不把核对题的下降用来抵消修复题的上升。需要更多不同仓库与任务的配对，才有依据把候选指导设成默认。

<details>
<summary>复核字段与包版本</summary>

- `programBytes` 为外层 `run_code` 的程序文本字节数。`toolBytes` 为本次请求中新进入模型的工具结果字节。两项均不等于 Token。`readPaths` 为本次直接读取的路径数，`newPaths` 为本会话首次直接读取的路径数。`dispatches` 计宿主记录的 PTC 调度事件，包含辅助工具入口，不能直接换算为底层操作。
- `logCall`、`commandCall` 标识该程序访问日志或调用指定命令。`logProof`、`commandProof` 标识该程序的回执满足各自的识别规则。`afterSources` 和 `afterProof` 标记本次模型请求开始时已具备的条件。统计额外调用时排除最终回答。修复题不使用这两组字段。
- `phase` 按整次回复分类。核对题的 `collect`、`followup` 区分两个来源都已访问前后的工具步骤。修复题的 `source`、`edit`、`edit+check`、`check` 按实际命令回执和文件快照判定，优先计修改与验证。`support` 是其他工具步骤，`answer` 是停止生成的回复。每次回复只计一次，含推理。
- `validAfter` 是该步后与隐藏内容规则的匹配情况，评分独立于模型。`scopeAfter` 检查文件范围与受保护字段。`normalizedInitial`、`systemHash` 和 `toolsHash` 分别用于跨臂对照、同臂系统消息与工具清单核对。对外表格不包含个人路径、命令参数、模型推理正文或凭据。
- 运行 `npm test` 会重新生成同种子输入、核验摘要、逐场累计请求用量，并复算文档表格。此操作不发起模型请求。

| 本地开发包 | SHA-256 |
| --- | --- |
| I | `ffb44bf177e78cf84d04ec7d8b2fcdfa32067687f850c026ecd5cb7e25ba142d` |
| J | `238f48bbc7cfd2ac764d72fe92e02c724590edbc43623b9100534d1ec31af54e` |

</details>
