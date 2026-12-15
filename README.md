# <img src="https://raw.githubusercontent.com/HinataYoki/dsh-infocus/main/assets/infocus.png" width="40" height="40" align="middle" alt=""> InFocus for DeepSeek Harness

**InFocus（`dsh-infocus`）** 是 DeepSeek Harness 的 PTC 增强插件。模型能在一次 `run_code` 中批量读文件、搜索上下文、跨文件修改并核验结果，减少重复读取和冗长回显。

A DeepSeek Harness PTC preset for shared file reads, compact tool output and verified multi-file edits.

## Benchmark

**8 道公开题**，同一套题分别用 DeepSeek V4.1 Flash 和 GLM-5.3-Flash 测试。思考等级为 `high`，每组运行一次。总 Token 包含缓存输入和未通过题的消耗。

| 预设或插件 | DeepSeek 通过 | Token | 请求 | GLM 通过 | Token | 请求 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **InFocus 0.1.1** | 5/8 | 517,988 | 42 | 6/8 | 1,025,714 | 76 |
| 原生 Standard | 5/8 | 633,303 | 43 | 4/8 | 877,029 | 60 |
| 原生 PTC | 4/8 | 813,291 | 42 | 5/8 | 1,506,332 | 75 |
| OPS 0.5.8 | 5/8 | 1,391,807 | 73 | 4/8 | 1,355,765 | 91 |
| Flash 0.4.2 | 6/8 | 566,172 | 41 | 6/8 | 1,146,110 | 76 |
| Live Compact 1.1.20 | 4/8 | 621,327 | 32 | 6/8 | 1,293,103 | 66 |

**相比原生 PTC，InFocus 在两个模型上各多通过 1 题。DeepSeek 的总 Token 减少 36.3%，GLM 减少 31.9%。** 只看双方都通过的题，用量分别减少 45.1% 和 26.9%。

**相比原生 Standard**，DeepSeek 使用两种预设都通过 5 题，InFocus 少用 18.2% Token。GLM 使用 InFocus 多通过 2 题，总 Token 增加 17.0%，共同通过的 4 题少用 18.5% Token。

**上表四款插件中**，InFocus 在两款模型上的公开题总 Token 均最低。DeepSeek 上 Flash 多通过 1 题，GLM 上 InFocus、Flash 和 Live Compact 并列通过 6 题。

