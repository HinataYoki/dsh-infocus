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

2026-12-14，在 Windows 11、DeepSeek Harness Desktop `0.3.0-rc.1` 和 `opencode-go/deepseek-v4.1-flash`（high）上运行。全部配置使用同一模型规格与评测预算。

| 项目 | 本轮设置 |
|---|---|
| 模型上下文窗口 | 1,048,576 Token（1M），在宿主模型配置中统一设置 |
| 模型输出上限 | 393,216 Token（384K），逐次核对实际发出的 API 请求参数 |
| 独立题评测预算 | 每题最多转发 16 次模型请求，会话总时限 300 秒，先达到者停止 |
| 连续日志评测预算 | 同一会话的每轮最多 16 次模型请求，整个连续会话总时限 40 分钟 |

16 次请求和 300 秒是评测脚本沿用的实验限额，用来限制反复调用和统一比较条件。这两个具体数值是本地评测的工程取值，没有引用公开基准规定的统一限额，也未通过预算敏感性实验验证。模型与 Harness 本身没有因此被限制为只能调用 16 次或运行 300 秒。请求数统计模型 API 调用，一次 `run_code` 内可以执行多个工具。输出上限是单次响应允许的最大生成量，实际生成仍受上下文总预算、会话时限和模型自行结束影响。

本轮共保留 138 条结果，包含 92 个独立题记录和 46 个连续日志轮次。各配置并行运行，每题保留一个有效样本，因此分数和耗时都有单次采样与并行负载带来的波动。本轮最大单次输入为 65,627 Token，没有验证百万 Token 输入或 384K 实际输出的边界能力。

