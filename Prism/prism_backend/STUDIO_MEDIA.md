# 本地素材工具

启用 `PRISM_LOCAL_STUDIO=1` 后，工具按当前工作区的素材 ID 读取视频。它们只接受素材库记录，不接受音视频 URL 或文件路径。前端使用 `NEXT_PUBLIC_PRISM_LOCAL_STUDIO=1` 构建。

## 语音转文字

在「视频素材 → 预览」点击「开始转录」。返回文字只保留在预览窗口内，可复制到素材描述中。

`POST /api/v1/files/transcribe-audio` 和工具 `studio_transcribe_video` 接受以下参数。

```json
{"file_id": 1, "language": "auto"}
```

返回的 `transcript` 为识别结果，`language` 为识别语言，`duration` 为音轨秒数。接口保留原有缺省语言 `zh`，前端和工具使用 `auto`。支持 10 分钟以内的音轨，提取和识别分别限时 15 秒和 95 秒，超时可先拆分短片。任务结束后清理临时 PCM 并退出推理进程。

工作台在 `.cache/models/Qwen3-ASR-1.7B` 查找模型。可用 `PRISM_ASR_MODEL` 或 `.cache/asr/model.txt` 指向已有权重目录。用 `PRISM_ASR_PYTHON` 或 `.cache/asr/python.txt` 指向独立的 Python 3.12 解释器绝对路径，需具备 Torch、Transformers 4.57.6、NumPy、librosa 和 soundfile。项目以离线方式在 `.cache/asr/lib` 准备了 qwen-asr 0.0.6 的 Transformers 后端。清理该缓存或迁移原解释器后需重新准备这些依赖。工作台不回退到云端识别。

## 选帧和排版

在「视频素材 → 编辑详情 → 封面工坊」选择横竖比例和标题位置。预览按时长的 9%、34%、59% 和 84% 取帧。改变标题或版式后重新生成候选，选定画面再保存。默认素材可直接设置主封面，平台预设单独保存。

`POST /api/v1/files/1/covers/local` 省略 `frame` 返回四张候选，传入 `frame` 则保存指定画面。接口示例将第二个画面保存为主封面。

```json
{"frame": 1, "aspect": "3:4", "layout": "top", "title": "海岛挑战", "platform": "all", "primary": true}
```

工具 `studio_video_cover` 固定使用通用平台和下方标题。默认只加入封面库，显式传入 `primary: true` 才更新主封面。以下工具参数将第三张候选存为横版封面。

```json
{"file_id": 1, "frame": 2, "aspect": "4:3", "title": "海岛挑战", "primary": false}
```

封面来自原视频。竖版为 900×1200，横版为 1200×900。标题排版使用本机微软雅黑粗体，缺少字体时可以选择纯画面。新入库的 GameOps 视频默认带上任务海报，重复入库保留已选主封面。
