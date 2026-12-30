// Run with Node 26 using node --test src/app/persona-proxy/gateway.test.mjs
import assert from "node:assert/strict"
import { test } from "node:test"

const previous = process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO
process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO = "1"
const { GatewayError, applyGatewayAction, getGatewayStatus } = await import("./gateway.ts")
if (previous === undefined) delete process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO
else process.env.NEXT_PUBLIC_PRISM_LOCAL_STUDIO = previous

const path = "/api/v1/persona-proxy"
const link = { kind: "url", value: "https://fixture.invalid/never-sent?key=fake_private_marker" }
const signal = () => new AbortController().signal
const never = () => new Promise(() => {})
const success = (result) => Response.json({ status: "success", result })
const imported = () => success({ reload: { ok: true }, total_nodes: 2 })
const rejected = (reason, pattern) => (e) =>
  e instanceof GatewayError && e.reason === reason && pattern.test(e.message) &&
  !/fake_private_marker|https?:\/\/|fixture\.invalid/.test(e.message)

test("本地链接导入只提交 URL，完成后清除计时器", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const fetchMock = t.mock.method(globalThis, "fetch", imported)
  assert.equal(await applyGatewayAction("import", signal(), { ...link, value: " " + link.value + " " }), 2)
  const [url, options] = fetchMock.mock.calls[0].arguments
  assert.equal(url, path + "/subscription")
  assert.equal(options.method, "PUT")
  assert.equal(options.redirect, "error")
  assert.deepEqual(JSON.parse(options.body), { url: link.value })
  t.mock.timers.tick(31_000)
  assert.equal(options.signal.aborted, false)
})

test("离线文件只提交 UTF-8 内容，文件名不会发送", async (t) => {
  const content = "proxies:\n  - name: 模拟节点\n"
  const file = new File([content], "fake_private_marker.YML")
  const fetchMock = t.mock.method(globalThis, "fetch", imported)
  const onRead = t.mock.fn()
  assert.equal(await applyGatewayAction("import", signal(), { kind: "file", file }, onRead), 2)
  assert.equal(onRead.mock.callCount(), 1)
  const [url, options] = fetchMock.mock.calls[0].arguments
  assert.equal(url, path + "/subscription")
  assert.deepEqual(JSON.parse(options.body), { content })
})

test("不合法链接、无效文件、非法编码及超出 4 MiB 的文件不发送", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", imported)
  for (const source of [
    { kind: "url", value: "http://fixture.invalid/fake_private_marker" },
    { kind: "file" },
    { kind: "file", file: new File([" "], "fake_private_marker.txt") },
    { kind: "file", file: new File(["a"], "fake_private_marker.exe") },
    { kind: "file", file: new File([Uint8Array.of(0xff)], "fake_private_marker.yaml") },
    { kind: "file", file: new File([new Uint8Array(4 * 1024 * 1024 + 1)], "fake_private_marker.txt") },
  ]) {
    await assert.rejects(applyGatewayAction("import", signal(), source), rejected("failed", /链接|文件/))
  }
  assert.equal(fetchMock.mock.callCount(), 0)
})

test("状态只保留界面字段，重载和清空动作保持原路径", async (t) => {
  const status = { controller_ok: true, port_map: { A: 8001 }, ports: { A: true } }
  const fetchMock = t.mock.method(globalThis, "fetch", (url) =>
    url === path ? success({ ...status, url: link.value }) : success({ reload: { ok: true } }))
  assert.deepEqual(await getGatewayStatus(signal()), status)
  await applyGatewayAction("reload", signal())
  await applyGatewayAction("clear", signal())
  assert.deepEqual(fetchMock.mock.calls.map(({ arguments: [url, options] }) => [url, options.method ?? "GET"]), [
    [path, "GET"], [path + "/reload", "POST"], [path + "/subscription", "DELETE"],
  ])
})

test("没有网关确认或节点数为零时，导入不能报成功", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", () => success({ reload: { ok: false }, total_nodes: 2 }))
  for (const name of ["import", "reload", "clear"]) {
    await assert.rejects(applyGatewayAction(name, signal(), link), rejected("failed", /未确认/))
  }
  fetchMock.mock.mockImplementation(() => success({ reload: { ok: true }, total_nodes: 0 }))
  await assert.rejects(applyGatewayAction("import", signal(), link), rejected("failed", /未确认可用节点/))
})

