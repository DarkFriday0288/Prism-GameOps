# 逐浪 GameOps

**逐浪 GameOps 由 [Laihiujin/Prism](https://github.com/Laihiujin/Prism) 改造而来。** 它把游戏录屏剪辑、素材入库、多账号发布和巨量引擎广告管理放在同一个 Windows 工作台里。沿用 Prism 原有的账号系统、素材库和矩阵发布能力，新增了从四句字幕生成短片、按文件内容核对版本、安排分发和追踪广告回执的流程。

[看 15 秒样片](docs/media/reef-demo.mp4) · [安装指南](docs/setup.md) · [工作台手册](PRISM.md) · [改造清单](docs/prism-changes.md) · [Prism 上游版本](https://github.com/Laihiujin/Prism/tree/97c87467ab70a500148d7d4344c39a8a79423e0b)

![珊瑚航线的四个镜头，帆船选择航道、转弯收集航标、找到出口、驶入港湾](docs/media/reef-storyboard.jpg)

*《珊瑚航线》成片截帧。运行 `node cli.mjs demo 2` 可以在本机生成同一模板的短片。*

[快速开始](#quickstart) · [批量制作](#batch) · [矩阵发布](#publish) · [广告管理](#ocean) · [系统架构](#architecture) · [故障排查](#troubleshooting)

## 先选一条使用路径

| 你手上有什么 | 从哪里开始 | 最后能拿到什么 |
| --- | --- | --- |
| 一段游戏录屏，想快速出片 | 将录屏放进 `inbox/`，打开「新建任务」 | 竖屏 MP4、默认封面、分镜脚本和文件摘要 |
| 一个玩法，想比较两个开头 | 在批次清单中保留相同模板和后三句，改第一句 | 两条可以并排审阅、分别入库的成片 |
| 一条定稿，准备发到多个账号 | 将成片导入 Prism，再点「用此视频进入矩阵发布」 | 每个账号的任务编号、排期和执行状态 |
| 一个已授权的小游戏广告项目 | 打开「广告管理」，核对广告主、项目和日预算 | 暂停状态的广告、操作回执和单条广告报表 |
| 一条已投放的广告，原视频已移走 | 从「游戏投放」顶部进入「广告回执」 | 查历史、核对平台编号、查看报表或暂停广告 |

> **两个入口的操作范围不同。** 独立工作台会在本机制作视频、保存分发副本并检查广告请求，不会发布作品或扣费。进入 Prism 后，选择已授权账号提交作品、写入飞书和启用广告都需要单独操作。启用广告可能产生费用。

<a id="quickstart"></a>

## 1. 在本机生成第一条视频

### 准备环境

轻量版需要 Windows x64、Git、Node.js 24 以上、Python 3.10 以上和 Go 1.21 以上。首次安装需联网获取依赖。独立出片无需平台登录、GPU 或模型密钥。完整环境的安装顺序、缓存目录和可选组件见 [Windows 安装指南](docs/setup.md)。

```powershell
git clone https://github.com/DarkFriday0288/Prism-GameOps.git
Set-Location Prism-GameOps
$env:npm_config_cache = Join-Path $PWD '.cache\npm'
$env:GAMEOPS_PYTHON = (Get-Command python.exe).Source
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\restore-vendor.ps1
npm.cmd ci
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\build-local-sdk.ps1
node cli.mjs demo 2
```

每一步成功后再继续。若 Windows 仅提供应用商店的 Python 快捷方式，先将 `GAMEOPS_PYTHON` 指向可用的解释器。脚本会按固定提交拉取四个依赖的必要文件，并校验内容。已有依赖可用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\restore-vendor.ps1 -CheckOnly` 离线复查。

### 选择模板或录屏

| 命令 | 模板 | 开场问题 | 画面重点 |
| --- | --- | --- | --- |
| `node cli.mjs demo 0` | 海上补给 | 一艘小船，能撑多久？ | 收集木箱、装满货舱 |
| `node cli.mjs demo 1` | 暮色领航 | 天黑前，能找到港口吗？ | 追踪星光、辨认灯塔 |
| `node cli.mjs demo 2` | 珊瑚航线 | 哪条水道能穿过珊瑚礁？ | 选择路线、收集航标 |

要使用自己的录屏，将有权使用的 MP4、MOV、MKV 或 WebM 放在 `inbox/` 顶层。视频至少需要 15 秒。工作台取开头 15 秒，等比缩放并居中补边，叠加四段字幕，原音会替换为本机合成的配乐。建议先裁掉登录页、等待画面和无关菜单。

### 查看输出

命令完成后会打印成片路径。每次生成都有独立任务目录，可以把它当作一次审稿需要的全部材料。

```text
data/runs/
├── jobs.sqlite                  本地任务队列、执行状态与批次索引
└── <任务编号>/
    ├── story.json               分镜、字幕、时间段与创意说明
    ├── clip-0.mp4 … clip-3.mp4  四段镜头
    ├── silent.mp4               合并四个镜头后的无声中间文件
    ├── video.mp4                720 × 1280，30 帧/秒，15 秒
    ├── poster.jpg               第 1.4 秒的 360 × 640 封面
    ├── media.json               媒体参数和文件摘要
    ├── matrix/                  按目标保存的视频副本与收件记录
    ├── ocean/                   广告请求和响应的校验记录
    └── result.json              成功完成后的汇总与阶段历史
```

先打开 `video.mp4` 看字幕有没有挡住角色或操作按钮，再看 `poster.jpg` 能否清楚交代玩法。如果只想调整封面，入库后可以在封面工坊重新取帧，不需要重新渲染视频。

## 2. 把一个玩法拆成四段

「珊瑚航线」把最需要观众理解的动作放在中间十秒。下面的帧数可以直接和分镜记录核对。

| 时间 | 帧数 | 画面任务 | 字幕 |
| --- | ---: | --- | --- |
| 0–3 秒 | 90 | 先展示岔路，留出选择时间 | 哪条水道能穿过珊瑚礁？ |
| 3–8 秒 | 150 | 转弯并连续收集三个航标 | 小心，向左转！ |
| 8–13 秒 | 150 | 展示收集结果和出口 | 航标收齐，找到出口 |
| 13–15 秒 | 60 | 驶向港湾，收束画面 | 新航线，等你发现 |

动画和音轨共用收集时刻。第 3.65、5.52 和 7.36 秒，画面更新收集进度，音轨加入提示音。可以对照 [动画绘制](lib/art.mjs)、[音视频合成](lib/render.mjs) 和 [分镜模板](lib/creative.mjs) 修改节奏。

**要比较两个开场**，保留相同画面和后三句字幕，把第一句分别写成“哪条水道能穿过珊瑚礁？”和“能一次拿满三颗星吗？”。用不同标题保留两版。回看前 3 秒，分别检查观众能否看清岔路和星星，再决定哪一版进入素材库。

<a id="batch"></a>

## 3. 用 JSON 批量出片

将下方内容保存为仓库根目录的 `batch.json`，编码选 UTF-8。它定义一条成片和两个本地收件目标。也可从 [batch.example.json](batch.example.json) 开始，该文件包含三个任务、四份收件。

```json
[
  {
    "title": "珊瑚航线 · 路线选择",
    "variant": 2,
    "lines": [
      "哪条水道能穿过珊瑚礁？",
      "小心，向左转！",
      "航标收齐，找到出口",
      "新航线，等你发现"
    ],
    "targets": [
      { "platform": "dy", "account": "玩法组" },
      { "platform": "ks", "account": "航海栏目" }
    ],
    "budgetFen": 10000
  }
]
```

```powershell
node cli.mjs check batch.json
.\start.cmd
node cli.mjs batch batch.json
node cli.mjs list
```

`check` 只检查输入，`batch` 将清单放入本机队列，独立工作台负责执行，`list` 查看最近 100 条任务。保持工作台服务运行即可，浏览器页面可以关闭。

| 字段 | 约束与用途 |
| --- | --- |
| `title` | 必填，1–30 个字符。建议带上玩法和版本名 |
| `variant` | 模板编号 0、1 或 2，省略时使用 0 |
| `source` | 可选，填 `inbox/` 内的文件名，例如 `round-07.mp4`。不填时生成动画 |
| `lines` | 可选，填写时必须正好四句，每句 1–22 个字符 |
| `targets` | 1–12 个目标。`dy`、`ks`、`sph` 对应抖音、快手、微信视频号。同一平台和名称的组合不可重复 |
| `account` | 1–30 个字符的本地收件标识。不要在此填写密码、Cookie 或令牌 |
| `budgetFen` | 必填整数，单位为分，范围 1–100000000。`10000` 即 100 元，仅用于本机请求校验，不会修改平台预算 |
| `scheduled` | 可选，支持带时区的日期字符串或 Unix 毫秒值。先生成成片，到时再执行本地分发 |

**批次按整份清单去重。** 文件最大 256 KiB，每批 1–100 条任务。系统先校验全部条目，再用 SQLite 事务写入。重复提交规范化后相同的清单，会返回原有的任务编号。若只想重做第 2 条，请单独导出这一条。直接修改原清单再提交，会把其他条目一起放入新批次。

<a id="publish"></a>

## 4. 从成片进入 Prism

完成 [Prism 主环境配置](docs/setup.md) 后运行 `prism.cmd`，打开 [游戏投放](http://127.0.0.1:17733/gameops)。以下步骤从已完成的一条任务开始。

1. **先审片。** 核对字幕、封面、时长和配乐。录屏里如果有聊天记录或账号资料，请先处理原片并重新生成。
2. **入库。** 点「导入 Prism 素材库」，在[视频素材](http://127.0.0.1:17733/materials/videos)中确认分组、文件名和封面。需要改封面时，可重新取帧、排版并设为主封面。语音转写需要[独立识别环境](Prism/prism_backend/STUDIO_MEDIA.md)。
3. **交给运营。** 回到成片，点「用此视频进入矩阵发布」。在同一标签页核对自动载入的素材、标题和话题。若尚未定稿，点「存为本地草稿」，以后从[投放计划](http://127.0.0.1:17733/campaigns#matrix-drafts)载入。
4. **提交。** 从[账号管理](http://127.0.0.1:17733/account)完成目标账号授权，选择发布方式和时间。「提交所选任务」会列出平台、账号、视频和时间。逐条核对后再确认。

### 改过文件名，还能找回原来那一版吗？

系统用两种标识跟踪成片。**素材编号**定位当前工作区中的记录，**SHA-256** 用来判断视频内容是否改变。

| 发生的变化 | 系统动作 | 建议操作 |
| --- | --- | --- |
| 同一条视频再次入库 | 用内容摘要和字节数查找已有素材 | 核对已有编号，保留编辑过的名称和备注 |
| 文件改过名 | 按 4 MiB 读取视频分段，重新计算完整摘要 | 大文件需要一点时间，等校验完成再提交 |
| 内容被同大小的新文件覆盖 | 发布进程在上传前核对已登记的摘要，发现不一致就停止 | 把新版本作为新素材入库，重新审阅 |
| 编号不存在或视频已不可用 | 矩阵页停止载入，避免沿用旧素材 | 回到原工作区检查入库状态和文件 |

### 先分清草稿、排期和发布

矩阵页面提供抖音、快手、小红书、B 站、微信视频号和 X 等渠道。每个平台的授权、稿件类型和定时能力不同，以当前账号可选项为准。X 另需 [xurl 和 OAuth 授权](PRISM.md#x-账号)。

| 方式 | 保存在哪里 | 适合什么情况 |
| --- | --- | --- |
| 本地草稿 | Prism 投放计划 | 继续改标题、换账号、排时间，不提交到平台 |
| 平台草稿 | 支持该功能的创作者中心 | 交给账号运营者做最后审核 |
| 定时发布 | 本机队列或目标平台 | 内容已定稿，按时间安排提交 |
| 立即发布 | 提交后由工作进程执行 | 已完成账号和内容复核，准备送审 |

平台草稿或预览不能同时选择定时发布。多账号可以错开开始时间，也可以让各账号同时处理第一条视频，再按间隔处理后续视频。X 的定时视频依赖本机到点提交，期间请保持工作台运行。平台已经受理的预约需在平台端检查或取消。

### 提交超时，怎么避免重复发片

发布服务会先在 SQLite 登记任务编号，再交给 Redis 和 Celery。页面收到的是哪一步的回执，决定了下一步应该做什么。

| 看到的状态 | 可以确认什么 | 下一步 |
| --- | --- | --- |
| `local_received` | 本机已核对视频副本和摘要 | 准备对外发布时，进入 Prism 选择已授权账号 |
| 投递未确认 | 已有任务编号，队列是否接收还需核对 | 按原编号查历史，先别重复提交 |
| 等待执行 | 工作进程尚未开始处理 | 可以申请取消，刷新查看最终结果 |
| 执行中 | 工作进程已取得执行权 | 等待回执，必要时核对创作者中心 |
| 任务已结束 | 本次执行已有结果 | 根据回执核对作品、草稿、预约或审核状态 |

执行和取消竞争同一个 Redis 键。任务已经启动时，取消请求会返回冲突。关闭浏览器不会撤回已经提交的任务。

<a id="ocean"></a>

## 5. 通过巨量引擎管理小游戏广告

线上入口面向已有的抖音或微信小游戏项目。准备好有对应权限的广告主 ID、项目 ID 和本次访问令牌。项目需要能核对日预算与开关状态。请按页面要求补充小游戏 App ID、抖音号 ID 或封面 ID。

1. **核对投放对象。** 在成片下方打开「广告管理」，点「核对项目与广告状态」。确认账号、项目名、日预算和项目开关。多条广告可能共用一个项目预算。
2. **创建暂停广告。** 确认视频使用权，核对素材声明，点击「上传并创建暂停广告」。连接器会按 AI 生成素材标记上传视频，创建后回查广告状态。若标记不符合素材情况，请先停止提交并核对平台要求。
3. **单独启用。** 重新核对项目，勾选确认并输入完整广告编号。确认凭证仅可使用一次，5 分钟后过期。项目状态、预算或成片发生变化时，需要重新核对。
4. **查报表或暂停。** 「今日报表」按北京时间的自然日和单条广告编号查询消耗、展现、点击及转化。没有返回记录时显示“暂无数据”。要停投，请执行暂停并核实平台状态。

> **启用前请确认预算和出价。** 工作台沿用平台项目已有设置。关闭工作台或电脑不会停止在线广告。若本机服务不可用，请直接登录巨量引擎处理。

**找不到成片时如何停投？** 打开「游戏投放」顶部的「广告回执」，使用原广告主、项目和本次令牌核对身份。每页可查 20 条历史记录。即使成片丢失或内容改变，仍可查询报表、暂停广告和恢复回执。再次启用前需要恢复正确成片。

**创建时断线怎么办？** 先检查平台是否已生成广告。若已有编号，从「广告回执」核对视频归属并恢复关联。重复创建可能留下多条广告。工作区内的 `db/ocean-receipts.sqlite` 保存关联和操作记录，请保留该文件。

## 6. 文案、报表和网关

### Hermes 和本机千问

Prism 原有的 Hermes 会话窗口保留上下文，适合反复修改同一个开场。工作台中的「本机 AI 改写」可以生成另一版标题和字幕，「还原上版」可以撤回。以下提示可以直接放入 [Hermes](http://127.0.0.1:17733/ai-agent)。

> 画面是小船穿过珊瑚礁，途中收集三个航标。写四句竖屏字幕，依次用于开场提问、转向提示、收集结果、结尾邀请。每句最多 12 个字，不要出现画面中没有的奖励。

助手可以通过 `gameops_state` 只读查询任务数量。账号操作、发布与广告启停由各自的服务处理。未配置模型时，仍可用模板和手写字幕制作视频。

### 飞书协作

在[飞书协同推送](http://127.0.0.1:17733/feishu-sync)选择作品、日报、账号或舆情。可以先导出 CSV 审阅。要写入飞书，请使用有编辑权限的多维表格或电子表格直链，预览字段和行数后再确认。每次写入会新建一张表。部分写入或响应超时后，先检查目标文档。

### 代理网关

[代理网关](http://127.0.0.1:17733/persona-proxy)支持公网 HTTPS 订阅和本地 YAML、TXT 文件，最多 100 个节点、4 MiB。每个节点从 8001 起分配本机端口。导入前会检查 TCP 和 UDP 是否都能绑定，生效后再核对网关进程持有的监听与 SOCKS5 握手。订阅地址可能包含访问凭据，请勿上传到仓库。

下载较慢时可以停止等待，刷新状态后改用本地文件。页面最长等待 30 秒。若提示端口冲突，先核对占用端口的程序。监听数只能说明本机接入状态，节点外网可达性还需要单独检查。

<a id="architecture"></a>

## 7. 系统如何协作

```mermaid
flowchart TD
  A["自有录屏 / 动画模板"] --> B["GameOps 本地队列"]
  B --> C["四段分镜 · FFmpeg · 音轨"]
  C --> D["成片、封面、SHA-256"]
  D --> E["本机收件与 SDK 请求检查"]
  D -->|"确认入库"| F["Prism 工作区素材库"]
  F --> G["矩阵编辑与草稿"]
  G -->|"选定账号并确认"| H["SQLite 登记 → Redis / Celery"]
  H --> I["平台任务与作品回执"]
  D -->|"核对广告主和已有项目"| J["巨量引擎 · 暂停广告"]
  J -->|"单独确认"| K["启用、暂停与报表"]
```

**为什么需要两条队列？** 本机制作任务以成片为单位，一次渲染可以对应多个收件目标。平台发布任务要区分账号、平台和素材，允许某个账号的任务单独取消或等待授权。这两类进度分开记录，便于在不重新剪辑的情况下处理某个账号的发布问题。

| 模块 | 核心实现 | 适合从哪段代码开始 |
| --- | --- | --- |
| 素材生成 | Node.js、Canvas、FFmpeg、Python | [镜头和配乐](lib/render.mjs) · [视频拼接](lib/mix.mjs) |
| 本机任务 | SQLite、批次摘要、定时分发 | [清单事务](lib/batch.mjs) · [任务状态](lib/queue.mjs) |
| Prism 工作台 | Next.js、React、FastAPI | [游戏投放页](Prism/prism_frontend/src/app/gameops) · [接口](Prism/prism_backend/fastapi_app/api/v1/gameops.py) |
| 素材交接 | 工作区隔离、摘要索引、视频分段读取 | [入库服务](Prism/prism_backend/fastapi_app/services/gameops.py) · [矩阵页校验](Prism/prism_frontend/src/app/publish/matrix/gameops-video.ts) |
| 预约与取消 | Redis、Celery、SQLite | [队列登记](Prism/prism_backend/fastapi_app/services/studio_queue.py) · [执行前校验](Prism/prism_backend/myUtils/batch_publish_service.py) |
| 广告管理 | Go SDK、独立连接器、回执数据库 | [操作面板](Prism/prism_frontend/src/app/gameops/ocean-panel.tsx) · [回执服务](Prism/prism_backend/fastapi_app/services/studio_ocean.py) · [Go 代码](ocean/live) |
| 协作和诊断 | 飞书表格、本地模型、服务健康检查 | [飞书写入](Prism/prism_backend/fastapi_app/services/studio_feishu_sync.py) · [Hermes](tools/prism-hermes.py) · [服务状态](Prism/prism_backend/fastapi_app/services/studio_health.py) |

### 启动、检查和停止

| 操作 | 命令或入口 |
| --- | --- |
| 只运行本机制作队列 | `start.cmd`，浏览器打开 [127.0.0.1:17731](http://127.0.0.1:17731/) |
| 启动完整工作台 | `prism.cmd`，浏览器打开 [127.0.0.1:17733/gameops](http://127.0.0.1:17733/gameops) |
| 检查组件 | 游戏投放页右上方的服务状态按钮，查看各组件是否就绪 |
| 运行完整自检 | 准备好可选组件后执行 `prism-check.cmd`，详见[自检和停止](PRISM.md#自检和停止) |
| 停止本机服务 | 先核对排期和执行中的任务，运行 `prism-stop.cmd`，再用 `stop.cmd` 停止独立制作队列 |

<a id="troubleshooting"></a>

## 8. 故障排查与复查命令

| 现象 | 先检查什么 | 如何继续 |
| --- | --- | --- |
| 找不到录屏 | 是否在 `inbox/` 顶层、格式是否支持、时长是否足够 | 刷新来源列表，确认文件名包含扩展名 |
| 清单导入成功但没有开始制作 | `batch` 只负责入队 | 启动 `start.cmd`，用 `node cli.mjs list` 查进度 |
| 生成完成后一直等待 | 是否设置了未来的 `scheduled`，时区是否正确 | 如时间无误，保持本机工作台运行 |
| 成片缺失或校验失败 | 原录屏是否变化，是否已有收件或广告记录 | 未交付且满足重建条件时可点「重试」，旧输出会保留。已有记录时请恢复原片或新建任务 |
| 扫码页无法取得二维码 | 查看登录服务 17734 和项目浏览器状态 | 重新运行 `prism.cmd` 补启动缺失服务，再重新取码 |
| 聊天面板打开但没有回复 | 核对面板 9119 和本机模型 17735 的状态 | 在[运行设置](http://127.0.0.1:17733/ai-agent/settings)检查模型，空闲后首条消息需等待加载 |
| 广告创建没有返回编号 | 创建操作可能已经被平台受理 | 核对平台项目和视频，使用「广告回执」恢复关联 |

以下命令分别检查依赖、清单、制作任务和广告组件。完整的环境要求和分层检查见 [安装指南](docs/setup.md)。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\restore-vendor.ps1 -CheckOnly
node cli.mjs check batch.example.json
node --no-warnings --test --test-concurrency=1 tests/*.test.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\build-local-sdk.ps1 -RunTests -VerifyOnly
```

**保管工作区。** 备份时请先停止相关服务，再妥善保存 `data/runs/`、`data/prism/runtime/` 和原始录屏。不要把登录会话、订阅地址、二维码、广告令牌、飞书密钥、`data/`、`.cache/` 或 `.env` 提交到公开仓库。工作台按本机访问设计，请勿直接暴露到公网。

## 来源与致谢

Prism 原作者及第三方声明见 [Prism/NOTICE.txt](Prism/NOTICE.txt)，原项目采用 [Apache License 2.0](Prism/LICENSE)。本仓库保留原始声明，并单独记录了 [Prism 源码变更](docs/prism-changes.md)。以下依赖由安装脚本按固定版本获取，各自保留原许可。

| 上游仓库与提交 | 本机执行内容 |
| --- | --- |
| [Game-Ad-Creative-Automation](https://github.com/xiaobao0818/Game-Ad-Creative-Automation/tree/1a03ecb892464fc4f9b9c49b267abbc0b672852c) | 用 `assembleVideoPrompt` 组织开场、玩法和结尾，对照 [分镜代码](lib/creative.mjs) 阅读。 |
| [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo/tree/f7045ec6bbfebfcc670db2033c3ba238d96e1f58) | 本地仓库在 vendor/mpt-code。通过 Python 标准库读取已校验的原版拼接函数，用 FFmpeg 合成。详见 [混剪说明](docs/mix.md)。 |
| [MatrixMedia](https://github.com/hanliang97/MatrixMedia/tree/8bac64538b2f58e2ceec2a137864844eb199cb0f) | 复用发布参数解析和平台规则。独立工作台会保留文件副本和 SHA-256 回执，详见[矩阵接入](docs/matrix.md)。 |
| [巨量引擎官方 Go SDK](https://github.com/oceanengine/ad_open_sdk_go/tree/c344b34a9bce5f65dea9490e0e273ddfc4d8a4c8) | 编译两个独立程序，分别用于[本机请求校验](docs/ocean.md)和[已授权的小游戏项目管理](ocean/live)。 |

更多组件来源与分发范围见 [NOTICE.md](NOTICE.md)。
