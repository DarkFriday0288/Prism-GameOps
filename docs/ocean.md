# 巨量引擎离线联调

GameOps 调用本机的 `ocean/ocean-local.exe`。程序使用 [巨量引擎官方 Go SDK](https://github.com/oceanengine/ad_open_sdk_go) 的请求构造器、鉴权中间件和响应解析器。构建时通过 `ocean/go.mod` 直接引用 `vendor/ad_open_sdk_go`，不修改第三方代码。

**所有广告 ID、曝光、点击、转化和消耗都是测试数据。** 项目与广告以暂停状态构造，实际花费始终为 0。程序不接收真实令牌，不读取广告账户，不使用代理，不发送外部 HTTP 请求。当前版本只接受 `mode = 'local'`。

本页说明独立的 `ocean-local.exe`。Prism 另有使用独立进程的[线上广告管理](../PRISM.md#线上操作)，源码在 [live](../ocean/live)，不会使用模拟回执作为真实广告编号。该功能会向官方服务发送明确确认的请求。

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

Windows x64 可直接运行已构建程序。源码变化后，在 GameOps 根目录的 PowerShell 中执行以下命令。

```powershell
.\ocean\build.ps1
node --test tests/ocean.test.mjs
```

脚本使用 `tools/go/bin/go.exe`，将缓存与临时文件定向到项目内的 `tools/go-cache`、`tools/gopath` 和 `tools/go-work`。编译关闭自动工具链下载、模块代理和遥测。便携 Go 1.27.5 Windows amd64 压缩包来自 [Go 官方下载站](https://go.dev/dl/)，下载后已按官方清单校验 SHA-256，值为 `d32fac0b088b92c35df5c230fd5e8a71f3b68c5196c5c53dd349cbcb989e1847`。

生产接入需要单独开发和验证广告主授权、小游戏实例及资质、素材审核、转化跟踪和预算审批。更改环境变量或切换发布账号均无法让这个离线程序开启真实投放。
