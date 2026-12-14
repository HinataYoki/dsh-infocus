# InFocus

InFocus 为 DeepSeek Harness 提供一个 `InFocus (PTC)` 预设（`focus_ptc`），让模型在处理多文件任务时能并发读取文件、合并操作，并从长输出中快速定位需要查看的内容。

## 安装

适用于已启用官方 PTC 预设的 DeepSeek Harness Desktop。需要 Node.js 22.19.0 或更高版本。

1. 首次使用时先启动一次 Desktop，完成初始化后退出应用，包括系统托盘中的进程。
2. 在安装包所在目录打开 PowerShell 7，运行以下命令。如果 Desktop 安装在其他位置，请调整 `$cli`。

   ```powershell
   $cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
   & $cli plugin --profile desktop add (Resolve-Path .\dsh-infocus-0.1.0.tgz).Path --offline
   ```

3. 启动 Desktop，在预设列表中选择 **InFocus (PTC)**。安装不会更改默认预设、模型或思考程度。

## 使用

直接描述任务即可。模型通过 `run_code` 调用官方工具，自行决定何时搜索、读取、修改和验证。InFocus 使用固定指导和静态工具说明，不读取用户消息来判断任务类型。

固定指导建议模型合并相关计算、复用未变化的输入、集中核验交付要求并在通过后结束。

- **并发读取**。在同一次 `run_code` 中，并发读取同一版本的本地文件时，最多 2 MiB 的文件可以共享正在进行的读取。每次请求仍须通过宿主检查。
- **长结果预览**。文件、搜索、路径列表和 Shell 的长输出会标注省略位置或数量。预览可能遗漏细节，程序仍能访问宿主返回的结构化数据。要检查具体内容，可以指定文件和行号，明确请求 1 到 32 行时保留原始展示。
- **权限和执行**。工具调用、审批、写入和取消沿用宿主机制。Windows 上的命令由宿主提供的 PowerShell 执行。切换到官方 Standard 或 PTC 预设即可使用原有行为。

### 大文件读取

在 InFocus 的本地 `run_code` 中，`tools.read({file_path})` 读取普通文本文件时，如果宿主只返回了部分行或标记了单行截断，InFocus 会优先复用本次读取的完整文本。无法取得原文时，插件尝试通过宿主逐页续读，检查版本和行号连续性。补齐后的 `lines` 可供程序计算，直接查看文件或单独回显补齐后的整段原文时会显示预览。程序自行转换或混合输出的内容仍可能很长。

- 每次自动补齐最多 1 MiB、20,000 行，最多续读 24 页。一次 `run_code` 累计补齐预算为 4 MiB、80,000 行。正常完整返回的小文件不计入预算。
- 超过预算、文件版本发生变化或无法安全补齐时，默认读取会失败。需要预览时请明确指定 `offset` 或 `limit`。大规模汇总可使用本地脚本读到文件末尾并核对记录数。
- 显式指定 `offset` 或 `limit` 的调用保留宿主分页和单行限制，包括 `offset: 1`。手动分页时应根据实际返回的末行继续读取，核对 `totalLines` 和截断标记。远程执行不启用自动补齐。

## 配置

默认开启 `compactTools`。InFocus 在自己的预设中省去定时任务和插件管理工具，并缩短部分代理协作、任务清单和文件交付工具的说明。保留各工具的参数说明和返回类型。宿主或其他插件改过的工具声明保留原文。

如需完整工具集和原始 SDK 说明，在 `dsh-infocus` 插件的 `config` 中设置 `compactTools: false`。固定指导、并发读取、大文件补齐和长结果预览仍然生效。

## Benchmark

### 模型条件与公开题

2026-12-14，在 Windows 11、DeepSeek Harness Desktop `0.3.0-rc.1` 和 `opencode-go/deepseek-v4.1-flash`（high）上运行。模型上下文窗口为 131,072 Token，每次响应最多 8,192 Token。独立题限制为 16 次请求或 300 秒。每个条件每题只运行一次，所有预设并行评测，因此分数和耗时都有单次采样与并行负载带来的波动。