test("展示网关明确的端口、容量、离线和订阅错误，拒绝混入的凭据", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", imported)
  for (const [detail, status] of [
    ["当前最多支持 100 个节点，请减少订阅节点数。", 409],
    ["本机端口 8001 已被占用，已保留原配置。", 409],
    ["无法连接网关，请重新运行 prism.cmd。", 409],
    ["代理网关离线，请启动 prism.cmd 后再试。", 409],
    ["订阅服务返回 HTTP 403，请检查链接和订阅状态。", 400],
  ]) {
    fetchMock.mock.mockImplementation(() => Response.json({ detail }, { status }))
    await assert.rejects(applyGatewayAction("import", signal(), link), e => e.message === detail)
    fetchMock.mock.mockImplementation(() => Response.json({ detail: detail + link.value }, { status }))
    await assert.rejects(applyGatewayAction("import", signal(), link), rejected("failed", /其他操作|格式/))
  }
})

test("区分业务超时、并发冲突、意外响应及连接中断，不回显敏感诊断", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", imported)
  for (const [reply, reason, pattern] of [
    [() => Response.json({ detail: "订阅下载超时，请检查网络或使用离线导入。" }, { status: 504 }), "timeout", /订阅下载超时/],
    [() => Response.json({ detail: link.value }, { status: 409 }), "failed", /其他操作/],
    [() => Response.json({ detail: [{ input: link.value }] }, { status: 422 }), "failed", /格式/],
    [() => new Response("诊断 " + link.value, { status: 502 }), "failed", /网关/],
    [() => { throw new Error(link.value) }, "failed", /连接中断/],
  ]) {
    fetchMock.mock.mockImplementation(reply)
    await assert.rejects(applyGatewayAction("import", signal(), link), rejected(reason, pattern))
  }
})

for (const [kind, seconds] of [["import", 30], ["reload", 10], ["clear", 16], ["status", 6]]) {
  test(kind + " 请求挂起时按独立时限结束，即便底层忽略中止事件", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    const fetchMock = t.mock.method(globalThis, "fetch", never)
    const task = kind === "status" ? getGatewayStatus(signal()) : applyGatewayAction(kind, signal(), link)
    const network = fetchMock.mock.calls[0].arguments[1].signal
    t.mock.timers.tick(seconds * 1000 - 1)
    assert.equal(network.aborted, false)
    t.mock.timers.tick(1)
    assert.equal(network.aborted, true)
    await assert.rejects(task, rejected("timeout", /超时|未及时/))
  })
}

test("响应头已返回但正文卡住，超时仍然生效", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const json = t.mock.fn(never)
  t.mock.method(globalThis, "fetch", () => Promise.resolve({ ok: true, json }))
  const result = applyGatewayAction("import", signal(), link)
  await Promise.resolve()
  assert.equal(json.mock.callCount(), 1)
  t.mock.timers.tick(30_000)
  await assert.rejects(result, rejected("timeout", /未及时/))
})

test("停止等待后可重试，迟到的旧响应不影响新请求", async (t) => {
  const answer = Promise.withResolvers()
  const fetchMock = t.mock.method(globalThis, "fetch", () => answer.promise)
  const controller = new AbortController()
  const first = applyGatewayAction("import", controller.signal, link)
  controller.abort()
  await assert.rejects(first, rejected("stopped", /仍在处理/))
  fetchMock.mock.mockImplementation(imported)
  assert.equal(await applyGatewayAction("import", signal(), link), 2)
  answer.resolve(success({ reload: { ok: false } }))
  assert.equal(fetchMock.mock.callCount(), 2)
})

test("停止等待后，即使文件迟到也不再发送", async (t) => {
  const input = Promise.withResolvers()
  const fetchMock = t.mock.method(globalThis, "fetch", imported)
  const file = { name: "fake_private_marker.txt", size: 1, arrayBuffer: () => input.promise }
  const controller = new AbortController()
  const pending = applyGatewayAction("import", controller.signal, { kind: "file", file })
  controller.abort()
  await assert.rejects(pending, rejected("stopped", /仍在处理/))
  input.resolve(Uint8Array.of(65).buffer)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(fetchMock.mock.callCount(), 0)
})
