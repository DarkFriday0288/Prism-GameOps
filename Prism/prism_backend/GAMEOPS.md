# GameOps 本地短视频任务

`PRISM_GAMEOPS_ENABLED=1` 时启用本机调用。Prism 后端只监听 `127.0.0.1`，本地生成服务固定为 `http://127.0.0.1:17731`。本地生成任务不调用线上平台。另有独立的广告管理操作，需在 Prism 界面选择项目并核对后才能执行。账号字段只填写测试名称，预算按分模拟。

将 Prism 放在 GameOps 项目内，保持 `GameOps/Prism/prism_backend` 目录结构。使用同一套启动环境，确保当前工作区的 SQLite 数据库、素材目录、运行时目录和临时目录均位于 GameOps 内。真实平台账号、凭据和数据库内容不应出现在请求示例或日志中。

## 接口

| 请求 | 结果 |
| --- | --- |
| `GET /api/v1/gameops/state` | 获取本机任务、模板与收件箱录屏列表 |
| `POST /api/v1/gameops/jobs` | 创建本地任务。返回 202 和任务 UUID，表示已排队 |
| `POST /api/v1/gameops/retry` | 按 `{"id":"任务 UUID"}` 重试失败任务 |
| `GET /api/v1/gameops/runs/{id}/{file}` | 支持 HEAD、视频 Range 拖动和断点续传。仅允许 `video.mp4`、`poster.jpg`、`story.json`、`result.json` |
| `POST /api/v1/gameops/import` | 按 `{"id":"任务 UUID"}` 导入通过校验的成片，返回 `fileId`、`fileName` 和 `duplicate` |

广告管理单独使用 `POST /api/v1/gameops/ocean`，仅受理本机工作台的专用请求。不会从调度任务或 Hermes 触发。前端在当前会话传入一次性授权信息，不要记录原始 HTTP 请求。详见 [Prism 使用说明](../../PRISM.md#线上操作)。

POST 请求使用 `application/json`。创建任务的最小示例可直接用于 `gameops_create_job`。

```json
{
  "title": "小船如何找到补给",
  "variant": 0,
  "budgetFen": 10000,
  "targets": [{"platform": "dy", "account": "本机测试一号"}]
}
```

`platform` 支持 `dy`、`ks`、`sph`，每次选择 1 至 12 个不同的测试收件账号。模板编号 `variant` 为 0、1 或 2。可选 `source` 只能填写收件箱内的录屏文件名。填写 `lines` 时提供 4 句字幕，每句最多 22 字。`scheduled` 为 Unix 毫秒时间戳，控制本地模拟分发时间。

待任务状态变为 `done` 后，入库服务读取对应的 `result.json`，核对任务 ID、离线模式、MP4 文件头、字节数及 SHA-256。随后调用 Prism 原生 `FileService.save_file_record` 写入当前本机工作区的 **GameOps** 素材分组。相同内容返回已有素材 ID，首次导入失败、原始文件损坏或副本冲突时不会覆盖已有文件。素材仍需人工审看。

## Agent、MCP 和 CLI

同一组 `@prism_tool` 可通过 `POST /api/v1/tool-catalog/{name}`、MCP 的 `tools/list`、`tools/call` 和 CLI 调用。工具只返回任务摘要，状态查询省略测试账号和本地文件位置。

| 工具 | 参数 |
| --- | --- |
| `gameops_state` | 空对象 |
| `gameops_create_job` | 同创建接口，固定本地模式 |
| `gameops_import` | `id` 为本机已完成任务 UUID |

在 Prism 根目录、配置好项目的本地 Python 环境后执行以下命令。

```powershell
python prism_cli.py tool list
python prism_cli.py tool invoke gameops_state
python prism_backend/tests/test_gameops.py -v
```

单元测试通过内存数据库和模拟传输检查请求、媒体预览、导入去重和 MCP 工具发现，临时文件放在 GameOps 的 `.cache/tmp`。
