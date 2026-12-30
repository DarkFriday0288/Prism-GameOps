// Compiled into the pinned Persona dashboard. It uses the dashboard's
// existing React hooks, theme, icons and folder selection.
async function editLocalProfile(path, method, data = {}) {
  const res = await fetch(import.meta.env.VITE_API_URL + "/local/profiles" + path, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    redirect: "error", signal: AbortSignal.timeout(10000),
  })
  const result = await res.json().catch(() => ({}))
  if (!res.ok) {
    const detail = typeof result.detail === "string" ? result.detail : ""
    throw new Error(detail && /^[\u3400-\u9fffChrome ，。]+$/.test(detail) ? detail : "操作未完成，请刷新后重试。")
  }
  return result
}

function LocalProfiles({ profiles, folders, folder, live, refresh, setFolder }) {
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState("")
  const [error, setError] = useState("")
  const visible = profiles.filter(p => (folder === "全部配置" || p.folder === folder) &&
    (p.name + " " + p.notes + " " + p.folder).toLowerCase().includes(search.trim().toLowerCase()))
  function edit(p) {
    setError("")
    setDraft(p || { name: "", notes: "", folder: folder === "全部配置" ? "" : folder })
  }
  async function perform(change) {
    if (busy) return
    setError("")
    setBusy(true)
    try {
      await change()
      await refresh()
    } catch (err) {
      setError(err.message && /^[\u3400-\u9fffChrome ，。]+$/.test(err.message)
        ? err.message : "无法确认操作结果，请刷新环境列表后重试。")
    } finally { setBusy(false) }
  }
  function save(event) {
    event.preventDefault()
    const { id, name, folder: nextFolder, notes } = draft
    if (!name.trim()) { setError("请输入环境名称。"); return }
    perform(async () => {
      await editLocalProfile(id ? "/" + id : "", id ? "PUT" : "POST", { name, folder: nextFolder, notes })
      setDraft(null)
      setFolder(nextFolder || "全部配置")
      setSearch("")
    })
  }
  return <div className="ps-scroll">
    <div className="ps-view-head" style={{ flexWrap: "wrap", gap: 12 }}>
      <div><h2 className="ps-view-title">{folder === "全部配置" ? "浏览器环境" : folder}</h2>
        <p className="ps-view-sub">各环境独立保存网站数据。启动时打开空白页，请手动浏览。</p>
      </div>
      <button className="ps-btn primary" disabled={!live || busy || !!draft} onClick={() => edit()}>
        <Plus size={15}/>新建环境
      </button>
    </div>
    {error && <p role="alert" style={{ color: T.amber }}>{error}</p>}
    {draft && <form onSubmit={save} style={{ background: T.bg2, border: "1px solid " + T.line, borderRadius: 14, padding: 18, marginBottom: 18 }}>
      <strong>{draft.id ? "编辑环境" : "新建环境"}</strong>
      <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit,minmax(min(220px,100%),1fr))", margin: "16px 0" }}>
        <label className="ps-field">环境名称
          <input className="ps-in" value={draft.name} autoFocus maxLength={80} required autoComplete="off"
            onChange={e => setDraft({ ...draft, name: e.target.value })}/>
        </label>
        <label className="ps-field">文件夹
          <select className="ps-in" value={draft.folder} onChange={e => setDraft({ ...draft, folder: e.target.value })}>
            <option value="">未分类</option>
            {folders.map(name => <option value={name} key={name}>{name}</option>)}
          </select>
        </label>
        <label className="ps-field">备注
          <input className="ps-in" value={draft.notes} maxLength={400} autoComplete="off" placeholder="可选，请勿填写密码等敏感信息"
            onChange={e => setDraft({ ...draft, notes: e.target.value })}/>
        </label>
      </div>
      <button className="ps-btn primary sm" type="submit" disabled={busy || !live}>保存环境</button>{" "}
      <button className="ps-btn ghost sm" type="button" disabled={busy} onClick={() => setDraft(null)}>取消</button>
    </form>}
    <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10 }}>
      <input className="ps-in" type="search" value={search} onChange={e => setSearch(e.target.value)}
        style={{ maxWidth: 300 }} placeholder="搜索环境名称、文件夹或备注"/>
      <button className="ps-btn ghost sm" disabled={busy} onClick={() => perform(async () => {})}><RefreshCw size={14}/>刷新</button>
    </div>
    {!live ? <p role="status">正在等待本机服务连接，请稍后刷新。</p> :
      !visible.length ? <p style={{ color: T.muted, marginTop: 30 }}>{search ? "未找到匹配的环境。" : "这里还没有环境。点击「新建环境」开始。"}</p> :
      <table className="ps-table">
        <thead><tr><th>环境名称</th><th>文件夹</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>{visible.map(p => {
          const running = p.status === "running"
          return <tr key={p.id}>
            <td style={{ wordBreak: "break-word" }}><strong>{p.name}</strong>
              {p.notes && <div style={{ color: T.muted, fontSize: 12, marginTop: 5 }}>{p.notes}</div>}</td>
            <td>{p.folder || "未分类"}</td>
            <td style={{ color: running ? T.mint : T.muted }}>{running ? "运行中" : "已关闭"}</td>
            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
              <button className="ps-btn ghost sm" disabled={busy || !!draft} onClick={() => edit(p)}><Pencil size={13}/>编辑</button>{" "}
              <button className={"ps-btn sm " + (running ? "ghost" : "primary")} disabled={busy}
                onClick={() => perform(() => editLocalProfile("/" + p.id + (running ? "/stop" : "/start"), "POST"))}>
                {running ? <Square size={13}/> : <Play size={13}/>}{running ? "关闭" : "启动"}
              </button>
            </td>
          </tr>
        })}</tbody>
      </table>}
  </div>
}
