# InFocus 0.1.1 发布版评测 · high

本页归档发布版的公开题、专项题、长会话和 Deep PTC 独立对照。下列结果对应当时的安装包，版本号相同的后续开发包另见[工具回执实验](benchmark-go-receipts.md)。[返回使用指南](../README.md) · [开发期 max 评测](benchmark-max.md)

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

[npm](https://www.npmjs.com/package/dsh-infocus/v/0.1.1) · [安装方法](../README.md#安装) · [离线安装包](https://github.com/HinataYoki/dsh-infocus/releases/download/v0.1.1/dsh-infocus-0.1.1.tgz) · [Deep PTC 对照](#与-deep-ptc-的独立对照) · [专项题与长会话](#专项题与长会话) · [工具用法](../README.md#四个辅助工具) · [主表逐题 CSV](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-high.csv)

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
