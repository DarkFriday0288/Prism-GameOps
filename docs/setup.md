# 从干净仓库运行 Prism GameOps

本指南面向 **Windows x64**。初次安装需要联网获取依赖。最短路径是先跑通一条 15 秒本机成片，再按需增加素材库、任务队列和本地模型。全程无需提供个人账号、平台令牌或订阅链接。

| 想看到的结果 | 完成哪些步骤 | 入口 |
| --- | --- | --- |
| 生成成片、核对三份本机收件和四步 SDK 请求 | 第 1、2 节 | [GameOps](http://127.0.0.1:17731/) |
| 在 Prism 中创建任务、入库、核验重复导入 | 继续第 3 节 | [游戏投放工作台](http://127.0.0.1:17733/gameops) |
| 使用原生任务队列、网关、Persona、Hermes 或转录 | 按需准备第 4 节，再重启 | [工作台运行检查](http://127.0.0.1:17733/gameops) |

**首次运行只需本机环境。** `demo`、`batch` 和 17731 队列只在本机保存视频、检查收件和校验广告请求，不会发布作品、发起广告投放或写入飞书。需要对外操作时，在 Prism 的独立入口完成授权并核对目标。

## 1. 准备 Windows 和工作目录

安装 [Git for Windows](https://git-scm.com/download/win)、[Node.js](https://nodejs.org/en/download) x64（含 npm）、[Python](https://www.python.org/downloads/windows/) x64 和 [Go](https://go.dev/dl/) Windows amd64。推荐 Node 26 和 Python 3.11。根项目要求 Node 24 以上，拼接程序只用 Python 3.10 以上的标准库。若要安装 Hermes，使用 Python 3.11 至 3.13，并优先使用 Node 26。Go 模块要求 Go 1.21 以上，参考构建环境使用 Go 1.27.5。

在准备存放工程的磁盘新开一个 PowerShell 窗口，选择简短、可写的普通目录。以下命令都从**新仓库根目录**运行。已经解压源码的用户直接进入含 `package.json`、`prism.ps1` 和 `Prism` 的目录。

```powershell
git clone https://github.com/DarkFriday0288/Prism-GameOps.git
Set-Location -LiteralPath .\Prism-GameOps
node.exe --version
npm.cmd --version
python.exe --version
go.exe version
```

如果有多个 Python，可用 `py -3.11 -c "import sys; print(sys.executable)"` 查找解释器。确认 `python.exe --version` 正确后运行下列代码。它只调整**当前窗口**，不会修改系统环境变量。使用用户目录中安装的 Python 时，先定位解释器，再重定向缓存。

```powershell
$root = (Get-Location).Path
$env:GAMEOPS_PYTHON = (& python.exe -c "import sys; print(sys.executable)").Trim()
$cache = Join-Path $root '.cache'
$env:TEMP = $env:TMP = $env:TMPDIR = Join-Path $cache 'tmp'
$env:HOME = $env:USERPROFILE = Join-Path $cache 'home'
$env:APPDATA = Join-Path $env:HOME 'AppData\Roaming'
$env:LOCALAPPDATA = Join-Path $env:HOME 'AppData\Local'
$env:XDG_CACHE_HOME = $cache
$env:PIP_CACHE_DIR = Join-Path $cache 'pip'
$env:UV_CACHE_DIR = Join-Path $cache 'uv'
$env:npm_config_cache = Join-Path $cache 'npm'
$env:NODE_COMPILE_CACHE = Join-Path $cache 'node'
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $cache 'browsers'
$env:HF_HOME = Join-Path $cache 'hf'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONNOUSERSITE = '1'
$env:PYTHONUTF8 = '1'
$env:NEXT_TELEMETRY_DISABLED = '1'
foreach ($path in $env:TEMP,$env:HOME,$env:APPDATA,$env:LOCALAPPDATA,$env:XDG_CACHE_HOME) {
    New-Item -ItemType Directory -Path $path -Force | Out-Null
}
```

如果使用 `py` 选择 Python，请把第二行替换为 `$env:GAMEOPS_PYTHON = (& py -3.11 -c "import sys; print(sys.executable)").Trim()`。在另一个窗口继续操作时要重新设置这些变量。也可以把 Go 官方 ZIP 的 `go` 文件夹解压到 `tools\go`，使 `tools\go\bin\go.exe` 存在。此时可以跳过上面的系统 Go 版本检查。

## 2. 先跑通轻量版 GameOps

### 2.1 还原上游源码并安装 Node 依赖

公开仓库包含本地适配代码。下列四个上游项目放在 `vendor` 下，由还原脚本单独准备。直接执行 `git submodule update` 无法替代这一步。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\restore-vendor.ps1 -Python $env:GAMEOPS_PYTHON
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\restore-vendor.ps1 -CheckOnly -Python $env:GAMEOPS_PYTHON
npm.cmd ci --no-audit --no-fund
```

每步结束后确认 `$LASTEXITCODE` 为 0。还原脚本通过 HTTPS 匿名访问 `raw.githubusercontent.com` 和 `codeload.github.com`，必要时尝试 `api.github.com`。支持系统代理、`HTTPS_PROXY` 和 `NO_PROXY`，请勿在代理 URL 中写入账号密码。脚本只补齐缺失目录，不会覆盖已有版本。`-CheckOnly` 仅做离线检查。npm 依赖中已包含 Windows x64 的 FFmpeg 4.1.0、FFprobe 5.1.0 包和画布原生模块。保留可选依赖，否则画布可能无法加载。使用带中文字体的 Windows 环境，视频字幕优先使用微软雅黑。

| 目录 | 固定上游版本 | 需要的代码 |
| --- | --- | --- |
| `vendor/Game-Ad-Creative-Automation` | [xiaobao0818 · 1a03ecb](https://github.com/xiaobao0818/Game-Ad-Creative-Automation/tree/1a03ecb892464fc4f9b9c49b267abbc0b672852c) | `server/src/agents/video-generator.ts` 中的提示词组装函数 |
| `vendor/mpt-code` | [harry0703/MoneyPrinterTurbo · f7045ec](https://github.com/harry0703/MoneyPrinterTurbo/tree/f7045ec6bbfebfcc670db2033c3ba238d96e1f58) | `app/services/video.py` 的 FFmpeg 拼接流程 |
| `vendor/MatrixMedia` | [hanliang97 · 8bac645](https://github.com/hanliang97/MatrixMedia/tree/8bac64538b2f58e2ceec2a137864844eb199cb0f) | 参数与账号校验相关的 JS、CJS 及上游 `package.json` |
| `vendor/ad_open_sdk_go` | [oceanengine · c344b34](https://github.com/oceanengine/ad_open_sdk_go/tree/c344b34a9bce5f65dea9490e0e273ddfc4d8a4c8) | 官方 Go SDK，`ocean/go.mod` 通过相对路径引用 |

如需手工还原，在对应目录放入表中链接指向的完整提交，并确保解压后没有多套一层目录。保留原始文件及各自的许可证，随后运行 `-CheckOnly`。不需要单独启动 MoneyPrinterTurbo、MatrixMedia 桌面端、云端生成服务或 Docker。

### 2.2 离线编译广告组件

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\build-local-sdk.ps1 -RunTests
```

脚本优先寻找 `tools\go\bin\go.exe`，其次使用 PATH 上的 `go.exe`。可加 `-GoExecutable` 指定另一个 Go 可执行文件。脚本禁止 Go 联网下载依赖，在 `.cache\sdk` 中编译，成功后将两个程序复制至 `ocean`。已有同名程序会更新，请先确认没有任务在运行。只检查编译时加 `-VerifyOnly`，两个结果留在 `.cache\sdk\bin`。

- `ocean/ocean-local.exe` 在本机检查广告请求和回执，不连接广告平台。
- `ocean/ocean-connect.exe` 供 Prism 中单独确认的线上操作使用。构建及 `-RunTests` 不会投放广告。

### 2.3 跑第一条成片

```powershell
node.exe cli.mjs demo 2
node.exe cli.mjs list
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 -Headless
```

第一条命令生成 README 中的《珊瑚航线》。把末尾数字换成 `0` 或 `1`，可分别生成《海上补给》和《暮色领航》。看到“本地收件 3 份”后，打开命令输出的 `video.mp4`，或访问 [127.0.0.1:17731](http://127.0.0.1:17731/)。`data/runs/<任务 ID>/` 中还应有 `poster.jpg`、`story.json`、`media.json` 和 `result.json`。

要换成自己的素材，把有权使用、至少 15 秒的 MP4、MOV、MKV 或 WebM 录屏放入根目录下的 `inbox`，刷新页面后选择该文件。录屏模板使用开头 15 秒，分成 3、5、5、2 秒四段，换为合成配乐。成片是 720 × 1280、30 帧/秒的 H.264 视频，含 AAC 音轨。

批量任务以仓库中的 `batch.example.json` 为样本。先校验，再决定是否入队。清单须放在工程根目录，保存为 UTF-8。相同内容再次提交会复用已有批次。

```powershell
node.exe cli.mjs check batch.example.json
node.exe cli.mjs batch batch.example.json
node.exe cli.mjs list
```

批量命令只入队，后台工作台负责生成和定时分发。队列、清单和 CLI 共享同一个任务库，演示最好在刚安装的空白目录执行。

## 3. 增加 Prism 工作台和素材库

本仓库的 `Prism/` 已包含基于 [Laihiujin/Prism · 97c8746](https://github.com/Laihiujin/Prism/tree/97c87467ab70a500148d7d4344c39a8a79423e0b) 的本地改动。直接使用仓库中的版本，重新克隆上游覆盖这里会丢失项目接口。Prism 主程序与 Persona 已随源码提供。Hermes 等独立组件的版本记录在 [components.json](../Prism/scripts/runtime/components.json)。

### 3.1 准备主环境

先确认第 2 节演示成功。另需在本机安装 [Chrome](https://www.google.com/chrome/) 的 Windows x64 系统版本。启动器从 `%ProgramFiles%\Google\Chrome\Application` 复制 Chrome **程序**和对应版本目录到项目的 `data/prism/runtime/components/browsers/local/versions`。它使用独立浏览器环境。只有用户级安装或安装了其他浏览器时，请先核对可执行文件位置。

```powershell
Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe')
& $env:GAMEOPS_PYTHON -m venv .cache\prism-venv
$prismPython = Join-Path $root '.cache\prism-venv\Scripts\python.exe'
& $prismPython -m pip install --upgrade pip
& $prismPython -m pip install -r .\Prism\requirements.txt pytest pytest-asyncio
& $prismPython -m pip check
npm.cmd --prefix .\Prism\prism_frontend ci --legacy-peer-deps --no-audit --no-fund
```

浏览器路径检查应返回 `True`，依赖检查应通过。本地适配使用独立的 Python 3.11 环境，主依赖清单中包含 FastAPI、Celery、Playwright 和 Patchright。前端使用自己的锁文件，锁定 Next.js 16.0.10 与 React 19.2.0。后端自带的 `prism_backend/douyin_tiktok_api` 和空白配置样例需要保留，启动器会按需准备文件，不要求运行单独的 v5 服务。

### 3.2 启动并验收入库

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\prism.ps1 -Build -Headless
Invoke-RestMethod -Uri 'http://127.0.0.1:17733/api/v1/gameops/runtime'
```

首次 Next.js 构建需要一些时间。主界面位于 [127.0.0.1:17733/gameops](http://127.0.0.1:17733/gameops)。`-Headless` 只是不自动打开页面。没有安装可选组件时，部分运行检查会显示未就绪，启动脚本可能给出相应警告。先关注 `render`、`login` 和页面上的任务列表。此时不需要使用 `-Check`。

1. 选择第 2 节生成的成片，核对视频和本地回执。
2. 点击「导入 Prism 素材库」，记下返回的素材编号。
3. 再次导入，确认仍是同一编号，且没有新增副本。在 [视频素材库](http://127.0.0.1:17733/materials/videos) 中预览。
4. 如果要检查发布衔接，可用「用此视频进入矩阵发布」查看已选素材。到这里即可，勿提交真实发布。

启动器负责启动 17731 上的本地引擎、17732 上的 Prism API、17734 上的登录服务以及 17733 上的页面。核心任务和素材库使用项目内 SQLite。Prism 原生发布工作进程另需第 4 节的 Redis。

## 4. 可选组件和完整工作台

只安装你需要的组件。以下安装命令仍在根目录和第 1 节设置过的 PowerShell 窗口执行。安装完成、确认没有进行中的任务后，停止服务并再次执行 `.\prism.cmd`。这会重新探测组件并启动已准备好的服务。

### 4.1 Redis、网关和 X 客户端

从相应发布页获取 **Windows x64** 构建，并手动解压到表中目录。不要注册为系统服务，端口和进程由项目脚本管理。

| 功能 | 来源与目录 | 核验对象 |
| --- | --- | --- |
| Redis 和 Celery 原生队列 | [Redis 8.10.2 Windows x64 MSYS2 ZIP](https://github.com/redis-windows/redis-windows/releases/download/8.10.2/Redis-8.10.2-Windows-x64-msys2.zip)，将可执行文件及同级 DLL 一起放入 `tools/redis/` | `redis-server.exe`，端口 17736 |
| 代理网关 | [Mihomo v1.19.36](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.36)，解压与下列摘要匹配的 Windows amd64 构建到 `tools/mihomo/` | `mihomo.exe`，控制器端口 9093 |
| X 客户端 | [xurl v1.3.4](https://github.com/xdevplatform/xurl/releases/tag/v1.3.4)，放入 `tools/xurl/` | `xurl.exe`。验证本机程序无需 OAuth |

启动器和客户端会核验实际的 EXE。可用以下命令分别检查已安装的文件。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\tools\redis\redis-server.exe
Get-FileHash -Algorithm SHA256 -LiteralPath .\tools\mihomo\mihomo.exe
Get-FileHash -Algorithm SHA256 -LiteralPath .\tools\xurl\xurl.exe
```

| 可执行文件 | 预期 SHA-256 |
| --- | --- |
| redis-server.exe | `5BC44512F4FF7828F0D65E59AD712C1B66F692C4F827C966123D3ECE4EC5945C` |
| mihomo.exe | `B52A72E207ADA0074425E75E7BDF8C0CFDF30D5DB507A6D9BC52ACD7EFA1A74B` |
| xurl.exe | `ED293EBDD170AD1B01C9F68F7FD3086466BF32AB02B4B701CC7224BC4CFF9BCA` |

如果摘要不匹配，请先检查发行版本和 CPU 构建。保持校验开启。网关配置使用 `data/prism/persona/proxies`。首次打开 [代理网关](http://127.0.0.1:17733/persona-proxy) 时，未导入订阅且节点数为零是正常状态。验证网关启动无需输入链接。

### 4.2 Persona

[Persona Studio · 36ef3e7](https://github.com/TechQaiser/persona-studio/tree/36ef3e7dc603a6edf39eb5d45cbee3990f49e67f) 的源码位于 `Prism/tools/persona-studio/`。它有自己的 API 和页面。使用项目的构建脚本加入本地目录管理功能。

```powershell
& $env:GAMEOPS_PYTHON -m venv .cache\persona-venv
& .\.cache\persona-venv\Scripts\python.exe -m pip install 'fastapi==0.133.1' 'starlette==1.3.1' 'uvicorn==0.41.0'
npm.cmd --prefix .\Prism\tools\persona-studio\dashboard ci --no-audit --no-fund
node.exe tools/build-prism-persona.mjs
Test-Path -LiteralPath .\Prism\tools\persona-studio\dashboard\dist\index.html
```

启动后 [Persona](http://127.0.0.1:17733/persona) 使用本机 8787 和 5173 端口。启动器直接载入 `engine/persona/server.py`，无需另行启动上游程序。

### 4.3 Hermes 对话和本地推理

跳过此节仍可生成视频。本地启动器使用 Hermes Agent 自带的 Dashboard 和终端，需要同时准备 Python 环境、两套前端构建和推理服务。无需单独安装 hermes-webui。

以下命令适用于 `Prism/tools/hermes-agent` 尚不存在的干净目录，固定到 [Hermes Agent 0.21.0 · 71f8c60](https://github.com/NousResearch/hermes-agent/tree/71f8c60f6a6ab8f2fab1e4d5c22d6dd9c856b63e)。该组件用自己的依赖版本，尤其是 HTTP、WebSocket 和 Windows 终端依赖。不要将其装入 Prism 主环境。

```powershell
$hermes = Join-Path $root 'Prism\tools\hermes-agent'
git clone --no-checkout --filter=blob:none https://github.com/NousResearch/hermes-agent.git $hermes
git -C $hermes checkout --detach 71f8c60f6a6ab8f2fab1e4d5c22d6dd9c856b63e
& $env:GAMEOPS_PYTHON -m venv .cache\hermes-venv
$hermesPython = Join-Path $root '.cache\hermes-venv\Scripts\python.exe'
& $hermesPython -m pip install --upgrade pip
& $hermesPython -m pip install -e "$hermes[web]"
& $hermesPython -m pip check
npm.cmd --prefix $hermes ci --workspace web --workspace ui-tui --include-workspace-root --no-audit --no-fund
npm.cmd --prefix $hermes run build --workspace web
npm.cmd --prefix $hermes run build --workspace ui-tui
& $hermesPython -I -B -X utf8 tools\prism-hermes.py --check
```

上游要求可编辑安装，所以保留 `-e`。构建后应有 `hermes_cli/web_dist/index.html` 和 `ui-tui/dist/entry.js`。检查还会确认 Windows ConPTY 桥接可用（参考环境为 pywinpty 2.0.15）。使用受支持的 Windows 10 或 11。请勿在上游源码目录创建 `.env`。首次检查会用 `tools/hermes-local.yaml` 初始化本项目配置并生成随机本机推理密钥。

**准备推理服务**　从 [llama.cpp 的 Windows 发布包](https://github.com/ggml-org/llama.cpp/releases) 选用支持 `tools/start-prism-model.ps1` 参数的构建，把 `llama-server.exe` 和配套 DLL 放在 `tools/llama/`。启动器也支持在 PATH 中发现 `ollama.exe` 后使用其同级 `lib/ollama/llama-server.exe`。请实际确认文件存在，且帮助信息支持 `--api-key-file`、`--offline`、`--sleep-idle-seconds` 等参数。

**准备模型**　下面的命令会从魔搭下载约 2.5 GB 的 [Qwen3-4B GGUF](https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF)，支持分段续传并核验 SHA-256。亦可手工准备 `.cache/llm/Qwen3-4B-Q4_K_M.gguf`，使用同一份权重。

```powershell
& $hermesPython -I -B tools\prepare-prism-model.py
```

重启 Prism 后，推理服务位于 17735 端口，Dashboard 位于 9119 端口。访问 [Hermes 对话页](http://127.0.0.1:17733/ai-agent)。Dashboard 可打开只说明页面服务就绪。若没有模型响应，请分别检查推理服务、终端构建和 `data/prism-model.err.log`。本地模型空闲休眠后，下一次请求可能需要等待加载。

### 4.4 可选语音识别

素材转录使用 [Qwen3-ASR-1.7B](https://huggingface.co/Qwen/Qwen3-ASR-1.7B) 与单独的 Python 进程。准备完整模型目录，包括分片、`model.safetensors.index.json` 和处理器配置。默认目录为 `.cache/models/Qwen3-ASR-1.7B`。处理器直接使用 Qwen ASR 的 Transformers 后端，源码需要放在 `.cache/asr/lib/qwen_asr/`。

以下是 CPU 安装示例。GPU 用户请按 [PyTorch 安装说明](https://pytorch.org/get-started/locally/) 选择与驱动匹配的构建，替换安装 torch 的一行。

```powershell
& $env:GAMEOPS_PYTHON -m venv .cache\asr-venv
$env:PRISM_ASR_PYTHON = Join-Path $root '.cache\asr-venv\Scripts\python.exe'
$env:PRISM_ASR_MODEL = Join-Path $root '.cache\models\Qwen3-ASR-1.7B'
& $env:PRISM_ASR_PYTHON -m pip install torch --index-url https://download.pytorch.org/whl/cpu
& $env:PRISM_ASR_PYTHON -m pip install 'transformers==4.57.6' 'accelerate==1.12.0' librosa soundfile numpy
& $env:PRISM_ASR_PYTHON -m pip install --target .cache\asr\lib --no-deps 'qwen-asr==0.0.6'
Test-Path -LiteralPath (Join-Path $env:PRISM_ASR_MODEL 'model.safetensors.index.json')
```

从同一个窗口启动 Prism，使后端继承这两个变量。识别进程只读取本地模型。请先用含清晰人声的短片验证。演示片使用合成音乐，不能用来验证对白转录。

## 5. 验收、更新和停止

### 按层验收

| 检查 | 命令 | 前提及结果 |
| --- | --- | --- |
| 源码完整性 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\restore-vendor.ps1 -CheckOnly` | 已还原四个固定版本，Python 在 PATH 上 |
| 成片生成与广告 SDK 校验 | `node.exe --no-warnings --test --test-concurrency=1 tests/pipeline.test.mjs tests/ocean.test.mjs` | 需要已编译的本地 SDK、Python、Node 依赖，生成临时合成录屏 |
| 全部 Node 测试 | `node.exe --no-warnings --test --test-concurrency=1 tests/*.test.mjs` | 建议在安装 Prism 前端依赖后运行 |
| 工作台连通性 | `Invoke-RestMethod -Uri 'http://127.0.0.1:17733/api/v1/gameops/runtime'` | Prism 已运行，按已安装的组件查看布尔状态 |
| 整套工作台 | `.\prism-check.cmd` | 准备好 Redis、网关、Persona、Hermes、推理模型、xurl、Chrome 及测试依赖。会启动服务，创建本地演示、素材记录和测试对话，建议使用全新目录 |

自检用于定位安装和服务问题，不会替你对外发布或启用广告。平台授权、接口权限、预算和线上回执需要在对应的账号或广告管理页单独核对。

### 常见问题

| 现象 | 排查建议 |
| --- | --- |
| 找不到 Python 或拼接失败 | 检查 `$env:GAMEOPS_PYTHON` 是否指向绝对路径下可运行的 `python.exe`。也可使用项目的 `.cache/prism-venv`、`.venv` 或 PATH 中的 Python。再次检查 vendor 的固定版本。 |
| `resolvedLink` 导出缺失 | 核对 MatrixMedia 原始 `package.json` 及 JS/CJS 文件是否齐全。不要将这部分单独改成 ESM。 |
| 找不到 `ocean-local.exe` | 运行第 2.2 节的编译命令，确认没有带 `-VerifyOnly`。SDK 较大，首次编译需要等待。 |
| 17731 正常但 17733 无法访问 | 核查主虚拟环境、Chrome 程序路径、前端构建及 17732、17734 端口。检查 `data/prism-api.err.log`、`data/prism-login.err.log` 和 `data/prism-web.err.log`。 |
| 更新代码后仍显示旧界面 | 在空闲时停止 Prism，用第 3.2 节的 `-Build` 重新构建。若更新了 `lib/` 或 `server.mjs`，还要重启 17731 上的独立服务。 |
| 素材或投放回执校验失败 | 保留原片及全部回执。未分发任务可恢复原录屏后点击重试。已有收件或广告记录时，请核对原片和平台状态，避免重复提交。 |

### 停止和数据保管

确认没有正在运行或即将触发的任务后执行 `.\prism-stop.cmd`。要连同独立工作台一起停止，再执行 `.\stop.cmd`。更新依赖或重新编译前也应先停止相关服务。

`inbox/` 是录屏目录，`data/` 含任务、视频、工作区数据库、账号会话、订阅和进程日志。另有本机模型与临时凭据位于 `.cache/`。这些目录不要提交到 Git、复制到公开工单或打包分享。删除它们会丢失本地状态和安装成果。建议将需要长期保存的成片和工作区单独加密备份。

运行细节可对照[混剪说明](mix.md)、[矩阵收件说明](matrix.md)和[广告组件说明](ocean.md)。
