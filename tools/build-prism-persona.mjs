// Bundle the pinned dashboard with local build dependencies only.
// A complete npm ci in the dashboard directory always takes precedence.
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const dashboard = join(project, "Prism/tools/persona-studio/dashboard")
const candidates = [dashboard, join(project, "Prism/tools/hermes-agent")]
const dependencies = ["vite", "@vitejs/plugin-react", "react", "react-dom", "lucide-react"]
const source = candidates.find((root) => dependencies.every((name) =>
  existsSync(join(root, "node_modules", name, "package.json"))))
if (!source) throw new Error("No local Persona build dependencies found")
const modules = join(source, "node_modules")
const readPackage = (name) => JSON.parse(readFileSync(join(modules, name, "package.json"), "utf8"))
const moduleEntry = (name) => pathToFileURL(join(modules, name, readPackage(name).module || "dist/index.js")).href
console.log("Local dashboard dependencies", dependencies.map(name => name + "@" + readPackage(name).version).join(", "))
const { build } = await import(pathToFileURL(join(modules, "vite/dist/node/index.js")).href)
const { default: react } = await import(moduleEntry("@vitejs/plugin-react"))

// The stock UI mutates the folder list optimistically, including while offline.
// Retain its folder editor but publish only the list the local service confirms.
const folderActions = `
  const savingFolder = useRef(false);
  async function updateFolder(save, success) {
    if (!live) { toast.error("本机 API 尚未连接，请稍后重试。"); return; }
    if (savingFolder.current) return;
    savingFolder.current = true;
    try {
      const result = await save();
      if (!Array.isArray(result?.folders)) throw new Error();
      setFolders(result.folders);
      success?.();
      await refresh();
      toast.success("文件夹已更新。");
    } catch {
      toast.error("未收到文件夹保存确认，请刷新后核对。");
    } finally { savingFolder.current = false; }
  }
  function validFolder(name) {
    if (!name || name === "全部配置" || folderList.includes(name)) {
      toast.info("请使用未占用的文件夹名称。");
      return false;
    }
    return true;
  }
  const createFolder = name => validFolder(name) && updateFolder(() => api.createFolder(name));
  const renameFolder = (from, to) => {
    to = to.trim();
    if (to !== from && validFolder(to)) return updateFolder(() => api.renameFolder(from, to), () => {
      if (folder === from) setFolder(to);
    });
  };
  const deleteFolder = name => updateFolder(() => api.deleteFolder(name), () => {
    if (folder === name) setFolder("全部配置");
  });
`

const localProfiles = readFileSync(join(project, "tools/persona-local-profiles.jsx"), "utf8")
const toolbar = [
  '<div className="ps-stats">',
  '<Stat icon={<Boxes size={16} />} label="本机环境" value={profiles.length} />',
  '<Stat icon={<Activity size={16} />} label="运行中" value={running} accent={T.mint} pulse={running > 0} />',
  '<Stat icon={<FolderTree size={16} />} label="文件夹" value={folderList.length} />',
  '<div style={{ flex: 1 }} />',
  '<button className="ps-iconbtn" title="切换主题" onClick={toggleTheme}>{palette === "light" ? <Moon size={15}/> : <Sun size={15}/>}</button>',
  '</div>',
  '{view === "profiles" && <LocalProfiles {...{profiles, folder, setFolder, live, refresh}} folders={folderList} />}',
].join("\n")

// Apply local management defaults only to the pinned build. Keep the vendor
// source untouched after Prism's translation patch.
const managementDefaults = {
  name: "persona-local-management",
  enforce: "pre",
  transform(code, id) {
    if (id.replaceAll("\\", "/").endsWith("/dashboard/src/api.js")) {
      // Upstream declares "health" twice and the profile report shadows the
      // actual connectivity probe. Never call that report from the home tab.
      return code
        .replace('list: () => req("GET", "/api/profiles")', 'list: () => req("GET", "/local/profiles")')
        .replace('health: () => req("GET", "/api/profiles/health")', 'profileReport: () => req("GET", "/api/profiles/health")')
    }
    if (!id.replaceAll("\\", "/").endsWith("/dashboard/src/App.jsx")) return
    if (!code.includes("useState(seed)") || !code.includes("FOLDERS.filter(")) {
      throw new Error("Review the updated Persona dashboard before packaging")
    }
    const modified = code
      .replace(/const createFolder = async \(name\) => \{[\s\S]*?(?=\/\/ Change the engine used)/, () => folderActions)
      .replace("useState(seed)", "useState([])")
      .replace(/useState\(\(\) => FOLDERS\.filter\([^\n]+\)\)/, "useState([])")
      .replace(/<div className="ps-stats">[\s\S]*?(?=\{view === "folders" &&)/, () => toolbar)
      .replace(/(\["profiles", Layers, "配置文件"\],)[\s\S]*?(?=\]\.map\(\(\[k, Ic, label\])/, '["profiles", Layers, "浏览器环境"], ["folders", FolderTree, "文件夹"],')
      .replace("setCmdOpen(true)", 'setView("profiles")')
      .replace("coherent: inF.filter(p => coherence(p).length === 0).length", "coherent: 0")
      .replace(/<span className="ps-fold-coh">[^\n]+<\/span>/, "")
      .replace("coherentCount: profiles.filter(p => coherence(p).length === 0).length", "coherentCount: 0")
      .replace("Array.isArray(cfg?.folders) && cfg.folders.length", "Array.isArray(cfg?.folders)")
      .replace("已连接引擎 —— 启动将打开真实浏览器。", "已连接本机目录管理 API。")
      .replace("未找到引擎 API —— 仅使用示例数据。用 persona serve 启动。", "未连接到本机 API，请重新检查服务。")
      .replace("引擎在线", "本机 API 在线")
      .replace("演示模式", "本机 API 离线")
    if (!modified.includes("<LocalProfiles") || !modified.includes('Layers, "浏览器环境"')
      || modified.includes("FOLDERS.filter(") || modified.includes("useState(seed)")) {
      throw new Error("Unexpected Persona panel source")
    }
    return modified + "\n" + localProfiles
  },
}

await build({
  root: dashboard,
  configFile: false,
  envDir: false,
  cacheDir: join(project, ".cache/persona-local/vite"),
  plugins: [managementDefaults, react()],
  resolve: {
    alias: ["react", "react-dom", "lucide-react"].map((name) => ({
      find: name,
      replacement: join(modules, name).replaceAll("\\", "/"),
    })),
  },
  define: { "import.meta.env.VITE_API_URL": JSON.stringify("http://127.0.0.1:8787") },
  build: { emptyOutDir: false },
})