公开题从 [Terminal-Bench](https://github.com/laude-institute/terminal-bench/tree/d28711d0da2675d0bb1d56de45ae5df6082438a3/original-tasks) 和 [Aider Polyglot](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice) 各选 4 题。相同题面和初始数据在独立本地工作区运行。Terminal-Bench 的 `/app/` 路径改为工作区相对路径，完成后用随题提供的 pytest 校验器测试。Aider 题使用随练习提供的 Python 测试。全部断言通过且会话正常结束才计为通过。这是所选题目的实测，不能与完整官方榜单分数直接比较。

| 预设或插件 | 通过 | Terminal-Bench | Aider | 平均首请求输入 | 总 Token | 未缓存输入 | 输出 | 请求 | 累计秒 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 原生 Standard | 4/8 | 3/4 | 1/4 | 10,904 | 1,429,682 | 254,653 | 50,549 | 86 | 895.7 |
| 原生 PTC | 4/8 | 4/4 | 0/4 | 16,819 | 1,251,563 | 183,636 | 42,007 | 59 | 657.9 |
| **InFocus 0.1.0** | **5/8** | **3/4** | **2/4** | **9,717** | **780,666** | **174,276** | **40,118** | **58** | **571.0** |
| dsh-ops 0.5.7 源码构建 | 6/8 | 4/4 | 2/4 | 6,564 | 1,510,859 | 602,096 | 62,811 | 79 | 815.7 |
| dsh-live-compact 1.1.19 + PTC | 5/8 | 4/4 | 1/4 | 16,820 | 1,359,638 | 300,450 | 47,860 | 65 | 714.5 |
| dsh-flash-presets 0.4.1 | 5/8 | 3/4 | 2/4 | 11,462 | 1,142,349 | 208,733 | 36,208 | 70 | 621.0 |

InFocus 在这 8 道题中的总量低于原生 Standard 45.4%、原生 PTC 37.6%、OPS 48.3%、Live Compact 42.6% 和 Flash 31.7%。这些比例按各自全部 8 题计算，失败和预算耗尽题也计入。只看双方都通过的题，差异如下。

| 对照 | 双方都通过 | InFocus 总 Token | 对照总 Token | InFocus 相对变化 |
|---|---:|---:|---:|---:|
| Standard | 4 | 336,074 | 505,733 | −33.5% |
| PTC | 3 | 201,090 | 367,311 | −45.3% |
| OPS | 4 | 336,074 | 893,345 | −62.4% |
| Live Compact | 4 | 336,074 | 542,712 | −38.1% |
| Flash | 5 | 427,215 | 491,138 | −13.0% |

单题总 Token 如下。`×` 表示没有正常结束，不代表输出没有任何可用内容。

| 题目 | Standard | PTC | InFocus | OPS | Live Compact | Flash |
|---|---:|---:|---:|---:|---:|---:|
| `log-summary` | 71,484 | 68,493 | 50,641 | 156,379 | 85,393 | 46,598 |
| `analyze-access-logs` | 99,355 | 177,920 | 72,247 | 132,761 | 150,608 | 61,163 |
| `organization-json-generator` | × 266,898 | 244,442 | × 141,979 | 203,657 | 203,775 | × 132,200 |
| `log-summary-date-ranges` | 128,902 | 120,898 | 78,202 | 450,808 | 150,023 | 74,696 |
| `list-ops` | × 140,518 | × 154,670 | × 172,748 | 113,682 | × 207,001 | × 165,685 |
| `dot-dsl` | × 316,065 | × 60,559 | × 38,724 | × 223,726 | × 234,096 | × 353,326 |
| `simple-linked-list` | × 200,468 | × 63,836 | 91,141 | × 76,449 | × 172,054 | 156,138 |
| `variable-length-quantity` | 205,992 | × 360,745 | 134,984 | 153,397 | 156,688 | 152,543 |

### 普通规模任务的 Token

另行汇总所选公开题中初始文件均不超过 2,000 行、50 KiB 和单行 2,000 个 UTF-16 字符的 6 道任务。这一子集包含 4 道 Aider 编程题和 2 道 Terminal-Bench 文件题。分类仅依据初始数据规模，所有预设使用相同题目和数据。

| 预设或插件 | 通过 | 平均首请求输入 | 总 Token | 未缓存输入 | 请求 |
|---|---:|---:|---:|---:|---:|
| 原生 Standard | 2/6 | 11,001 | 1,201,425 | 210,473 | 70 |
| 原生 PTC | 2/6 | 16,916 | 952,745 | 125,426 | 44 |
| **InFocus 0.1.0** | **3/6** | **9,813** | **630,217** | **125,540** | **46** |
| dsh-ops / OPS (PTC) | 4/6 | 6,661 | 927,290 | 423,953 | 55 |
| dsh-live-compact + PTC | 3/6 | 16,916 | 1,059,007 | 271,781 | 50 |
| dsh-flash-presets / lean-v3 | 3/6 | 11,558 | 1,006,490 | 191,101 | 60 |

在这组单次样本中，InFocus 的首请求输入及累计 Token 都低于原生两种预设和其他三种开源优化工具的已测配置。总 Token 包含缓存读写，不能直接换算费用。样本只有 6 题，且每题每个配置只运行一次，应结合上方完整 8 题结果阅读。

### 仓库专项题

本节使用的是其他开源优化工具各自在其仓库准备并公开的专项题目与初始数据，不是为 InFocus 自拟的题。OPS 使用其 `bench` 题集，Live Compact 使用其 `live-fill` 题集，Flash 使用其办公主测与追加题集。每套题都让 InFocus 和对应工具处理相同题面与数据，再按仓库校验器或公开题目规则评分。各套题分别计分，分数不应互相横比。

| 题集 | 组别 | 通过 | 总 Token | 未缓存输入 | 请求 | 累计秒 |
|---|---|---:|---:|---:|---:|---:|
| [OPS 文件任务](https://github.com/T-Auto/dsh-ops/tree/b828c3a408236cd6f72f32de1905c2c60ffa9d21/bench) | InFocus | 10/10 | 910,230 | 151,737 | 55 | 318.7 |
| | OPS | 9/10 | 2,134,762 | 375,679 | 109 | 698.1 |
| [Live Compact 连续日志](https://github.com/Tranquillitatis-Lab/dsh-live-compact/tree/e7e55faba7c7f70dfe795b6ca06f527e7bce48e3/test/live-fill) | InFocus | 23/23 | 745,376 | 25,185 | 47 | 148.1 |
| | Live Compact | 0/23 | 2,943,171 | 74,894 | 70 | 288.3 |
| [Flash 办公主测文本题](https://github.com/LarryE135/dsh-flash-presets/tree/6111edc7c2b9650287994b71954b38ccbbfd8012/benchmarks/office/base-v1) | InFocus | 6/7 | 1,583,334 | 174,916 | 81 | 723.2 |
| | Flash | 7/7 | 1,345,310 | 154,026 | 79 | 816.3 |
| [Flash 办公追加题](https://github.com/LarryE135/dsh-flash-presets/tree/6111edc7c2b9650287994b71954b38ccbbfd8012/benchmarks/office/addendum-v1) | InFocus | 3/5 | 1,099,670 | 114,135 | 58 | 506.7 |
| | Flash | 4/5 | 766,673 | 79,282 | 48 | 373.6 |

**OPS** 使用仓库 10 个任务、原始 fixture 生成器和检查器。与 OPS 共同通过的 9 题中，InFocus 用 837,978 Token，OPS 用 1,819,726 Token。OPS 的首条系统提示较短，但这次总 Token 和完成题数不占优。

**Live Compact** 仅运行 `live-fill` 的 23 个 FILL 问题，使用仓库 `normal_fill_answer` 严格文本评分，并非完整的 10 组 × 31 轮测试。Live Compact 的 0/23 是严格评分结果。另行检索答案文本时，每题都能找到预期 WARN 数和对应的 NOTICE 值，但这不足以推翻严格评分，也不能代表长日志裁剪场景的整体表现。本轮两组维护日志均记载 0 次裁剪。

**Flash 办公主测** 只测不需要识图的 O01–O07。按本地生成的参考文件逐字段比对，两组输出的字段值均匹配 7/7；InFocus 的 O01 达到 16 次请求上限，故只有 6/7 正常结束。双方都正常结束的 6 道题，InFocus 多用 8.8% 总 Token。未计入需要识图的 O08。

**Flash 办公追加题** 的参考结果依照题面和公开评分说明在本地生成。按题等权的单元格精确匹配率，InFocus 为 95.458%，Flash 为 98.333%。通过数为 3/5 对 4/5，所以 Flash 在这套题上确实占优。失分细节显示，P02 两组都错了 60 个 `source_ref` 单元格。P04 的 InFocus 交付有 138 个单元格因把评分器要求的 `|` 分隔符写成 `;` 而不匹配；只统一这两种分隔符后，该题所有字段都与参考值一致。这说明该题的差距在输出格式约定，而非排班冲突判断。双方共同正常通过的 P01、P03、P05 上，InFocus 共用 450,349 Token，Flash 用 439,661 Token，差距约 2.4%。全套总量也受 P02 未通过时两组请求次数不同影响。该专项结果有利于 Flash，但不表示所有办公字段都被错误回答，也不等同官方未公开的完整评分。

### 运行方式与限制

- 原生组运行官方 `standard` 和 `ptc`。InFocus 使用 `focus_ptc`。OPS 使用仓库 `0.5.7` 的官方 `ops-ptc` 模式，并通过会话记录核对实际启用模式。该版本以源码构建，在临时配置中为宿主兼容性测试放行精确版本。Live Compact 使用 `1.1.19` 插件配合 PTC。
- Flash 使用 `0.4.1` 的默认 `flash-lean-ptc-v3` preset，安装包插件行 ID 为 `preset-flash-lean-ptc-v3`。仓库文档把 lean-v3 标为默认，并称其预算控制和日常开发 Token 效率最佳，因此本测试使用这一主 preset。该插件另有 `flash-lean-ptc-v3-balance`，定位为约束较少的开放探索模式，本轮未测试此变体。当前结果代表各插件的指定主模式，不是对 Flash 所有 preset 或配置组合的穷举。
- Token 记录包括未缓存输入、缓存输入、缓存写入和输出。总 Token 不是费用估算，尤其不同缓存类别的实际计费可能不同。累计秒是每题实测用时相加，不包含安装和判题，所有组并行运行，受系统负载影响。
- 通过率、请求数和耗时受 16 次请求、8,192 Token 输出及单题时限影响。Standard、PTC、InFocus、Live Compact 和 Flash 的 `dot-dsl` 都未正常完成。失败题仍保留实际使用量。
- Flash 官方标准答案和完整评分器没有公开，本地办公评分按公开说明复算。Live Compact 使用其提供的严格文本评分器。OPS 任务使用其提供的检查器。专项分数仅描述本次本地环境和这些样本。

## 卸载

切回官方预设，完全退出 Desktop，在 PowerShell 中运行以下命令。

```powershell
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop remove dsh-infocus
```

## 许可

[MIT](LICENSE)
