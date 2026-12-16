# <img src="https://raw.githubusercontent.com/HinataYoki/dsh-infocus/main/assets/infocus.png" width="40" height="40" align="middle" alt=""> InFocus for DeepSeek Harness

**InFocus** 是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的编程助手插件。它提供独立预设 **InFocus (PTC)**（`focus_ptc`），让模型在一次 `run_code` 里完成一组相关操作，把文件定位、变更核验、测试结果和异常证据带回对话。

[下载 0.1.1](https://github.com/HinataYoki/dsh-infocus/releases/tag/v0.1.1) · [安装](#安装) · [优化流程](#优化流程) · [四个辅助工具](#四个辅助工具) · [实测效果](#实测效果) · [配置](#使用与配置) · [卸载](#卸载)

> **当前稳定版为 0.1.1。** 0.1.5 正在进行公开题库评测，尚未正式提供下载。下方安装命令针对 0.1.1。源码、工具回执说明、配置表和开发期实测对应 0.1.5 候选版。[稳定版使用说明](https://github.com/HinataYoki/dsh-infocus/blob/v0.1.1/README.md)

## 安装

在 DeepSeek Harness Desktop 中启用官方 **PTC**，使用 Node.js **22.19.0** 或更高版本。以下步骤在 Windows 11、Desktop `0.3.0-rc.2` 上验证。

1. 在[插件管理器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-plugin-manager/README.md)中选择「添加插件」，粘贴以下完整地址。

   ```text
   https://github.com/HinataYoki/dsh-infocus/releases/download/v0.1.1/dsh-infocus-0.1.1.tgz
   ```

2. 启用插件，在会话的预设列表中选择 **InFocus (PTC)**。默认模型、思考等级和请求上限沿用宿主设置。
3. 直接描述任务和验收条件，无需手写工具调用。例如，可以先让模型预览改动。

> 找出 src 和 test 中 parseConfig 的引用，列出文件和行号，单独标出注释和字符串里的命中。先给我看改名范围，等我确认再改动并运行测试。

<details>
<summary>Windows 命令行安装</summary>

首次使用先启动 Desktop 完成初始化，再完全退出应用（包括系统托盘）。在 PowerShell 7 中运行以下命令。如果安装在其他位置，请调整 `$cli`。

```powershell
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop add https://github.com/HinataYoki/dsh-infocus/releases/download/v0.1.1/dsh-infocus-0.1.1.tgz
```

</details>

<details>
<summary>通过 npm 安装稳定版</summary>

可用以下命令核对稳定版的版本号。

```powershell
npm view dsh-infocus@0.1.1 version --registry=https://registry.npmjs.org
```

确认版本可用后，在插件管理器中输入 `dsh-infocus@0.1.1`，或运行以下命令。

```powershell
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop add dsh-infocus@0.1.1 --registry=https://registry.npmjs.org
```

如果访问 npm 官方源较慢，可改用 `--registry=https://registry.npmmirror.com`。镜像可能延迟同步。

</details>

<details>
<summary>离线安装与 SHA-256 校验</summary>

在同一目录下载 [dsh-infocus-0.1.1.tgz](https://github.com/HinataYoki/dsh-infocus/releases/download/v0.1.1/dsh-infocus-0.1.1.tgz) 和 [SHA256SUMS.txt](https://github.com/HinataYoki/dsh-infocus/releases/download/v0.1.1/SHA256SUMS.txt)。在下载目录打开 PowerShell 7，按文件名和 SHA-256 校验后安装。

```powershell
$file = (Resolve-Path -LiteralPath .\dsh-infocus-0.1.1.tgz -ErrorAction Stop).Path
$pattern = '^([0-9a-fA-F]{64})  ' + [regex]::Escape([IO.Path]::GetFileName($file)) + '$'
$entry = @(Select-String -LiteralPath .\SHA256SUMS.txt -Pattern $pattern -CaseSensitive -ErrorAction Stop)
if ($entry.Count -ne 1 -or (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash -ne $entry[0].Matches[0].Groups[1].Value) {
    throw '安装包校验失败，请重新下载。'
} else {
    $cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
    & $cli plugin --profile desktop add $file --offline
}
```

</details>

### 从源码打包

<details>
<summary>安装未发布的开发版</summary>

如需试用 0.1.5 候选版，在仓库根目录打开 PowerShell 7，先运行测试，再将本地包放入独立目录。完全退出 Desktop 后执行安装。发布包的 SHA-256 仅用于核对上面的 GitHub Release。

```powershell
npm test
if ($LASTEXITCODE -ne 0) { throw '测试失败，未打包。' }
$dir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ("dsh-infocus-" + [guid]::NewGuid()))
$name = npm pack --silent --pack-destination $dir.FullName
if ($LASTEXITCODE -ne 0) { throw '打包失败，未安装。' }
$file = Join-Path $dir.FullName $name
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop add $file --offline
```

</details>

## 优化流程

PTC（Programmatic Tool Calling）允许模型写一小段程序调用多个工具。例如，模型可以在程序中读取一组配置，算出需要修改的文件并验证结果，最后只展示发生变化的行和失败原因。宿主仍然逐次处理工具权限、审批和取消。

| 阶段 | 交给工具做的事 | 模型需要判断的事 |
| --- | --- | --- |
| 开始任务 | 只精简与已知条目完整匹配的官方 SDK 说明，默认隐藏定时任务和插件管理入口。用固定的短指导说明合批和验收 | 理解目标、修改范围和需要确认的条件 |
| 找到依据 | 批量读文件、提取声明和标题、合并相邻搜索窗口。长搜索优先保留诊断和较少出现的字面命中 | 选择相关文件，判定是否还有具体缺项 |
| 读取与计算 | 复用同一代理内符合条件的读取。对未指定范围的本地文本，在预算内自动续读并核对版本和行号。程序用原值计算 | 判断预览能否支持结论，必要时取指定行或精确统计 |
| 修改与测试 | 核对替换次数，合并补丁，逐行回读，按需运行指定测试。回执区分文本核验、测试失败和执行错误 | 选择修复方案，检查行为与未覆盖的验收项 |
| 交付结果 | 合并可核实的重复预览，保留变动区间、原始错误和可定位的异常。对完整规律日志给出计数及全部例外 | 引用证据作答，遇到冲突、现场变化或明确复核要求时再查 |

### 工具怎么选

在本次验证的 Windows Desktop 环境里，模型调用一个外层 `run_code`，程序内可用 29 个工具。默认保留原有精简说明和开场。可开启 `batchGuidance`，让一段固定的短指导提示模型何时选用四个辅助工具、哪些步骤适合合批。实际工具由宿主和配置决定，不按题目切换。

- **已知文件。** 单文件或指定行用 `read`。已知一组路径时用 `read_files` 并发读取，在程序中从原值计算答案。
- **定位原文。** 先找路径用 `glob`，只需命中行用 `grep`。需要前后文时，`grep_context` 一次搜索并校验相邻行。
- **批量修改。** 一处替换用 `edit`。多个确定的单行替换用 `replace_many`，按标识符边界改名用 `rename_identifier`。多行或结构调整用 `apply_patch`。
- **运行命令。** 按要求直接执行指定命令，检查退出码、标准输出和标准错误。需要统计时，在程序里处理返回值。修改后的指定测试也可以交给写入工具。

**合批以信息齐全为前提。** 一次程序可以读多份配置、计算差异并列出依据。范围和授权明确时，修改工具可在一次调用中核对次数、提交补丁、回读并运行指定测试。遇到歧义、部分写入或证据冲突时，先查清现场。用户明确要求的复查始终保留。

[29 个工具的选择依据、调用示例与限制](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/tool-reference.md#选择工具)

### 结果可信到什么程度

- **原值和预览各有用途。** 程序用原值计算。整文件读取无法安全补齐时会失败，指定 `offset` 或 `limit` 时保留宿主分页语义。大纲、选取的窗口和带省略标记的预览不能证明没有其他命中。
- **核对相邻行。** 前一次搜索仍可见，且本次短读取逐条覆盖并核对了全部命中时，工具可以在原页上标出命中、上一行和下一行。重叠邻行同时标注两处关系，不增加读取。
- **去重只影响展示。** 写入或执行命令会使读取缓存失效。跨程序去重只引用同一轮仍可见的相同完整预览。更换历史、换轮或无法核实时恢复原文。再次索取已省略的预览会重新展示。命令和权限检查照常执行。
- **计数注明范围。** 工具会逐行核实规律日志和连续记录，保留重建规则、所有例外与位置。多段标准输出合在一起时，分别注明日志区间，保留分隔行、诊断和命令尾部。证据放不下则明确标记节选。Node 测试的通过项与独立汇总一致时，才按该格式省略部分通过项名称。
- **写入有回读依据。** 小范围修改预览附原文和行号。次数不符会指出规则、文件、期望和实际次数或下界。提交并核验成功后可展示新行，注明测试前的状态。测试可能再次改动文件。
- **失败要看得见。** 插件会补发程序未展示的测试失败。后台、超时、中断、输出不完整，或 PowerShell 外层返回 0 但有明确的子程序启动失败诊断时，都不会报告测试通过。

## 四个辅助工具

以下函数由模型在本地 `run_code` 中调用。单文件按行读取和简单搜索仍可直接使用官方 `read`、`grep`。

| 工具 | 适用场景 | 关键约束 |
| --- | --- | --- |
| `tools.read_files` | 按输入顺序去重并发读取多个文件，`outline: true` 只取疑似声明和标题 | 一批 1–32 个文件，大纲可能漏项 |
| `tools.grep_context` | 搜索正则，返回带行号的上下文并合并相邻窗口 | 默认前 6 个命中、前后各 2 行，留意 `incomplete` |
| `tools.replace_many` | 跨文件执行一组有序的单行字面替换 | 每项 `count` 默认 1，实际次数必须吻合 |
| `tools.rename_identifier` | 按标识符边界批量改名，可用 `expected_count` 限定总次数 | 文本匹配也会命中注释、字符串及不同作用域的同名符号 |

两种修改工具**默认只预览**。下例假设用户已确认替换范围和测试命令。显式设置 `apply: true` 后，工具才会提交补丁，回读成功后再运行测试。

```js
inspect(await tools.replace_many({
  edits: [
    { path: 'src/limits.js', from: 'limit = 8', to: 'limit = 16' },
    { path: 'test/limits.js', from: 'equal(limit, 8)', to: 'equal(limit, 16)' }
  ],
  apply: true,
  test: 'node --test test/limits.js'
}))
```

`verified` 只确认候选文件的文本行符合预期。`passed` 只说明指定测试命令通过。遇到 `test_failed` 或 `test_error` 时，文件可能已经修改，先查看 `testResult` 和现场。插件不会自动回滚或重放修改。

[工具参数、改名示例、读取预算与回执边界](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/tool-reference.md)

## 实测效果

**先验收任务，双方都通过后再比较 Token 用在了哪里。** [0.1.1 与 0.1.5 候选版的内部八题验收](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-go-release.md)和下方发布前实验均使用 `focus_ptc` 和 OpenCode Go 的 `deepseek-v4.1-flash`、`high`。每个输入每版各跑一次，按批次比较。

| 内部题默认配置 | 验收 | 同段修改和检查 | 模型请求 | 后续未缓存输入 | 输出 | 后续缓存命中率 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0.1.1 | 8/8 | 3/4 | 40 | 28,151 | 12,928 | 92.94% |
| 0.1.5 | 8/8 | 4/4 | 34 | 20,963 | 11,108 | 92.74% |

**两版都通过了四道只读题和四道修改题。** 新版在四道修改题中都把正确修改和指定检查合在同一段程序里，验证成功后追加的程序从 3 段降到 0 段。两版的内层工具调用均为 59 次。合批减少了模型往返，模型仍很少选择高级工具。

后续指标排除每个会话的首个请求。两版系统提示和工具定义相同。输出下降主要来自长日志题，去掉这题后，其余七题的输出从 7,204 增至 8,018 Token。单次对照无法证明普遍提效或通过率提升。

<details>
<summary>发布前实验与合批指导的取舍</summary>

### 合批与证据交付

**0.1.5 保留工具回执改进，合批指导默认关闭。** 最后一组自由选工具的八题，基线 B 与候选 Q 均通过 8/8。Q 的内层调用从 76 次降到 65 次，但请求从 37 增至 39，后续未缓存输入从 26,246 增至 52,739 Token，输出从 10,815 增至 15,938 Token。现有数据不足以说明整体效率或通过率提高。

本轮共 100 个会话、396 次真实请求。B 是上一轮的开发包。G、H、J、Q 分别用八个新输入与 B 对照。J 保留 H 的开场并增强混合输出。L 是未采用的较长引导。版本字母仅在本轮内有效。

| 版本 | 验收 | 模型请求 | 后续未缓存输入 Token | 输出 Token | 后续命中率 |
| --- | --- | ---: | ---: | ---: | ---: |
| B → G | 8/8 → 7/8 | 26 → 26 | 14,159 → 15,100 | 7,398 → 7,900 | 92.77% → 92.39% |
| B → H | 8/8 → 8/8 | 36 → 34 | 20,915 → 21,512 | 11,310 → 11,993 | 93.20% → 92.42% |
| H → J | 2/2 → 2/2 | 16 → 2 | 13,046 → 0 | 9,678 → 498 | 93.53% → — |
| B → J | 8/8 → 6/8 | 21 → 25 | 10,526 → 19,996 | 5,564 → 7,876 | 93.13% → 91.45% |
| J → L | 4/4 → 4/4 | 18 → 18 | 9,270 → 12,880 | 5,320 → 5,954 | 93.55% → 91.38% |
| B → Q | 8/8 → 8/8 | 37 → 39 | 26,246 → 52,739 | 10,815 → 15,938 | 92.08% → 88.41% |

**验收列保留所有失败。** 其余列只比较同组双方均通过的题。后续指首个真实请求之后，命中率按缓存读取量除以后续输入总量计算。各组输入不同，不宜按表格顺序解读为持续进步。

**固定第一段程序能单独检验回执。** H → J 两题都把日志和命令结果合在同一条标准输出里。双方首次缓存读各 17,280 Token。H 还执行了 14 段程序，J 拿到回执就答对了，没有后续请求可算命中率。这个结果只说明该类证据可以一次交付。其他组从第一步起由模型自由选择工具。

**通过率与工具选择要一起看。** B → H 首次修改正确从 3/4 到 4/4，内层调用从 60 降到 43，后续未缓存输入和输出却都增加。B → J 中，J 一题取错相邻行，一题的最终 JSON 无法解析。Q 增加了相邻行标记。最终 JSON 的正确性仍需模型负责。

**在这组实验中，候选 S 只做了离线回放。** 默认开场与 B 一致，启用 `batchGuidance` 时与 Q 一致。固定 Q 的两段程序，逐个打印五个文件对象的回执从 49,578 降至 2,181 字节，四组相邻证据全部保留。另一条带行数的日志回执从 18,599 降至 5,244 字节，同批脚本和数据得以完整展示。字节变化没有回填到线上 Token 统计。

[逐题结果、回执回放、工具选择及分步 Token 用量](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-go-batches.md)

</details>

<details>
<summary>上一轮 29 个工具的说明与回执对照</summary>

### 29 个工具的选择与回执

**这轮验证保留了原有开场和工具说明。** 在最后一组日志核对和跨文件改名中，两版均通过 2/2。首轮输入逐题相同，模型请求合计从 10 次降到 8 次，后续未缓存输入从 8,141 降到 3,553 Token，输出从 5,300 降到 1,974 Token。后续缓存命中率为 91.14% 和 94.18%。少掉的两次请求都来自日志题。每题各跑一次，无法推断整体提效比例或费用变化。

**29 条新说明仅供试用。** 在六题独立验收中，基线通过 6/6，包含新说明和回执改动的候选版通过 5/6。模型抄错了一个相邻行 ID，无法把这次失分单独归因于说明。共同通过的五题各用 22 次请求，候选的后续未缓存输入更多，`sdkHints` 因此默认关闭。

**工具使用集中在少数入口。** 64 个自由选工具的会话共调用 10 种工具，`read` 和 `pwsh` 占 337/476 次。八个需要相邻行的会话都没选 `grep_context`。这一项适合让程序按行号取值。另有 19 种工具在这组任务中没有实际调用记录。

以原开发版 I 为基线，U 是当时选定的默认配置。版本字母与上方实验独立。每组均由模型自行选工具，先后顺序换位。后续指每次会话首个请求之后的全部请求。验收列计入全部题目，其余列只比较双方都通过的题。

| 版本 | 验收 | 模型请求 | 后续未缓存输入 Token | 输出 Token | 后续命中率 |
| --- | --- | ---: | ---: | ---: | ---: |
| I → K | 6/6 → 6/6 | 21 → 22 | 13,636 → 11,270 | 6,478 → 5,916 | 91.50% → 92.56% |
| I → M | 6/6 → 6/6 | 25 → 21 | 14,737 → 10,977 | 7,100 → 5,253 | 92.73% → 92.41% |
| M → N | 4/4 → 4/4 | 19 → 18 | 12,316 → 16,158 | 6,500 → 6,844 | 91.99% → 89.65% |
| I → P | 4/4 → 4/4 | 18 → 14 | 13,565 → 12,031 | 5,453 → 3,599 | 91.06% → 89.10% |
| I → Q | 6/6 → 5/6 | 22 → 22 | 13,799 → 19,190 | 6,284 → 6,058 | 92.59% → 90.30% |
| I → S | 4/4 → 4/4 | 23 → 19 | 14,648 → 13,027 | 7,749 → 6,749 | 93.19% → 92.29% |
| I → U | 2/2 → 2/2 | 10 → 8 | 8,141 → 3,553 | 5,300 → 1,974 | 91.14% → 94.18% |

只缩短说明的 K 少了 820 个首轮 Token，但多一次请求。M 增加按任务选工具的依据。N 又在四个入口加了五句提示，后续未缓存输入增加，未采用。P 和 Q 沿用 M 的说明，分别补齐固定格式事件的邻行和带名称的命令回执。S 恢复原有说明，增加文件尾部总数核对。U 进一步把预览原文移回展示层，保留原有返回结构。

固定模型曾写过的第一段程序，再让模型独立完成两次配送修复。P、Q 均通过，两版各用 5 次模型请求，首次缓存读取相同。Q 的首次未缓存输入从 10,912 降到 3,717 Token，后续未缓存输入从 3,116 增到 3,425 Token。这组只验证回执交付，单独统计。

[逐题分析、29 个工具明细、逐请求用量与反例](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-go-selection.md)

</details>

<details>
<summary>查看早期回执及全局指导实验</summary>

### 工具回执对照

对比开发基线 G 与增加完整差异清单和字段统计的 I。

| 任务与指标 | G | I |
| --- | ---: | ---: |
| 两道修复题通过隐藏验收 | 2/2 | 2/2 |
| 修复 · 模型请求 | 9 | 7 |
| 修复 · 首次取证的输出 Token | 215 | 300 |
| 修复 · 修改与验证的输出 Token | 849 | 1,000 |
| 修复 · 辅助步骤的输出 Token | 799 | 190 |
| 修复 · 最终作答的输出 Token | 572 | 478 |
| 修复 · 首次请求之后的未缓存输入 Token | 5,784 | 4,741 |
| 日志与命令核对 · 正确字段 | 8/8 | 8/8 |
| 核对 · 工具文本字节 | 20,130 | 12,779 |
| 核对 · 模型请求 | 6 | 10 |
| 核对 · 输出 Token | 3,154 | 5,716 |

**修复时，更多输出落在了取证、修改和验证上。** 在配送配置和 npm 包入口两题中，这些回复占全部输出的比例从 43.7% 增至 66.1%。按整次回复分类，包含推理。辅助步骤也可能是必要的阅读和纠错。包入口题没有触发新增的字段统计，两题无法证明普遍提效或通过率提升。

**回执变短后，模型仍可能反复核查。** 在核对题中，I 第 3 次程序执行后已有作答依据，后续 6 次工具调用对应 4,697 个输出 Token，包含解析出错后的恢复工作。应保留用户要求的复核和修改后的回归验证。

### 开场指导对照

随后只调整 `focus_ptc` 的静态指导，工具实现、权限和模型保持一致。候选版更强调在同一段程序中用工具原值计算，已有证据满足要求时直接作答。两组核对各跑一次，两道修复换用新数据。

| 原指导 → 候选指导 | 验收 | 模型请求 | 后续未缓存输入 Token | 输出 Token |
| --- | --- | ---: | ---: | ---: |
| 日志与命令核对 | 各 16/16 个字段 | 12 → 6 | 10,094 → 2,421 | 6,058 → 1,579 |
| 配送与包入口修复 | 各 2/2 题 | 8 → 9 | 5,097 → 6,871 | 1,965 → 2,953 |

**保留原指导。** 核对时，两份证据都已齐全后，额外的工具调用从 6 次降到 0 次。修复时，候选版有一次写错版本字段，随后返工。后续实验因此保留这段全局指导，单独调整工具说明和回执。[开场拆分、逐请求记录与判断依据](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-go-guidance.md)

</details>

**缓存单独核对。** 预设使用静态指导，不追改历史消息来去重。首个请求受缓存冷暖影响，后续未缓存输入还受请求次数、历史变化和服务端复用影响。数据无法直接换算为费用或模型注意力。

[工具回执逐题、逐请求与回放](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-go-receipts.md) · [上下文与缓存机制](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/context-cache-audit.md)

<details>
<summary>查看 0.1.1 发布版的独立八题对照</summary>

每组单次运行。与官方 PTC 相比，InFocus 在 DeepSeek 上通过 5/8，官方 PTC 为 4/8。在 GLM 上分别为 6/8 和 5/8。这组题和开发版实验使用不同的任务和安装包，分开解读。

[六组预设、Deep PTC 独立对照及专项评测](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-high.md) · [400 条逐题记录](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-high.csv) · [早期 max 评测](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-max.md)

</details>

## 使用与配置

以下配置以 0.1.5 候选版为准。0.1.1 不支持 `sharedOutput`、`sdkHints` 和 `batchGuidance`，也不提供逐请求统计。

默认配置仅增强 **InFocus (PTC)**。切回官方 Standard 或 PTC 即可恢复原有行为。选项只接受布尔值。

| 选项 | 默认值 | 作用 |
| --- | --- | --- |
| `compactTools` | `true` | 精简已识别的 SDK 说明。需要完整说明、定时任务或插件管理工具时关闭 |
| `codeTools` | `true` | 在宿主能力允许时注册四个辅助工具，关闭后仍保留读取和输出处理 |
| `outputDenoise` | `true` | 精简可核对的完整回显。关闭后仍保留基础预览、读取补齐和测试回执 |
| `executionCompat` | `true` | 修正少数已知的补丁格式和搜索表达式，仍经宿主授权 |
| `metrics` | `false` | 提供按程序统计的 `infocus/metrics` 和逐请求的 `infocus/request` 事件 |
| `sharedOutput` | `false` | 为其他兼容预设精简回执，需要同时开启 `outputDenoise` |
| `sdkHints` | `false` | 配合 `compactTools` 试用另一套工具说明及结构化预览原文，使用原有分页指导 |
| `batchGuidance` | `false` | 四个辅助工具都启用、`compactTools` 开启且 `sdkHints` 关闭时，试用固定的工具选择与合批指导 |

插件详情页目前没有这些开关。完全退出 Desktop 后，编辑 `%USERPROFILE%\.dsh\profiles\desktop\cordis.patch.yml`，将需要的选项合并到已有条目的 `config`，保存并重启。若没有条目，可按下面的示例加入。

```yaml
- id: dsh-infocus
  config:
    compactTools: false
```

从早期开发版迁移时，请删除旧配置中的 `toolHints`、`runtimeInspect` 和 `fusedTools`。如果降级到 0.1.1，请移除该版本不支持的 `sharedOutput`、`sdkHints` 和 `batchGuidance`，即使值为 `false` 也应删除。

### 跨预设回执

开启 `sharedOutput` 后，仅对其他兼容预设中可核实的当次本地工具结果精简展示。保留原预设的系统提示和工具清单，不追加指导、自动补读或重试。`focus_ptc` 自行处理回执，不叠加该选项。[兼容范围与实测](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/benchmark-go-shared.md)

### 用量统计

开启 `metrics` 后，可订阅事件查看读取复用和模型用量。插件按轮区分首次与后续未缓存输入、缓存读写、输出和推理，以及工具调用、正常停止和其他请求。缺失值保留为空。统计不会写入文件或发送给模型。[事件字段与限制](https://github.com/HinataYoki/dsh-infocus/blob/main/docs/tool-reference.md#统计事件)

## 卸载

切回官方预设，完全退出 Desktop，在 PowerShell 中运行以下命令。

```powershell
$cli = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $cli plugin --profile desktop remove dsh-infocus
```

## 许可

[MIT](LICENSE)