公开题从 [Terminal-Bench](https://github.com/laude-institute/terminal-bench/tree/d28711d0da2675d0bb1d56de45ae5df6082438a3/original-tasks) 和 [Aider Polyglot](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice) 各选 4 题。相同题面和初始数据在独立本地工作区运行。Terminal-Bench 的 `/app/` 路径改为工作区相对路径，完成后用随题提供的 pytest 校验器测试。Aider 题使用随练习提供的 Python 测试。全部断言通过且会话正常结束才计为通过。这是所选题目的实测，不能与完整官方榜单分数直接比较。

| 预设或插件 | 通过 | Terminal-Bench | Aider | 平均首请求输入 | 总 Token | 未缓存输入 | 输出 | 请求 | 累计秒 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 原生 Standard | 4/8 | 3/4 | 1/4 | 10,905 | 1,642,543 | 159,968 | 59,983 | 91 | 1,002.6 |
| 原生 PTC | 4/8 | 3/4 | 1/4 | 16,820 | 1,631,001 | 167,225 | 56,544 | 72 | 994.2 |
| **InFocus 0.1.0** | **5/8** | **3/4** | **2/4** | **9,718** | **980,401** | **138,931** | **55,806** | **61** | **726.1** |
| dsh-ops 0.5.7 源码构建 | 5/8 | 3/4 | 2/4 | 6,564 | 1,514,932 | 223,831 | 49,501 | 82 | 697.3 |
| dsh-live-compact 1.1.19 + PTC | 5/8 | 4/4 | 1/4 | 16,819 | 1,786,952 | 165,437 | 65,675 | 75 | 903.1 |
| dsh-flash-presets 0.4.1 | 6/8 | 4/4 | 2/4 | 11,460 | 1,177,169 | 143,218 | 45,791 | 67 | 711.9 |

InFocus 在这 8 道题中的总量低于原生 Standard 40.31%、原生 PTC 39.89%、OPS 35.28%、Live Compact 45.14% 和 Flash 16.72%。这些比例按各自全部 8 题计算，失败和预算耗尽题也计入。Flash 的通过题数最多，InFocus 与 OPS、Live Compact 相同。只看双方都通过的题，差异如下。

| 对照 | 双方都通过 | InFocus 总 Token | 对照总 Token | InFocus 相对变化 |
|---|---:|---:|---:|---:|
| Standard | 4 | 311,163 | 594,965 | −47.70% |
| PTC | 4 | 338,831 | 583,669 | −41.95% |
| OPS | 4 | 373,841 | 545,605 | −31.48% |
| Live Compact | 4 | 338,831 | 654,632 | −48.24% |
| Flash | 4 | 338,831 | 362,490 | −6.53% |

单题总 Token 如下。`×` 表示未通过，包含校验失败以及因预算中止而未正常结束的情况。部分未通过题的产物已经满足校验要求。

| 题目 | Standard | PTC | InFocus | OPS | Live Compact | Flash |
|---|---:|---:|---:|---:|---:|---:|
| `log-summary` | 68,960 | 67,871 | 63,341 | 109,561 | 85,994 | 60,760 |
| `analyze-access-logs` | 171,787 | 124,701 | 45,122 | 150,238 | 90,864 | 77,350 |
| `organization-json-generator` | × 373,610 | × 221,286 | × 235,835 | 191,332 | 305,582 | 156,294 |
| `log-summary-date-ranges` | 136,648 | 171,451 | 83,845 | × 411,779 | 165,392 | 71,282 |
| `list-ops` | × 157,519 | × 171,074 | × 102,209 | × 100,324 | × 213,453 | × 94,780 |
| `dot-dsl` | × 385,013 | × 246,110 | × 184,671 | × 265,892 | × 383,400 | 258,284 |
| `simple-linked-list` | 217,570 | × 408,862 | 118,855 | 152,242 | × 229,885 | × 305,321 |
| `variable-length-quantity` | × 131,436 | 219,646 | 146,523 | 133,564 | 312,382 | 153,098 |

### 普通规模任务的 Token

另行汇总所选公开题中初始文件均不超过 2,000 行、50 KiB 和单行 2,000 个 UTF-16 字符的 6 道任务。这一子集包含 4 道 Aider 编程题和 2 道 Terminal-Bench 文件题。分类仅依据初始数据规模，所有预设使用相同题目和数据。

| 预设或插件 | 通过 | 平均首请求输入 | 总 Token | 未缓存输入 | 请求 |
|---|---:|---:|---:|---:|---:|
| 原生 Standard | 2/6 | 11,002 | 1,334,108 | 135,474 | 69 |
| 原生 PTC | 2/6 | 16,916 | 1,334,849 | 153,950 | 57 |
| **InFocus 0.1.0** | **3/6** | **9,815** | **851,434** | **110,318** | **51** |
| dsh-ops / OPS (PTC) | 4/6 | 6,660 | 952,915 | 164,356 | 55 |
| dsh-live-compact + PTC | 3/6 | 16,916 | 1,530,696 | 152,671 | 62 |
| dsh-flash-presets / lean-v3 | 4/6 | 11,556 | 1,028,537 | 113,708 | 56 |

在这组单次样本中，InFocus 的累计 Token 最少，首请求输入低于原生两种预设、Live Compact 和 Flash，高于 OPS。各组通过题数不同，累计量无法单独证明同等完成质量下的效率，也不能证明所有普通任务都没有额外开销。总 Token 包含缓存读写，不能直接换算费用。样本只有 6 题，应结合上方完整 8 题及双方共同通过的结果阅读。

### 仓库专项题

本节使用的是其他开源优化工具各自在其仓库准备并公开的专项题目与初始数据，不是为 InFocus 自拟的题。OPS 使用其 `bench` 题集，Live Compact 使用其 `live-fill` 题集，Flash 使用其办公主测与追加题集。每套题都让 InFocus 和对应工具处理相同题面与数据，再按仓库校验器或公开题目规则评分。各套题分别计分，分数不应互相横比。

| 题集 | 组别 | 通过 | 总 Token | 未缓存输入 | 请求 | 累计秒 |
|---|---|---:|---:|---:|---:|---:|
| [OPS 文件任务](https://github.com/T-Auto/dsh-ops/tree/b828c3a408236cd6f72f32de1905c2c60ffa9d21/bench) | InFocus | 10/10 | 1,023,012 | 223,541 | 64 | 344.0 |
| | OPS | 9/10 | 2,285,707 | 440,971 | 116 | 785.0 |
| [Live Compact 连续日志](https://github.com/Tranquillitatis-Lab/dsh-live-compact/tree/e7e55faba7c7f70dfe795b6ca06f527e7bce48e3/test/live-fill) | InFocus | 20/23 | 2,169,190 | 158,609 | 70 | 265.2 |
| | Live Compact | 0/23 | 1,828,740 | 150,681 | 69 | 265.1 |
| [Flash 办公主测文本题](https://github.com/LarryE135/dsh-flash-presets/tree/6111edc7c2b9650287994b71954b38ccbbfd8012/benchmarks/office/base-v1) | InFocus | 5/7 | 1,594,209 | 149,333 | 87 | 891.1 |
| | Flash | 6/7 | 1,352,366 | 127,815 | 74 | 716.5 |
| [Flash 办公追加题](https://github.com/LarryE135/dsh-flash-presets/tree/6111edc7c2b9650287994b71954b38ccbbfd8012/benchmarks/office/addendum-v1) | InFocus | 3/5 | 771,615 | 98,013 | 49 | 367.7 |
| | Flash | 3/5 | 842,558 | 95,472 | 54 | 462.3 |

**OPS** 使用仓库 10 个任务、原始 fixture 生成器和检查器。与 OPS 共同通过的 9 题中，InFocus 用 967,194 Token，OPS 用 1,981,803 Token，InFocus 少用 51.20%。OPS 未通过的 `noisy-test-triage` 是失败项选择错误，没有触及请求上限。

**Live Compact** 仅运行 `live-fill` 的 23 个 FILL 问题，使用仓库 `normal_fill_answer` 严格文本评分，并非完整的 10 组 × 31 轮测试。两组全部轮次正常结束，严格评分为 InFocus 20/23、Live Compact 0/23。另行检索答案文本时，两组每题都能找到预期 WARN 数和对应的 NOTICE 值。严格文本匹配对表达格式敏感，因此这些分数不足以证明事实读取能力的差距。本轮 Live Compact 维护日志记载 0 次裁剪，未覆盖其实际裁剪效果，且 InFocus 的累计 Token 高于 Live Compact。

**Flash 办公主测** 只测不需要识图的 O01–O07。按本地生成的参考文件逐字段比对，两组输出的字段值均匹配 7/7。InFocus 的 O01、O06 和 Flash 的 O01 达到 16 次请求上限，因此按正常结束条件分别通过 5/7 和 6/7。双方共同通过的 5 道题，InFocus 用 833,339 Token，Flash 用 771,376 Token，InFocus 多用 8.03%。未计入需要识图的 O08。

**Flash 办公追加题** 的参考结果依照题面和公开评分说明在本地生成。两组均通过 P01、P03、P05，通过数均为 3/5。按题等权的单元格精确匹配率，InFocus 为 78.333%，Flash 为 95.458%。P02 两组都错了 60 个 `source_ref` 单元格。P04 的 InFocus 达到 16 次请求上限，未交付评分要求的结果表，按 0/960 计分。Flash 正常结束，但错了 110 个 `source_ref` 和 28 个 `conflict_code` 单元格，得到 822/960。共同通过的 3 题中，InFocus 用 329,559 Token，Flash 用 516,754 Token，InFocus 少用 36.23%。Flash 在整套题的字段匹配率上占优。

### 运行方式与限制

- 原生组运行官方 `standard` 和 `ptc`。InFocus 使用 `focus_ptc`。OPS 使用仓库 `0.5.7` 的官方 `ops-ptc` 模式，并通过会话记录核对实际启用模式。该版本以源码构建，在临时配置中为宿主兼容性测试放行精确版本。Live Compact 使用 `1.1.19` 插件配合 PTC。
- Flash 使用 `0.4.1` 的默认 `flash-lean-ptc-v3` preset，安装包插件行 ID 为 `preset-flash-lean-ptc-v3`。仓库文档把 lean-v3 标为默认，并称其预算控制和日常开发 Token 效率最佳，因此本测试使用这一主 preset。该插件另有 `flash-lean-ptc-v3-balance`，定位为约束较少的开放探索模式，本轮未测试此变体。当前结果代表各插件的指定主模式，不是对 Flash 所有 preset 或配置组合的穷举。
- Token 记录包括未缓存输入、缓存输入、缓存写入和输出。总 Token 不是费用估算，尤其不同缓存类别的实际计费可能不同。累计秒是每题实测用时相加，不包含安装和判题，所有组并行运行，受系统负载影响。
- 本轮有 7 个独立题记录达到 16 次请求上限，包括 Standard 的 `organization-json-generator`、PTC 的 `simple-linked-list`、OPS 的 `log-summary-date-ranges`、InFocus 的 O01、O06、P04 和 Flash 的 O01。其中除 InFocus 的 P04 外，其余 6 个产物已通过校验，但会话未正常结束，仍计为未通过。PTC 的 `dot-dsl` 因 300 秒时限中止，Token 为中止前已报告的用量。本轮没有因达到模型输出上限而停止的记录。固定预算影响完成率，这些结果衡量预算内完成能力，不能外推为不限预算的通过率。
- Standard 的 `simple-linked-list` 首次运行遇到上游传输超时，丢弃该基础设施失败记录后，在全新工作区重试一次。表中只计重试结果，未包含首次失败已消耗的 25,000 Token。其他任务没有以重复运行择优计分。
- 独立题的 Token 除超时记录外，均与宿主会话投影记录核对。连续日志各轮合计与整个会话记录核对。请求转发还保留单次上游连接 190 秒的超时保护。各配置使用相同限制。
- Flash 官方标准答案和完整评分器没有公开，本地办公评分按公开说明复算。Live Compact 使用其提供的严格文本评分器。OPS 任务使用其提供的检查器。专项分数仅描述本次本地环境和这些样本。

## 卸载

切回官方预设，完全退出 Desktop，在 PowerShell 中运行以下命令。

```powershell
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop remove dsh-infocus
```

## 许可

[MIT](LICENSE)
