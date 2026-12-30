# MatrixMedia 发布接入

## 现在能验证什么

GameOps 默认在本机收件。它会直接调用 [MatrixMedia 的请求解析器](https://github.com/hanliang97/MatrixMedia/blob/8bac64538b2f58e2ceec2a137864844eb199cb0f/src/main/cli/parsePublishArgs.js)，按平台检查参数和标题。例如抖音标题最多 30 个 Unicode 字符。通过检查后，适配器复制视频并复核 SHA-256，再写入收件回执。这个过程无需账号登录、桌面端或网络。

| 字段 | 含义 |
| --- | --- |
| `mode` | 默认 `local`，显式指定 `live` 会向运行中的桌面端提交真实发布请求 |
| `platform` | `dy` 抖音、`ks` 快手、`sph` 微信视频号 |
| `account` | 本机测试用自拟名称。真实发布时必须匹配账号树的完整 `phone` 值，包含分组和备注 |
| `id` | 唯一任务字符串。每个账号、平台和视频组合使用独立 ID |
| `file` 和 `outDir` | GameOps 内的绝对文件路径和输出目录，支持 MP4、MOV、MKV、WebM |
| `title` | 作品标题。账号、标题和 ID 均不能为空 |

从 GameOps 目录运行以下离线测试。测试拦截所有模拟发布请求，文件只临时写入 `.cache/tmp`。

```powershell
node --test tests/matrix.test.mjs
```

要单独检查一个已经生成的 MP4，可以从项目内的 Node 模块调用下列函数。

```js
import { publish } from './lib/matrix.mjs'
import path from 'node:path'

const receipt = await publish({
  id: '海岛样片-抖音-001',
  file: path.resolve('inbox/海岛样片.mp4'),
  title: '出海前先带哪种补给',
  platform: 'dy',
  account: '测试组-海岛一号',
  outDir: path.resolve('data/matrix-demo')
})
console.log(receipt.status, receipt.receiptPath)
```

## 读懂回执

- `local_received` 表示本机收件完成。打开 `receiptPath` 指向的 JSON，查看测试账号、平台、标题、字节数和摘要。文件副本在同目录，`postId` 以 `local:` 开头。不会登录或上传到真实平台。
- 本地收件及真实发布记录位于 `outDir/matrix/<mode>/<任务 ID 的 SHA-256>/`。同一模式、输出目录和任务 ID 重放时复用有效回执。更换输出目录会开启另一组记录。相同 ID 搭配不同内容会报错，已损坏的本地副本也会报错。
- `matrix_confirmed` 表示真实发布接口及本地发布历史均报告成功。平台审核、公开可见性与广告投放仍需分别确认。若尚无可核验的公开链接，`workId`、`workUrl` 均为空，`postId` 使用 `matrix:<本机记录 ID>`。这类编号仅用于查询 MatrixMedia 本机历史。

## 真实发布的前提与限制

真实发布分支已通过本机模拟接口测试，未用真实账号实测。原版 MatrixMedia 会将记录写入[系统文档目录](https://github.com/hanliang97/MatrixMedia/blob/8bac64538b2f58e2ceec2a137864844eb199cb0f/src/main/server/utils.js)，还会将登录信息写入 [Electron 用户数据目录](https://github.com/hanliang97/MatrixMedia/blob/8bac64538b2f58e2ceec2a137864844eb199cb0f/src/main/services/accountLoginCheck.js)。要求所有数据仅保存在 GameOps 时，请保持默认本地模式。真实部署前需单独处理桌面端的存储位置和登录授权。

适配器仅连接 `http://127.0.0.1:30088`，不跟随重定向。真实调用依赖已运行的 MatrixMedia GUI、已登录的目标账号，以及由当前 GUI 实例签发、通过进程环境变量 `MATRIX_TOKEN` 提供的令牌。令牌随桌面端重启而变化。适配器不获取令牌、不保存令牌，也不会修改账号设置。接口约定见[上游 HTTP 文档](https://github.com/hanliang97/MatrixMedia/blob/8bac64538b2f58e2ceec2a137864844eb199cb0f/docs/http-api.md)。

提交前会核对账号及登录分区，拒绝重复名称或默认保存草稿的账号。每次仅请求单平台即时发布。请求返回后，适配器还会核对 `pushData` 中的账号、分区、作品标题、文件路径、最近发布时间和发布结果。仅入队、草稿、超时、登录过期或无法核实的结果均不会产生成功回执。

若真实任务只有 `attempt.json`、没有 `receipt.json`，应先在桌面端和创作者后台核对是否已发出。不要自动重试或直接换 ID 再发。进程意外退出留下 `processing` 也会阻止重复提交。
