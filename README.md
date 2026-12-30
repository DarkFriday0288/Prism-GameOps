# 逐浪 GameOps

**本项目由 [Laihiujin/Prism](https://github.com/Laihiujin/Prism) 改造而来。** 在 Prism 的账号管理、素材库和矩阵发布功能上，新增了 Windows 本地游戏素材生成、分发回执和巨量引擎广告联调。上游基线为 [`97c8746`](https://github.com/Laihiujin/Prism/tree/97c87467ab70a500148d7d4344c39a8a79423e0b)。

[安装指南](docs/setup.md) · [使用手册](PRISM.md) · [15 秒示例视频](docs/media/reef-demo.mp4) · [变更清单](docs/prism-changes.md)

![Prism 的游戏投放页。左边是任务队列，中间是珊瑚航线成片，右边是三份本地收件回执和模拟广告数据](docs/media/gameops.png)

## 用一条视频跑通流程

示例「珊瑚航线」用四个镜头讲一个小故事。前三秒问“哪条水道能穿过珊瑚礁？”，接着让小船转弯、收集航标，最后两秒驶入港湾。你也可以把动画换成自己的游戏录屏。

1. **生成成片**。填写四句字幕，选择原创动画或有权使用的录屏。FFmpeg 输出 720 × 1280、30 帧/秒的 MP4，并保留封面、分镜和音乐。
2. **核对分发**。抖音、快手和视频号的本地测试账号各收到一份文件。每份回执包含 SHA-256，便于确认拿到的是同一条成片。
3. **检查投放请求**。巨量引擎 Go SDK 构造视频上传、暂停项目、暂停广告、报表四个请求，由内存中的测试接口响应。示例里的曝光、转化和消耗都是模拟值。
4. **进入 Prism**。将成片导入素材库，复核字幕和封面，再带入矩阵发布页选择账号、设置排期。任务支持取消和回执查询。

> 默认演示全程在本机运行，实际广告费用为零。真实发布、飞书写入和巨量引擎广告管理有独立入口，使用前请核对账号、目标和预算。真实平台需要单独授权，线上效果未经本地测试验证。

## 快速开始

使用 Windows x64、Node.js 24+、Python 3.10+ 和 Go。先阅读 [安装指南](docs/setup.md) 了解工具版本和下载范围。仓库只分发源码和公开样例，第三方依赖、解释器、模型、浏览器和账号数据需在本机准备。

```powershell
git clone https://github.com/DarkFriday0288/Prism-GameOps.git
Set-Location Prism-GameOps
$env:npm_config_cache = Join-Path $PWD '.cache\npm'
npm.cmd ci
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\restore-vendor.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\build-local-sdk.ps1
node cli.mjs demo 0
```

| 想做什么 | 启动方式 | 浏览器入口 |
| --- | --- | --- |
| 先试本地生成、收件与模拟投放 | `start.cmd` | [独立工作台](http://127.0.0.1:17731) |
| 使用素材库、账号与矩阵发布 | 完成 [Prism 环境配置](docs/setup.md) 后运行 `prism.cmd` | [游戏投放](http://127.0.0.1:17733/gameops) |
| 复查集成环境 | `prism-check.cmd` | [自检说明](PRISM.md#自检和停止) |

## 从 Prism 改了哪些地方

| 模块 | 本次改造 |
| --- | --- |
| [游戏投放页](Prism/prism_frontend/src/app/gameops) | 在 Prism 内预览成片、编辑文案、入库、查看回执，接续矩阵任务 |
| [本地队列](lib/queue.mjs) | 批量入队、定时执行、错误重试和收件去重 |
| [素材交接](Prism/prism_backend/fastapi_app/services/gameops.py) | 按工作区和文件摘要去重，重命名后仍能识别同一份素材 |
| [发布队列](Prism/prism_backend/fastapi_app/services/studio_queue.py) | 协调本地任务状态、账号互斥和取消，回执丢失时提示核验 |
| [巨量引擎](ocean/live) | 面向已有小游戏项目，支持先创建暂停广告，单独确认启用、暂停和查询报表 |
| [代理网关](Prism/prism_backend/fastapi_app/services/persona_proxy_gateway.py) | 增加导入时限、停止等待、本地文件导入、端口校验和失败回滚 |
| [Hermes](tools/prism-hermes.py) | 复用 Prism 的对话入口，接入本地千问和只读任务统计工具。渲染、发布和广告操作可独立运行 |

## 批量任务

根目录包含 [batch.example.json](batch.example.json)。复制成 GameOps 根目录下的 `batch.json`，每个对象是一条成片任务。可为不同账号配置不同录屏和文案。在 GameOps 根目录打开 PowerShell，保持工作台运行。

```powershell
node cli.mjs check batch.json
node cli.mjs batch batch.json
node cli.mjs list
```

- `check` 只检查配置，`batch` 把 1 到 100 个任务写入本地队列。完全相同的清单会复用原批次。修改清单再导入时，整批均作为新任务。
- `source` 是 inbox 内的文件名，例如 `"01.mp4"`。省略即生成动画。`variant` 为 0、1 或 2。`lines` 可按顺序指定四条字幕，每条最多 22 个字符。
- `targets` 中的 `platform` 可用 `dy`、`ks`、`sph`，分别对应抖音、快手、微信视频号。账号仅为本地标识。
- `budgetFen` 为整数分，10000 表示模拟日预算 100 元。可选 `scheduled` 支持带时区的时间，如 `2030-02-01T14:00:00+08:00`，或 Unix 毫秒数。到期后才做本地收件与广告联调。
- 命令行独立演示可用 `node cli.mjs demo 0`。索引还可选 1 或 2。它会直接处理任务，和工作台共用队列。

## 复查结果

在已配置的 Windows 环境中，独立工作台 45 项、网关前端 14 项、Prism 后端 245 项及 6 个子测试通过。另检查了 60 个页面的加载情况。浏览器测试使用合成数据，未进行真实账号发帖和广告消耗。具体测试范围见[使用手册](PRISM.md#本地验证范围)。

```powershell
node --no-warnings --test --test-concurrency=1 tests/*.test.mjs
```

请把输入视频放在 `inbox/`。成片、任务状态、账号资料和凭据留在本地。请勿提交 `data/`、`.cache/`、`.env`、代理配置、二维码或登录会话。

## 来源与致谢

Prism 原作者及第三方声明见 [Prism/NOTICE.txt](Prism/NOTICE.txt)，原项目采用 [Apache License 2.0](Prism/LICENSE)。本仓库保留原始声明，并单独记录了 [Prism 源码变更](docs/prism-changes.md)。以下依赖由安装脚本按固定版本获取，各自保留原许可。

| 上游仓库与提交 | 本机执行内容 |
| --- | --- |
| [Game-Ad-Creative-Automation](https://github.com/xiaobao0818/Game-Ad-Creative-Automation/tree/1a03ecb892464fc4f9b9c49b267abbc0b672852c) | 校验源码后提取其 TypeScript 函数 assembleVideoPrompt 组织开场、玩法、结尾。脚本用本地模板，画面与音乐由本项目生成。未调用 Seedance 或其他云端模型。 |
| [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo/tree/f7045ec6bbfebfcc670db2033c3ba238d96e1f58) | 本地仓库在 vendor/mpt-code。通过 Python 标准库读取已校验的原版拼接函数，用 FFmpeg 合成。详见 [混剪说明](docs/mix.md)。 |
| [MatrixMedia](https://github.com/hanliang97/MatrixMedia/tree/8bac64538b2f58e2ceec2a137864844eb199cb0f) | 调用上游发布参数解析代码，每个本地账号保留一份实际 MP4 和 SHA-256 回执。工作台只允许 local。单独的真实桌面端客户端仅用测试接口验证，原版桌面端存储位置需另行处理。详见 [矩阵说明](docs/matrix.md)。 |
| [巨量引擎官方 Go SDK](https://github.com/oceanengine/ad_open_sdk_go/tree/c344b34a9bce5f65dea9490e0e273ddfc4d8a4c8) | 编译本地可执行程序后，使用官方请求与解析代码，内存接收上传、项目、广告和报表请求。详见 [投放说明](docs/ocean.md)。 |