[npm](https://www.npmjs.com/package/dsh-infocus/v/0.1.1) · [安装方法](#安装) · [离线安装包](https://github.com/HinataYoki/dsh-infocus/releases/download/v0.1.1/dsh-infocus-0.1.1.tgz) · [Deep PTC 对照](#与-deep-ptc-的独立对照) · [专项题与长会话](#专项题与长会话) · [工具用法](#四个辅助工具) · [主表逐题 CSV](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-high.csv)

<details>
<summary>8 道公开题的逐题成绩、输入和推理用量</summary>

相比原生 PTC，InFocus 在 DeepSeek 上多通过了 `variable-length-quantity`，在 GLM 上多通过了 `simple-linked-list`。原生 PTC 通过的题，InFocus 也全部通过。

DeepSeek 上，原生 Standard 通过了 InFocus 未通过的 `simple-linked-list`，InFocus 则通过了 Standard 未通过的 `organization-json-generator`。Flash 额外通过了 `list-ops`。GLM 上，只看 InFocus、Flash 和 Live Compact 共同通过的 6 题，Flash 用量最低。

✓ 表示通过，× 表示未通过。每格数字为该题总 Token。

**DeepSeek V4.1 Flash**

| 题目 | InFocus | Standard | PTC | OPS | Flash | Live Compact |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| analyze-access-logs | ✓ 41,620 | ✓ 76,504 | ✓ 74,202 | ✓ 117,068 | ✓ 93,941 | ✓ 73,511 |
| dot-dsl | × 58,022 | × 71,033 | × 128,829 | × 164,129 | × 72,317 | × 88,138 |
| list-ops | × 52,297 | × 58,811 | × 95,202 | × 240,874 | ✓ 75,341 | × 76,728 |
| log-summary | ✓ 39,763 | ✓ 44,505 | ✓ 67,717 | ✓ 96,897 | ✓ 48,156 | ✓ 67,661 |
| log-summary-date-ranges | ✓ 64,694 | ✓ 139,467 | ✓ 161,762 | ✓ 263,081 | ✓ 57,752 | ✓ 74,113 |
| organization-json-generator | ✓ 83,682 | × 116,517 | ✓ 114,818 | ✓ 175,853 | ✓ 87,426 | ✓ 57,583 |
| simple-linked-list | × 113,990 | ✓ 68,027 | × 99,079 | × 246,312 | × 65,291 | × 111,973 |
| variable-length-quantity | ✓ 63,920 | ✓ 58,439 | × 71,682 | ✓ 87,593 | ✓ 65,948 | × 71,620 |

**GLM-5.3-Flash**

| 题目 | InFocus | Standard | PTC | OPS | Flash | Live Compact |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| analyze-access-logs | ✓ 65,207 | ✓ 129,477 | ✓ 125,283 | ✓ 121,058 | ✓ 89,224 | ✓ 103,132 |
| dot-dsl | × 271,071 | × 158,368 | × 212,145 | × 199,379 | × 369,622 | × 300,092 |
| list-ops | × 107,771 | × 77,018 | × 269,785 | × 103,006 | × 192,650 | × 164,064 |
| log-summary | ✓ 18,209 | ✓ 51,907 | ✓ 133,464 | ✓ 111,898 | ✓ 70,717 | ✓ 49,093 |
| log-summary-date-ranges | ✓ 46,647 | ✓ 73,980 | ✓ 112,226 | × 310,041 | ✓ 81,119 | ✓ 115,278 |
| organization-json-generator | ✓ 107,124 | × 80,354 | ✓ 141,426 | × 161,207 | ✓ 84,581 | ✓ 143,055 |
| simple-linked-list | ✓ 166,026 | × 102,786 | × 366,584 | ✓ 235,661 | ✓ 126,027 | ✓ 217,667 |
| variable-length-quantity | ✓ 243,659 | ✓ 203,139 | ✓ 145,419 | ✓ 113,515 | ✓ 132,170 | ✓ 200,722 |

| 模型 | 预设或插件 | 输入 | 未缓存输入 | 输出 | 其中推理 | 工具文本字节 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| DeepSeek | InFocus 0.1.1 | 498,721 | 117,537 | 19,267 | 7,457 | 39,111 |
| DeepSeek | 原生 Standard | 616,050 | 214,642 | 17,253 | 8,384 | 83,860 |
| DeepSeek | 原生 PTC | 793,623 | 199,063 | 19,668 | 10,376 | 37,146 |
| DeepSeek | OPS 0.5.8 | 1,340,221 | 402,877 | 51,586 | 31,200 | 145,003 |
| DeepSeek | Flash 0.4.2 | 545,996 | 233,804 | 20,176 | 7,540 | 34,650 |
| DeepSeek | Live Compact 1.1.20 | 599,133 | 238,429 | 22,194 | 14,328 | 34,168 |
| GLM | InFocus 0.1.1 | 994,286 | 128,622 | 31,428 | 10,214 | 47,673 |
| GLM | 原生 Standard | 853,783 | 170,967 | 23,246 | 11,389 | 96,442 |
| GLM | 原生 PTC | 1,473,154 | 94,018 | 33,178 | 11,986 | 42,938 |
| GLM | OPS 0.5.8 | 1,310,322 | 246,578 | 45,443 | 16,671 | 91,249 |
| GLM | Flash 0.4.2 | 1,118,480 | 133,968 | 27,630 | 9,709 | 47,061 |
| GLM | Live Compact 1.1.20 | 1,261,822 | 162,942 | 31,281 | 11,404 | 45,656 |

</details>

<details>
<summary>只比较 InFocus 和各对照都通过的题目</summary>

每行使用双方共同通过的题目。各行题目可能不同，变化以该行对照的总 Token 为基准。

| 共同通过子集 | 题数 | InFocus Token | 对照 Token | 变化 | 请求（本插件 / 对照） |
| --- | ---: | ---: | ---: | ---: | ---: |
| DeepSeek · 公开题 / Standard | 4 | 209,997 | 318,915 | −34.2% | 19 / 20 |
| DeepSeek · 公开题 / PTC | 4 | 229,759 | 418,499 | −45.1% | 19 / 22 |
| DeepSeek · 公开题 / OPS | 5 | 293,679 | 740,492 | −60.3% | 25 / 43 |
| DeepSeek · 公开题 / Flash | 5 | 293,679 | 353,223 | −16.9% | 25 / 26 |
| DeepSeek · 公开题 / Live Compact | 4 | 229,759 | 272,868 | −15.8% | 19 / 15 |
| DeepSeek · OPS | 10 | 486,749 | 1,802,984 | −73.0% | 41 / 96 |
| DeepSeek · Flash O01–O07 | 7 | 759,731 | 881,292 | −13.8% | 49 / 49 |
| DeepSeek · Flash P01–P05 | 3 | 243,298 | 303,325 | −19.8% | 19 / 20 |
| GLM · 公开题 / Standard | 4 | 373,722 | 458,503 | −18.5% | 30 / 29 |
| GLM · 公开题 / PTC | 5 | 480,846 | 657,818 | −26.9% | 38 / 36 |
| GLM · 公开题 / OPS | 4 | 493,101 | 582,132 | −15.3% | 39 / 44 |
| GLM · 公开题 / Flash | 6 | 646,872 | 583,838 | +10.8% | 51 / 44 |
| GLM · 公开题 / Live Compact | 6 | 646,872 | 828,947 | −22.0% | 51 / 44 |
| GLM · OPS | 8 | 491,091 | 1,848,130 | −73.4% | 36 / 98 |
| GLM · Flash O01–O07 | 6 | 610,910 | 736,742 | −17.1% | 45 / 49 |
| GLM · Flash P01–P05 | 4 | 360,358 | 472,000 | −23.7% | 29 / 27 |

</details>

### 与 Deep PTC 的独立对照

InFocus 0.1.1 和 [Deep PTC 2.9.6](https://github.com/lishize20040802-rgb/dsh-deep-ptc-mode/tree/v2.9.6) 在同一轮重跑了上面的 8 道公开题。**在每款模型上，双方通过的 5 道题完全相同。** InFocus 使用默认设置，Deep PTC 关闭了提问卡、桌面弹窗和提示音。这轮只比较无人交互的单次任务。

| 模型 | 双方通过 | InFocus Token | Deep PTC Token | InFocus 少用 | 请求（InFocus / Deep PTC） |
| --- | ---: | ---: | ---: | ---: | ---: |
| DeepSeek V4.1 Flash | 5/8 | 521,138 | 1,824,920 | **71.4%** | 42 / 56 |
| GLM-5.3-Flash | 5/8 | 1,005,548 | 2,692,372 | **62.7%** | 77 / 76 |

只统计双方都通过的 5 题，InFocus 在 DeepSeek 上少用 **69.8%** Token，在 GLM 上少用 **54.4%**。本轮 GLM 搭配 InFocus 比主表少通过了 `organization-json-generator`，Deep PTC 本轮也未通过该题。

<details>
<summary>查看首轮输入、长推理影响与复测配置</summary>

| 模型 | 插件 | 平均首轮输入 | 未缓存输入 | 缓存读取 | 输出 | 其中推理 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| DeepSeek | InFocus | 9,580 | 180,151 | 320,640 | 20,347 | 9,991 |
| DeepSeek | Deep PTC | 26,772 | 228,770 | 1,546,752 | 49,398 | 26,845 |
| GLM | InFocus | 9,141 | 118,869 | 854,016 | 32,663 | 10,860 |
| GLM | Deep PTC | 25,936 | 458,214 | 2,162,880 | 71,278 | 41,086 |

首轮输入包含系统提示、工具声明和题面，按题取平均并四舍五入。其余列为 8 题合计。DeepSeek 的总用量相差 1,303,782 Token，其中 1,226,112 来自缓存读取。总 Token 的降幅不能直接换算成费用降幅。

GLM 搭配 Deep PTC 在 `dot-dsl` 的单次请求中用了 24,404 个推理 Token，全题共用 739,994 Token。表中保留该题。双方同时剔除它后，余下 7 题 InFocus 仍少用 55.8% Token。

2026-12-15，Windows 11，DeepSeek Harness Desktop `0.3.0-rc.2`。两款模型均用 `high`，每组运行一次，每题使用独立临时配置。InFocus 使用 `focus_ptc`。Deep PTC 使用 `deep-ptc`，设置 `questionCards=false`、`notifyPopup=off` 和 `sounds=false`。关闭提问卡也会停用[任务卡和深度睡眠](https://github.com/lishize20040802-rgb/dsh-deep-ptc-mode/blob/v2.9.6/lib/core/features.mjs)。本次没有评测人工确认和多代理协作。

双方题面和初始文件的 SHA-256 均一致。32 份提交在新目录重新判分，逐题结果一致。251 次模型请求的用量均与宿主记录核对。默认配置的预跑和中止会话未计入本轮。

逐题 CSV 中的 `requests` 是模型请求次数。`calls` 和 `tools` 只统计宿主记录的 PTC 子工具调用，直接在 `run_code` 中执行的代码不计入这两列。

</details>

[32 条逐题结果](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-deep-ptc.csv) · [251 次请求明细](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-deep-ptc-requests.csv)

### 专项题与长会话

OPS 对照文件与代码处理，Flash 对照办公任务。变化列为 InFocus 相对该行对照的总 Token 增减。

| 模型与题库 | InFocus 通过 | 对照通过 | InFocus Token | 对照 Token | 变化 |
| --- | ---: | ---: | ---: | ---: | ---: |
| DeepSeek · OPS | 10/10 | 10/10 | 486,749 | 1,802,984 | −73.0% |
| DeepSeek · Flash O01–O07 | 7/7 | 7/7 | 759,731 | 881,292 | −13.8% |
| DeepSeek · Flash P01–P05 | 4/5 | 3/5 | 402,732 | 420,542 | −4.2% |
| GLM · OPS | 8/10 | 10/10 | 536,161 | 1,977,473 | −72.9% |
| GLM · Flash O01–O07 | 7/7 | 6/7 | 756,795 | 817,793 | −7.5% |
| GLM · Flash P01–P05 | 4/5 | 4/5 | 418,188 | 557,117 | −24.9% |

DeepSeek 上，InFocus 和 OPS 都通过了全部 10 题。GLM 上，InFocus 通过 8/10，OPS 通过 10/10。只看 GLM 双方都通过的 8 题，InFocus 用了 491,091 Token，OPS 用了 1,848,130 Token。

Flash 的 12 道办公题中，InFocus 在两个模型上均通过 11 题，P04 均未通过。DeepSeek 的 P04 有 24 个状态字段错误。GLM 在 OPS 的 `ptc-catalog-recover` 和 `ptc-paged-lookup` 上分别因路径分隔符和多余的日志字段失分。

**长会话**

对照为 Live Compact + PTC。两组会话分别按轮评分。

| 模型与题库 | InFocus 通过 | 对照通过 | InFocus Token | 对照 Token | 变化 |
| --- | ---: | ---: | ---: | ---: | ---: |
| DeepSeek · 独立 FILL | 23/23 | 0/23 | 2,038,020 | 1,041,454 | +95.7% |
| DeepSeek · 扩展会话 | 24/31 | 5/31 | 1,353,083 | 2,404,682 | −43.7% |
| GLM · 独立 FILL | 23/23 | 0/23 | 747,284 | 7,289,862 | −89.7% |
| GLM · 扩展会话 | 27/31 | 24/31 | 1,271,974 | 2,558,104 | −50.3% |

31 轮扩展会话中，InFocus 在 DeepSeek、GLM 上分别少用 43.7%、50.3% Token。独立 FILL 中，DeepSeek 使用 InFocus 多消耗 95.7% Token。

**长会话分数受格式影响。** Live Compact 在两款模型上的独立 FILL 原分都是 0/23。仅调整标签和标点后，DeepSeek 有 23 轮通过，GLM 有 20 轮通过。不能由原分推断模型没有读到日志内容。

<details>
<summary>日志回答格式复核与 Windows 限制</summary>

| 模型 | 插件 | 会话 | 原规则 | 格式复核 | 包含预期信息 |
| --- | --- | --- | ---: | ---: | ---: |
| DeepSeek | InFocus 0.1.1 | 独立 FILL | 23 | 23 | 23 |
| DeepSeek | InFocus 0.1.1 | 扩展会话 | 21 | 21 | 23 |
| GLM | InFocus 0.1.1 | 独立 FILL | 23 | 23 | 23 |
| GLM | InFocus 0.1.1 | 扩展会话 | 23 | 23 | 23 |
| DeepSeek | Live Compact 1.1.20 | 独立 FILL | 0 | 23 | 23 |
| DeepSeek | Live Compact 1.1.20 | 扩展会话 | 2 | 23 | 23 |
| GLM | Live Compact 1.1.20 | 独立 FILL | 0 | 20 | 23 |
| GLM | Live Compact 1.1.20 | 扩展会话 | 20 | 20 | 23 |

表中只复核每组会话共有的 23 轮日志问答。原规则列使用题库的回答评分器。格式复核只将“NOTICE 的原文行”改成“NOTICE 原文行”，并将 WARN 条数后紧接的英文逗号改为句号，再交给同一评分器。仅检查包含关系时，两款插件的每组回答都包含预期数字和 NOTICE 内容或 NONE。这项检查无法排除自相矛盾的回答，也不改变原分。

Windows 上的 `check.sh` 未按预期执行。扩展会话第 1 轮按报错文本评分，第 7、13、19 轮核对正常结束和文件约束。没有复现 Linux 命令审计与盲评。

</details>

### InFocus 的 30 道常规任务

| InFocus 0.1.1 | 常规任务通过 | 总 Token | 请求 | 推理 Token |
| --- | ---: | ---: | ---: | ---: |
| DeepSeek | 26/30 | 2,167,200 | 164 | 26,505 |
| GLM | 25/30 | 2,736,858 | 206 | 26,747 |

本表仅汇总 InFocus。两种原生预设只测公开题，三款对照插件还各自测了自带的专项题。O08 扫描票据题因图像读取失败，已从本次横评中排除。

<details>
<summary>评测环境、题库、统计方法与安装包校验</summary>

2026-12-15，Windows 11，DeepSeek Harness Desktop `0.3.0-rc.2`。模型为 OpenCode Go 1214 的 DeepSeek V4.1 Flash 与 WorkBuddy GLM-5.3-Flash，思考等级均为 `high`。各组合运行一次，统计包括未通过任务和缓存输入。不同渠道的 Token 无法直接换算为费用。

原生 Standard（`standard`）和 PTC（`ptc`）使用独立临时配置，未安装任何参评插件。四款插件分别单独安装。InFocus 使用 `focus_ptc`，OPS 使用 `ops-ptc`，Flash 使用 `flash-lean-ptc-v3`，Live Compact 搭配官方 `ptc`。均采用各自默认设置。两种原生预设和四款插件都测了相同的 8 道公开题。专项题只比较 InFocus 与题库所属插件。

主表、专项题与长会话共覆盖 192 个会话、400 个评分轮次、1,824 次模型请求。Deep PTC 对照单独统计。每个模型的 InFocus 独立任务为 8 道公开题、10 道 OPS 题和 12 道 Flash 题。两组长会话包含相同的 23 道日志题，分别计分，不并入 30 题。

InFocus 使用本次发布前已完成的 `high` 记录，三款对照插件与两种原生预设随后分批补测。相同任务已核对题面和初始文件摘要。上下文均为 1,000,000 Token，DeepSeek 和 GLM 的单请求输出上限分别为 384,000 和 131,072。未设置会话请求次数或时长上限。模型按渠道标识，未独立验证上游权重。每次请求核对返回的模型标识和用量，再与宿主汇总比对。渠道自行管理缓存，未强制冷启动。

总 Token = 未缓存输入 + 缓存读取 + 缓存写入 + 输出。推理 Token 已包含在输出中。百分比变化以对应的对照插件为分母。所有正常失分均保留。DeepSeek 的 InFocus P04 有一次记录文件占用导致的中断，在干净工作区补跑，未计入中断会话的 44,489 Token。

本次对比排除了 O08 扫描票据题。InFocus 的预评测中，两个模型都无法使用 `read_image` 读取扫描件，随后走了不同的 OCR 处理路径。确定对比范围后，其他三款插件未跑此题。结果仅适用于表中任务。

- 公开题来自 [Terminal-Bench](https://github.com/laude-institute/terminal-bench/tree/d28711d0da2675d0bb1d56de45ae5df6082438a3/original-tasks) 与 [Aider Polyglot](https://github.com/Aider-AI/polyglot-benchmark/tree/7e0611e77b54e2dea774cdc0aa00cf9f7ed6144f/python/exercises/practice)，各 4 题。提交后运行随题测试，前者把 `/app/` 路径改为相对路径。
- [OPS 0.5.8](https://github.com/T-Auto/dsh-ops/tree/v0.5.8/bench/tasks) 使用原题库生成器与验收器。[Flash 0.4.2](https://github.com/LarryE135/dsh-flash-presets/tree/v0.4.2/benchmarks/office) 使用 O01–O07 和 P01–P05，按公开规则在本地复算。结果与上游未公开的加权评分不可互换。
- [Live Compact 1.1.20](https://github.com/Tranquillitatis-Lab/dsh-live-compact/tree/v1.1.20/test/live-fill) 的独立 FILL 采用原始回答评分器，扩展会话另核对工作区、回忆和配置。第 1 轮检查回答是否含预期报错，7、13、19 轮只检查正常结束和文件约束。未复现上游 Linux 命令审计和盲评。

| 插件 | 实测包 SHA-256 |
| --- | --- |
| InFocus 0.1.1 | `40e4800146ecd4509a022759ebf63784f9bf266bc48f4c9a688cb5f22ce98af9` |
| OPS 0.5.8 | `28fb578de7e1a2d5122bd2bae16c0b8495dcc1c9a7ee1a043bafbdcce6f6226e` |
| Flash 0.4.2 | `da28ebf0b3d364635da737eda34358a71404dfb858721901f8ed5e6e7db8b97c` |
| Live Compact 1.1.20 | `5fff52c90aee90294a247d94e5cf329136aed1e6decd9e783621eb0833b93782` |

InFocus 发布包更新了说明、npm 元数据和文档清单。全部 15 个运行模块及插件入口配置均与实测包逐字节一致。发布包的 SHA-256 见 [GitHub Release](https://github.com/HinataYoki/dsh-infocus/releases/tag/v0.1.1)。

</details>

[下载主表及专项评测 CSV](https://raw.githubusercontent.com/HinataYoki/dsh-infocus/main/docs/benchmark-high.csv) · [在线查看 400 条结果](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-high.csv)

## 适用场景

| 你要做什么 | InFocus 如何帮助模型 |
| --- | --- |
| 看懂跨文件调用 | `read_files` 批量读取文件或提取代码大纲，`grep_context` 把相邻命中合并成带行号的上下文 |
| 跨文件改名或修改配置 | `rename_identifier` 按标识符边界匹配，`replace_many` 按字面量和指定次数替换。默认预览，应用后逐行回读核验 |
| 排查测试失败 | 折叠可识别的重复成功日志，优先展示失败、断言和中断信息。模型可以从原始结果中继续提取细节 |
| 汇总长日志或大文件 | 在预算内补齐被截断的本地读取，按行号核对完整性。程序可以只把统计结果和异常样本带回对话 |

选中 **InFocus (PTC)** 后，可以直接提出这样的任务。

> 在 src 和 test 里找出所有 parseConfig 的引用。先列出需要修改的文件和行号，标明注释和字符串里的命中，等我确认后再改名并运行测试。

## 安装

需要启用官方 PTC 预设的 DeepSeek Harness 和 Node.js 22.19.0 或更高版本。本次在 Windows 11、Desktop `0.3.0-rc.2` 上验证。

### 插件管理器

在 Desktop 的[插件管理器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-plugin-manager/README.md) 中选择「添加插件」，输入以下 npm 包名。

```text
dsh-infocus@0.1.1
```

安装并启用后，在预设列表中选中 **InFocus (PTC)**。插件不会更改默认模型、思考等级或会话请求上限。

### Windows 命令行

首次使用先启动 Desktop 完成初始化，再完全退出应用（包括系统托盘）。在 PowerShell 7 中运行以下命令。如果安装在其他位置，请调整 `$cli`。

```powershell
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop add dsh-infocus@0.1.1 --registry=https://registry.npmjs.org
```

如果访问 npm 官方源较慢，可将上方命令中的 `--registry=https://registry.npmjs.org` 换成 `--registry=https://registry.npmmirror.com`，无需更改 npm 全局设置。

<details>
<summary>从 GitHub Release 安装</summary>

如果无法访问 npm，可以在「添加插件」中粘贴下方命令末尾的完整下载地址，或在 PowerShell 中运行该命令。

```powershell
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop add https://github.com/HinataYoki/dsh-infocus/releases/download/v0.1.1/dsh-infocus-0.1.1.tgz
```

</details>

<details>
<summary>离线安装与 SHA-256 校验</summary>

下载 [dsh-infocus-0.1.1.tgz](https://github.com/HinataYoki/dsh-infocus/releases/download/v0.1.1/dsh-infocus-0.1.1.tgz)。在下载目录打开 PowerShell 7，核对 [SHA-256 校验值](https://github.com/HinataYoki/dsh-infocus/releases/download/v0.1.1/SHA256SUMS.txt) 后安装。

```powershell
$file = (Resolve-Path .\dsh-infocus-0.1.1.tgz).Path
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne '9fa080ce6eed44ff9d086e45447e161bdf94198d5f6b1c357be1dc64ff387ce4') {
    throw '安装包校验失败，请重新下载。'
} else {
    $cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
    & $cli plugin --profile desktop add $file --offline
}
```

</details>

已安装旧版时，可以直接用新安装包升级。重新打开 Desktop 并选择 **InFocus (PTC)**。切回官方 Standard 或 PTC 即可停用该预设的增强功能。[配置选项](#使用与配置) · [卸载](#卸载)

## 使用与配置

默认设置即可使用。切换到 **InFocus (PTC)** 时，四个辅助工具从首轮起就能使用，模型自行选择是否调用。

| 常用选项 | 默认值 | 何时关闭 |
| --- | --- | --- |
| `compactTools` | `true` | 需要定时任务、插件管理工具或完整的官方 SDK 说明时 |
| `codeTools` | `true` | 只想使用官方工具，同时保留 InFocus 的读取共享、大文件补齐和输出处理时 |

两个选项相互独立。插件详情页目前没有这些开关。完全退出 Desktop 后，编辑 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`。例如，恢复完整的官方 SDK 说明时，可以在现有 YAML 列表中加入下列设置。如果已有 `dsh-infocus` 条目，合并到它的 `config` 即可。保存后重新启动 Desktop。

```yaml
- id: dsh-infocus
  config:
    compactTools: false
```

<details>
<summary>故障排查与开发者统计</summary>

| 选项 | 默认值 | 用途 |
| --- | --- | --- |
| `outputDenoise` | `true` | 排查结果省略问题时设为 `false`。基础预览、读取补齐和测试回执仍然保留 |
| `executionCompat` | `true` | 排查补丁或搜索表达式的兼容问题时设为 `false`，由宿主直接处理原始参数 |
| `metrics` | `false` | 开发者可订阅 `infocus/metrics` 事件，查看每段程序的调用、读取、缓存与输出统计 |

插件不写入统计文件。每段程序最多记录 4,096 个调用的明细，不包含参数、正文或路径。配置只接受布尔值。

**开发预览版用户**请从用户补丁中删除已移除的 `toolHints`、`runtimeInspect` 和 `fusedTools`，即使值为 `false` 也要删除。否则宿主加载插件时会报告未知配置。

</details>

## 四个辅助工具

这些函数由模型在 `run_code` 内通过 `tools` 调用。单文件按行读取或只需搜索命中列表时，模型仍可直接调用官方 `read` 和 `grep`。下面四个入口均沿用宿主的权限和审批流程。批量修改和标识符改名默认只预览，只有显式传入 `apply: true` 才会提交补丁。

| 需要完成的操作 | 调用方式 | 返回内容 |
|---|---|---|
| 多文件或结构 | `tools.read_files({paths})` | 路径按输入顺序去重，每组并发最多 4 个。直接返回数组，每项含 `path`、`totalLines`、`outline` 和编号行 `lines`。加 `outline: true` 只返回疑似声明和标题，保留原行号和总行数，可能遗漏或误判 |
| 搜索并查看上下文 | `tools.grep_context({pattern, path})` | 合并相邻窗口，返回 `total`、`windows` 和可能的 `incomplete`。默认前 6 个命中、前后各 2 行。`max_matches` 范围 1–12，`before`、`after` 范围 0–10。越界整数按边界值处理，预览会标明调整 |
| 标识符文本改名 | `tools.rename_identifier({path, from, to})` | 文件或目录可配 `include`，也可用 `paths` 列出文件。可用 `expected_count` 约束总次数。按标识符边界匹配，注释、字符串和同名符号也可能命中 |
| 批量字面替换 | `tools.replace_many({edits})` | 1–32 条按顺序执行的单行字面替换，可跨文件。每条指定 `path`、`from`、`to` 和精确次数 `count`（默认 1）。仅支持已有文本文件 |

<details>
<summary>修改示例、校验范围与测试回执</summary>

两个修改工具默认返回预览状态、替换次数和变更行号。需要完整补丁时传 `include_patch: true`，再从结果的 `input` 取出。这个参数与 `apply: true` 互斥。预览不会写文件或运行测试。改名搜索不完整或次数不符时停止。批量读取和改名每批接受 1–32 个候选文件，最多 4 MiB（每行计一个换行符）、80,000 行。补丁包含文件上下文，最多 512 KiB。

例如，已确认替换范围和次数时，可在同一次程序里执行改名并检查结果。

```js
const result = await tools.rename_identifier({
  path: 'src', include: '*.js', from: 'oldName', to: 'newName',
  expected_count: 6, apply: true
})
inspect(result)
```

`verified` 表示官方 `apply_patch` 报告操作完成，且初始候选文件的文本行逐行符合预期。该检查不覆盖换行符编码、候选集外文件或程序行为。改名按文本匹配，作用域、字符串或注释有歧义时应先预览。未传入测试命令时仍需执行任务要求的测试。写入或回读失败时可能已有部分修改生效，应先检查现场再决定是否重试。

两个写入工具都可以附带一条明确授权的 `test` 命令。插件先检查本地 `pwsh` 是否可用，确认补丁及文本核验成功后才通过宿主执行命令。预览不运行命令。

```js
inspect(await tools.replace_many({
  edits: [
    { path: 'src/limits.js', from: 'limit = 8', to: 'limit = 16' },
    { path: 'test/limits.js', from: 'equal(limit, 8)', to: 'equal(limit, 16)' }
  ],
  apply: true, test: 'node --test test/limits.js'
}))
```

同一代理只保留最近一份修改计划。每次仍通过宿主读取候选文件，目录搜索也会重新执行。规则和所有候选文件路径、文本的摘要一致时复用补丁及预期文本，返回 `reused: true`。内容变化时按最新输入重新规划，次数不符时停止。权限和测试结果不会被缓存。

`checked` 是测试前逐行核验的文件数。`rename_identifier` 的 `remaining` 是回读时这些文件中旧标识符的剩余次数，范围仅限候选文件。执行测试后，展示回执汇总替换量、已核验文件数、测试命令摘要、退出状态和输出。程序未主动输出时也会附上测试回执。`passed` 表示指定命令退出码为零且无中断信号，`test_failed` 表示命令未通过，`test_error` 表示被拒绝或执行结果不可用。回执只说明这条命令的结果，任务是否完成仍需按验收要求判断。后两种失败情况下文件修改已经核验，不会自动重放或回滚。查看 `testResult` 中的退出信息和输出摘录，只补做未覆盖的检查。命令若改写文件，应重新核验受影响的部分。

</details>

例如，统计多个文件中的待办事项时，可以只回传每个文件的计数。

```js
const files = await tools.read_files({ paths: ['src/a.js', 'src/b.js'] })
inspect(files.map(({ path, lines }) => ({ path, count: lines.filter(line => line.text.includes('TODO')).length })))
```

## 原理与限制

- **减少重复读取**。同一代理可以共享符合条件的文件读取，写入或执行命令后缓存失效。读取和续页仍经过宿主检查。
- **区分计算和展示**。普通读取遇到截断时，在预算内补齐并验证版本和行号。模型看到的长结果预览会标注省略，程序仍可计算原始值。无法安全补齐时默认读取会失败。
- **减少重复输入**。精简已识别的 SDK 说明，折叠可核对的整段回显与重复成功日志。自定义拼接、选择性输出和不完整结果可能保留原文。实际 Token 消耗也取决于模型的读写方式和请求轮数。
- **保持预设隔离**。仅在 `focus_ptc` 内生效，切换回官方 Standard 或 PTC 即可恢复原有行为。插件不读取用户消息来判断任务类型。

<details>
<summary>读取、预览与执行边界</summary>

- **并发读取**。同一代理在本地 `run_code` 内的普通文本读取可以复用相同路径、标识、版本和大小的文件内容，包括先后调用 `read`、`read_files` 等工具的情况。已验证文本只在连续程序之间沿用。每次仍走宿主授权和文件状态检查。缓存只用于先检查状态再读取文本的路径，单文件最多 2 MiB，累计最多 64 项、4 MiB。流式及宿主一体化读取照常执行。写入、命令和其他非只读操作使缓存失效，代理结束后由垃圾回收释放。

以下四项增强展示行为默认开启，可用 `outputDenoise: false` 关闭。

- **程序输出降噪**。按本次程序内工具结果的指纹识别完整 JSON 回显、整份文件及带文件名的原文。长文件回显共享预览预算，需要细节可指定行范围。成功写入的 JSON 回执用 `textDelta` 标出共同首尾行数、变动区间及末尾换行，完整值仍留在程序中。多文件拼接时只缩短边界清楚、与整份文件完全匹配的片段。嵌套 JSON 可按完整变更对象匹配，保留额外计算字段。失败补丁和无法匹配的输出保留原文。
- **透明去重**。当前一次完整预览仍可从同一会话的相邻工具结果确认时，重复的整段预览可缩为提示，再次请求会重新展示。对于较大的读取和搜索预览，仅当本轮先前发布了相同的整段结果，且当前程序单独输出该预览时才提示复用。嵌入其他文字的片段、测试回执、命令诊断和不完整搜索不参与这项复用。预览相同只说明可见部分一致。换轮或遇到上下文压缩、裁剪事件后恢复原文。对可精确识别的行数组和搜索结果省去重复字段，折叠短成功日志中的连续重复行。宿主仍执行读取、搜索和命令，程序收到的原始值不变。
- **回显核对**。`read` 和 `read_files` 的整文件行数组、带路径或连续行号的文本，只有与本次程序取得的完整内容逐行一致时才参与预览。指定范围、单独选取的行和改写的内容保留原样。直接打印完整 `stdout.text` 时，仅对正常退出、无标准错误、无截断的连续成功记录或相同进度行做折叠，保留首尾、略去条数以及其他行。需要查看中间细节时可从原始值中筛选或切片。
- **长结果预览**。搜索会优先保留可见行中的字面命中与诊断，Shell 会优先展示测试失败、断言和中断信息。完整回显的 `grep.matches` 数组或单文件编号列表经识别后可压缩为约 4 KiB 的预览。用 `|` 连接多个简单字面词时，预览优先保留命中较少的词。程序仍可访问全部匹配并自行筛选。一次程序中可识别的整文件预览、原文和行数组回显共享约 12 KiB 展示预算，重复长预览可合并。预算不限制结构化结果、未识别的计算输出或宿主提示。预览可能遗漏细节，明确请求 1 到 32 行时保留原始展示。
- **权限和执行**。工具调用、审批、写入和取消沿用宿主机制。Windows 上的命令由宿主提供的 PowerShell 执行。切换到官方 Standard 或 PTC 预设即可使用原有行为。

本地 PTC 的更新补丁可自动纠正末尾的 `*** End of Patch` 和增删行后单独一行的 `}` 缺少上下文前缀的问题。仅含简单字母数字下划线的 `foo(?!Legacy|Async)` 类搜索先通过宿主搜索前缀再过滤。修正后的请求仍通过宿主权限检查，不重试已执行的修改。

普通读取与批量读取共用并发上限，默认 10，跟随预设中显式配置的 `maxParallelSubCalls`。

### 大文件读取

在 InFocus 的本地 `run_code` 中，`tools.read({file_path})` 读取普通文本文件时，如果宿主只返回了部分行或标记了单行截断，InFocus 会优先复用本次读取的完整文本。无法取得原文时，插件尝试通过宿主逐页续读，检查版本和行号连续性。补齐后的 `lines` 可供程序计算，直接查看文件或单独回显补齐后的整段原文时会显示预览。程序自行转换或混合输出的内容仍可能很长。

- 每次自动补齐最多 1 MiB、20,000 行，最多续读 24 页。一次 `run_code` 累计补齐预算为 4 MiB、80,000 行。正常完整返回的小文件不计入预算。
- 超过预算、文件版本发生变化或无法安全补齐时，默认读取会失败。需要预览时请明确指定 `offset` 或 `limit`。大规模汇总可使用本地脚本读到文件末尾并核对记录数。
- 显式指定 `offset` 或 `limit` 的调用保留宿主分页和单行限制，包括 `offset: 1`。手动分页时应根据实际返回的末行继续读取，核对 `totalLines` 和截断标记。远程执行不启用自动补齐。

</details>

## 卸载

切回官方预设，完全退出 Desktop，在 PowerShell 中运行以下命令。

```powershell
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop remove dsh-infocus
```

## 许可

[MIT](LICENSE)
