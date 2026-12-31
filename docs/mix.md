# MoneyPrinterTurbo 视频合成

GameOps 的默认流程直接调用本机 [MoneyPrinterTurbo 的拼接函数](https://github.com/harry0703/MoneyPrinterTurbo/blob/f7045ec6bbfebfcc670db2033c3ba238d96e1f58/app/services/video.py#L745-L845)。它无需启动 WebUI、模型、配音服务或账号。素材经检查后按输入顺序拼接，后续音轨由 GameOps 添加。

## 使用本机合成

在 GameOps 工程内使用 Node.js 24 或更新版本。FFmpeg 和 FFprobe 来自本地 node_modules。Python 只使用标准库，优先读取 `GAMEOPS_PYTHON` 中的 Python 3.10 或更新版本的绝对路径，再查找 `.cache/prism-venv`、`.venv` 和系统 PATH 中的解释器。

```js
import { mix } from './lib/mix.mjs'
import { ffmpeg, ffprobe, here } from './lib/paths.mjs'

const outDir = here('data/runs/example')
const result = await mix({
  files: ['开场.mp4', '过程.mp4', '结果.mp4'].map(name => here('inbox', name)),
  output: here(outDir, 'silent.mp4'), outDir, ffmpeg, ffprobe
})
console.log(result.durationSeconds, result.frames, result.method)
```

直接传入录屏时，混剪模块保留各段完整长度。横屏或带音轨的素材会先转成 720×1280、30 fps 的无声 H.264 视频，不等比例素材以黑边补齐。素材应来自可信本地文件。目标文件和临时目录必须位于工程下。输入素材的帧数之和与成片帧数一致后，才会替换输出文件。GameOps 的演示任务在调用本模块之前已经规划了 15 秒镜头。

`mix/mpt_concat.py` 依次从 `vendor/MoneyPrinterTurbo` 和 `vendor/mpt-code` 查找 `app/services/video.py`。适配器校验已审阅的源码摘要，按函数名加载拼接流程需要的定义，直接执行上游的 `concat_video_clips_with_ffmpeg`，固定使用 libx264。没有启动完整的 MoneyPrinterTurbo 应用。所选版本为 `f7045ec6bbfebfcc670db2033c3ba238d96e1f58`，许可证见对应仓库的 [LICENSE](https://github.com/harry0703/MoneyPrinterTurbo/blob/f7045ec6bbfebfcc670db2033c3ba238d96e1f58/LICENSE)。上游版本更新时应先审查依赖和调用签名，再更新摘要和回归测试。

## 对接已安装的本机完整 API

另一个独立入口 `renderViaMptApi` 面向已部署的 MoneyPrinterTurbo API。它会将素材上传到本机 API、提交任务、轮询，并返回服务端保存的成片地址。API 自行安排画面与旁白时长，不能替代默认流程的固定 450 帧无声合成。

此入口在默认任务中不会触发。调用前请核对独立服务使用工程内存储和缓存，关闭 `upload_post_enabled` 和 `upload_post_auto_upload`，并将所选自托管 Kokoro 或 Chatterbox 配音服务设为本机地址。GameOps 只连接本机 HTTP，无法代替用户核验独立服务内部的网络和发布设置。服务端须已安装对应音色。本套件不下载语音模型。

```js
import { renderViaMptApi } from './lib/mix.mjs'
import { here } from './lib/paths.mjs'

const task = await renderViaMptApi({
  origin: 'http://127.0.0.1:8080',
  apiKey: process.env.MPT_API_KEY,
  files: [here('inbox', '录屏.mp4')],
  script: '木材只够建一座桥，你会先救谁？',
  voice: 'kokoro:zf_xiaobei',
  count: 1, clipSeconds: 5
})
console.log(task.taskId, task.videos)
```

接口对应 `POST /api/v1/video_materials`、`POST /api/v1/videos`、`GET /api/v1/tasks/{task_id}`。可选 `x-api-key` 由调用方提供。每个任务支持 1 至 5 条视频，每段 1 至 15 秒。这些接口需要单独部署 MoneyPrinterTurbo。默认剪辑流程直接调用本地拼接函数，无需启动该服务。

## 验证

在工程目录运行 `node --test tests/mix.test.mjs`。覆盖四段颜色与切换点、单条 15 秒片段、带声音的横屏录屏、重复镜头、坏文件处理和本机 API 协议。测试素材与缓存位于工程内，临时片段在测试后清理。
