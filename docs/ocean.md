# 巨量引擎广告组件与本机请求校验

GameOps 调用本机的 `ocean/ocean-local.exe`。程序使用 [巨量引擎官方 Go SDK](https://github.com/oceanengine/ad_open_sdk_go) 的请求构造器、鉴权中间件和响应解析器。构建时通过 `ocean/go.mod` 直接引用 `vendor/ad_open_sdk_go`，不修改第三方代码。

**本机检查不会启动广告。** `ocean-local.exe` 只接受 `mode = 'local'`，在进程内检查请求格式、预算单位、素材摘要和回执关联。它不接收平台令牌，不读取广告账户，也不会发送外部 HTTP 请求。

在 Prism 中使用[线上广告管理](../PRISM.md#线上操作)时，工作台通过独立的 `ocean-connect.exe` 访问巨量引擎。它需要有权限的广告主和已有小游戏项目。平台返回的广告编号用于回查状态、恢复关联、暂停和查询报表。源码见 [ocean/live](../ocean/live)。

| 使用场景 | 运行组件 | 核对位置 |
| --- | --- | --- |
| 检查成片与 SDK 请求 | `ocean-local.exe` | 任务目录中的 `ocean/` 与 `result.json` |
| 上传到已有项目并创建暂停广告 | `ocean-connect.exe` | 游戏投放页的「广告管理」和平台广告编号 |
| 成片不在本机，需要停投 | `ocean-connect.exe` 或巨量引擎后台 | 从「广告回执」核对项目，暂停后重新查询状态 |

启用广告会使用项目已有的预算和出价，可能产生费用。关闭本机服务不会停止已启用的在线广告。

## 验证方法

在 GameOps 根目录运行以下测试。测试会用项目内的 FFmpeg 编码一条竖屏 MP4，验证四步请求、回执复用、重复 ID 冲突、最小金额和非本地模式拦截。

```powershell
node --test tests/ocean.test.mjs
```

| 步骤 | SDK 请求 | 内存中检查的内容 |
| --- | --- | --- |
| 上传视频 | `POST /open_api/2/file/video/ad/` | multipart 的视频字节、文件名、MD5、SHA-256、测试用 AI 生成标志 |
| 创建项目 | `POST /open_api/v3.0/project/create/` | 小游戏目标、标题、从分转换成元的日预算、`DISABLE` |
| 创建广告 | `POST /open_api/v3.0/promotion/create/` | 引用上一步的项目 ID 和实际上传回执的素材 ID、标题、`DISABLE` |
| 查询报表 | `GET /open_api/v3.0/report/custom/get/` | 广告 ID 筛选、金额与计数解析、回执关联 |

`ocean/mock.go` 提供自定义 HTTP 传输层。只处理顺序正确且地址为保留域名 `gameops.invalid` 的内存请求，不打开端口或建立连接。报表使用固定日期和由任务 ID、预算推导的样例值，便于重复测试。测试无法判定某条素材能否通过平台审核，样例数据不能用来估算广告回报或指导真实投放。

## 业务接口

```js
import { buy } from './lib/ocean.mjs';
import path from 'node:path';

const result = await buy({
  id: 'review-01',
  file: path.resolve('inbox/gameplay.mp4'),
  title: '海岛营地升级演示',
  budgetFen: 12345,
  outDir: path.resolve('data/runs/review-01'),
  mode: 'local',
});
console.log(result.receiptPath);
```

将 `file` 指向 GameOps 内已有的成片。接口接收绝对路径，视频限制在 256 MiB 内，预算按人民币分传入正整数。上传测试按 AI 竖版素材构造，不负责解码视频。批次目录下的 `ocean/local/<任务 ID 的 SHA-256>/receipt.json` 保留四步请求摘要。同一输出目录内，重复提交相同任务会复用已校验的回执。更改标题、预算或素材内容须使用新的任务 ID。

- `projectId` 和 `promotionId` 为十进制字符串，以保留 64 位整数精度。测试用 `videoId` 带有 `mock-` 前缀。
- `mock` 与 `simulated` 均为 true。`spendFen`、`impressions`、`clicks`、`conversions` 只用于界面和流程测试。`actualSpendFen` 固定为 0。
- 如进程被强制中断并留下 `processing` 文件，可核对原任务目录后使用新的任务 ID 重跑。

## 本机构建

首次安装按 [Windows 安装指南](setup.md) 准备 Go、Node.js 和依赖源码。在仓库根目录执行以下命令。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\restore-vendor.ps1 -CheckOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\build-local-sdk.ps1 -RunTests
node --test tests/ocean.test.mjs
```

构建脚本优先使用 `tools/go/bin/go.exe`，再查找 PATH 上的 Go，缓存与临时文件放在 `.cache/sdk/`。只想复查编译和测试时，追加 `-VerifyOnly`，保留工作台现用程序。

## 线上广告的回执处理

1. 在「广告管理」核对已有项目的名称、开关、日预算和广告主。广告上传会按 AI 生成素材标记提交，先核对素材是否适用。
2. 「上传并创建暂停广告」返回后，查看平台广告编号和当前状态。若创建请求中断，先查平台记录，再在「广告回执」中按编号恢复关联。
3. 启用前需确认完整广告编号，确认凭证有效期 5 分钟且只能使用一次。报表按单条广告和北京时间的当日范围查询。
4. 查报表或暂停时可以从历史回执进入。若平台身份或项目不匹配，先核对授权。若成片文件发生变化，恢复原片并通过摘要校验后再考虑启用。

请妥善保管工作区的 `db/ocean-receipts.sqlite`。账号授权、素材审核和平台项目配置由操作者在对应平台核对，详见 [Prism 操作手册](../PRISM.md#巨量引擎小游戏广告)。
