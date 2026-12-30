import React, { useState, useMemo, useEffect, useRef } from "react";
import { api } from "./api";
import {
  Layers, Globe, FolderTree, Copy, Trash2, Play, Square, Pencil,
  Search, Plus, Filter, ShieldCheck, ShieldAlert, X, Zap, Users,
  Cpu, MonitorSmartphone, Fingerprint, Wifi, WifiOff, Check, Clipboard,
  Settings, Boxes, Activity, MapPin, Clock, Camera, Mic, Blocks,
  RefreshCw, Server, Sparkles, ArrowRight, Star, Circle,
  Cookie, Download, Upload, Flame, Link2, Sun, Moon, Command,
  HardDrive, FolderPlus, Palette, Info,
} from "lucide-react";

/* ================================================================== *
 *  Persona Studio — anti-detect browser profile manager
 *
 *  Persona MANAGES the identity (coherent fingerprint, proxy, session).
 *  A pluggable ENGINE renders it in a real browser. The UI is theme-aware,
 *  dark-first, and connects to the engine API when it's running (live mode),
 *  otherwise falls back to sample data (demo mode).
 * ================================================================== */

/* ---- design tokens: "ink violet" identity console ---------------- */
const DARK = {
  bg: "#000000", bg2: "#050506", surface: "#0A0A0C", surface2: "#131316",
  line: "#2B2B2B", lineSoft: "#1C1C1E",
  text: "#ECEDF5", muted: "#989BB6", dim: "#5B5E7A",
  violet: "#ECEDF5", violetDeep: "#FFFFFF", violetDim: "rgba(255,255,255,0.10)",
  lilac: "#C7C9D4", mint: "#4FE0B0", mintDim: "#123A31",
  amber: "#F2B84B", amberDim: "rgba(240,180,80,.14)", red: "#FF6B7A", grey: "#6B6E88",
};
const LIGHT = {
  bg: "#F5F5FB", bg2: "#FFFFFF", surface: "#FFFFFF", surface2: "#F0F0F8",
  line: "#E3E3EE", lineSoft: "#EDEDF5",
  text: "#171826", muted: "#5C5F79", dim: "#9A9DB8",
  violet: "#2C2C34", violetDeep: "#1A1A22", violetDim: "#E9E9EF",
  lilac: "#2C2C34", mint: "#12B886", mintDim: "#DCF5EC",
  amber: "#B7860B", amberDim: "#FBEFD3", red: "#E5484D", grey: "#8A8DA6",
};
// A live palette the whole app reads. Switching theme mutates it in place and
// re-renders from the root (see App), so every inline style and icon colour
// follows along without the theme being threaded through each component.
const T = { ...DARK };
const FONT = {
  display: '"Space Grotesk", ui-sans-serif, system-ui, sans-serif',
  body: '"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif',
  mono: '"JetBrains Mono", ui-monospace, Menlo, monospace',
};

/* ---- warm-up verticals (mirrors persona/warmup.py PRESETS) ------- */
const WARMUP_PRESETS = [
  { key: "general", label: "通用" },
  { key: "ads", label: "广告 / 媒体" },
  { key: "ecommerce", label: "电商" },
  { key: "crypto", label: "加密货币" },
  { key: "social", label: "社媒" },
  { key: "news", label: "新闻" },
];

/* ---- device data (mirrors persona/devices.py) -------------------- */
const OS_LIST = ["Windows", "macOS", "Linux", "Android"];
const GPUS = {
  Windows: [
    "ANGLE (NVIDIA GeForce RTX 3060 Direct3D11)",
    "ANGLE (NVIDIA GeForce GTX 1660 Ti Direct3D11)",
    "ANGLE (Intel UHD Graphics 630 Direct3D11)",
    "ANGLE (AMD Radeon RX 6600 Direct3D11)",
  ],
  macOS: [
    "ANGLE (Apple M1, OpenGL 4.1)",
    "ANGLE (Apple M2, OpenGL 4.1)",
    "ANGLE (Intel Iris Plus Graphics, OpenGL 4.1)",
  ],
  Linux: [
    "ANGLE (NVIDIA GeForce GTX 1050 Ti, OpenGL 4.5)",
    "ANGLE (Mesa Intel UHD Graphics, OpenGL 4.6)",
  ],
  Android: [
    "ANGLE (Qualcomm Adreno 660, OpenGL ES 3.2)",
    "ANGLE (ARM Mali-G78, OpenGL ES 3.2)",
  ],
};
const SCREENS = {
  Windows: ["1920x1080", "1366x768", "2560x1440", "1536x864"],
  macOS: ["2560x1600", "1440x900", "1728x1117"],
  Linux: ["1920x1080", "1366x768"],
  Android: ["360x800", "393x873", "412x915"],
};
const CORES = { Windows: [4, 6, 8, 12, 16], macOS: [8, 10, 12], Linux: [4, 8, 16], Android: [6, 8] };
const RAM = { Windows: [8, 16, 32], macOS: [8, 16, 32], Linux: [8, 16], Android: [4, 6, 8] };
const LOCALES = {
  "en-US": "America/New_York", "en-GB": "Europe/London", "en-PK": "Asia/Karachi",
  "en-IN": "Asia/Kolkata", "de-DE": "Europe/Berlin", "fr-FR": "Europe/Paris",
  "es-ES": "Europe/Madrid", "tr-TR": "Europe/Istanbul",
};
const COUNTRY_LOCALE = { US: "en-US", GB: "en-GB", PK: "en-PK", IN: "en-IN", DE: "de-DE", FR: "fr-FR", ES: "es-ES", TR: "tr-TR" };
const MODES = {
  canvas: ["Noise", "Block", "Real"], webrtc: ["Altered", "Disabled", "Real"],
  audio: ["Noise", "Real"], fonts: ["Masked", "Real"], geo: ["Prompt", "Allow", "Block"],
};

/* ---- launch engines (mirrors persona/drivers.py) ----------------- */
const ENGINE_ORDER = ["cloak", "camoufox", "patchright", "playwright"];
const ENGINE_META = {
  cloak: {
    label: "CloakBrowser", kind: "修补版 Chromium", strength: 4, recommended: true,
    tagline: "在 C++ 源代码层面对指纹进行修补。",
    desc: "真正的 Chromium 二进制，而非 JavaScript 技巧。可达到 TLS/CDP 级检测（Cloudflare、DataDome、reCAPTCHA v3），这是注入脚本无法触及的。",
    install: "pip install cloakbrowser", docs: "https://github.com/CloakHQ/CloakBrowser",
  },
  camoufox: {
    label: "Camoufox", kind: "修补版 Firefox", strength: 4, recommended: true,
    tagline: "引擎级伪装，自带一致的指纹。",
    desc: "一个在 C++ 层伪装、并生成自身一致身份的修补版 Firefox。是最强大的开源方案之一。",
    install: 'pip install "camoufox[geoip]" && camoufox fetch', docs: "https://github.com/daijro/camoufox",
  },
  patchright: {
    label: "Patchright", kind: "修补版 Playwright", strength: 3, recommended: false,
    tagline: "可直接替换的修补版 Playwright。",
    desc: "关闭原生引擎遗留的 navigator.webdriver 与 CDP 泄漏。API 与你熟悉的相同，隐蔽性更强。",
    install: "pip install patchright && patchright install chromium",
    docs: "https://github.com/Kaliiiiiiiiii-Vinyzu/patchright-python",
  },
  playwright: {
    label: "Playwright", kind: "原生 Chromium", strength: 2, recommended: false, builtin: true,
    tagline: "内置，开箱即用。",
    desc: "原生 Chromium 加上 Persona 注入的隐身脚本。可通过基础机器人检测（BrowserScan、sannysoft）；达不到 Cloudflare 级别。",
    install: null, docs: null,
  },
};

/* ---- coherence check (mirrors persona/fingerprint.validate) ------ */
// A GPU is coherent if it's one we offer, or if its graphics API matches the OS
// (Windows → Direct3D, macOS/Linux → desktop OpenGL). The second clause lets a
// profile carry the machine's real GPU after "Auto-adjust" without a false flag.
function webglPlausible(os, renderer) {
  if (!renderer) return true;
  if (GPUS[os]?.includes(renderer)) return true;
  const r = renderer.toLowerCase();
  const d3d = r.includes("direct3d") || r.includes("d3d11");
  const gl = r.includes("opengl");
  if (os === "Windows") return d3d;
  if (os === "macOS") return gl && !d3d;
  if (os === "Linux") return gl && !d3d;
  if (os === "Android") return r.includes("opengl es") || r.includes("adreno") || r.includes("mali");
  return false;
}
function screenPlausible(os, screen) {
  if (!screen || SCREENS[os]?.includes(screen)) return true;
  const [w, h] = screen.split("x").map(Number);
  return w >= 320 && w <= 8000 && h >= 480 && h <= 5000;   // any real display
}
function coherence(p) {
  const issues = [];
  if (p.webglRenderer && !webglPlausible(p.os, p.webglRenderer))
    issues.push("GPU 不属于 " + p.os);
  if (p.screen && !screenPlausible(p.os, p.screen))
    issues.push("屏幕分辨率对 " + p.os + " 来说不常见");
  if (p.locale && p.timezone && LOCALES[p.locale] !== p.timezone)
    issues.push("时区与区域设置不匹配");
  if (p.cores && !(Number(p.cores) >= 2 && Number(p.cores) <= 128))
    issues.push("CPU 核心数对 " + p.os + " 来说不典型");
  if (p.proxy?.country && COUNTRY_LOCALE[p.proxy.country] &&
      COUNTRY_LOCALE[p.proxy.country] !== p.locale)
    issues.push("区域设置与代理国家不一致 (" + p.proxy.country + ")");
  return issues;
}

/* ---- seed data --------------------------------------------------- */
const FOLDERS = ["全部配置", "Facebook Ads", "Amazon Stores", "Crypto", "QA Testing"];
let uid = 100;
// Collision-resistant local id: a counter (unique within a page load) plus a
// random suffix (so ids don't repeat across reloads / other sessions). In live
// mode the server assigns its own id anyway; this is for demo/local state.
const nid = () => (++uid).toString(36) + Math.random().toString(36).slice(2, 6);

const seed = [
  mk("FB-Ads-01", "Facebook Ads", "running", "Windows", ["client-a"], "US"),
  mk("FB-Ads-02", "Facebook Ads", "stopped", "Windows", ["client-a"], "US"),
  mk("AMZ-Store-EU", "Amazon Stores", "running", "macOS", ["eu"], "DE"),
  mk("Crypto-Air-07", "Crypto", "stopped", "Linux", ["airdrop"], null),
  mk("PK-Mobile-01", "QA Testing", "running", "Android", ["mobile", "urdu"], "PK"),
  mk("QA-Sandbox", "QA Testing", "stopped", "Windows", ["internal"], "GB"),
];

function mk(name, folder, status, os, tags, country) {
  const locale = country && COUNTRY_LOCALE[country] ? COUNTRY_LOCALE[country] : "en-US";
  return {
    id: nid(), name, folder, status, os, tags, engine: "playwright",
    browser: "Chrome", browserVersion: "128.0.0.0", userAgent: uaFor(os),
    screen: SCREENS[os][0], cores: CORES[os][1], memory: RAM[os][1],
    webglVendor: os === "macOS" ? "Google Inc. (Apple)" : "Google Inc. (NVIDIA)",
    webglRenderer: GPUS[os][0],
    canvas: "Noise", webrtc: "Altered", audio: "Noise", fonts: "Masked",
    locale, timezone: LOCALES[locale], geo: "Prompt",
    mediaVideo: 1, mediaAudio: 1, dnt: false,
    proxy: country ? { type: "HTTP", host: "res-" + country.toLowerCase() + ".proxy.io", port: "8080", user: "u" + name.length, pass: "•••••", country } : null,
    notes: "", startupUrls: "", extensions: "",
    lastActive: status === "running" ? "now" : ["2h ago", "yesterday", "3d ago"][name.length % 3],
  };
}
function uaFor(os, chrome = "128.0.0.0") {
  const tok = { Windows: "Windows NT 10.0; Win64; x64", macOS: "Macintosh; Intel Mac OS X 10_15_7", Linux: "X11; Linux x86_64", Android: "Linux; Android 13; Pixel 7" }[os];
  const mob = os === "Android" ? " Mobile" : "";
  return `Mozilla/5.0 (${tok}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome}${mob} Safari/537.36`;
}
// Human labels for session status and activity-log events.
const SESS_LABEL = { ok: "健康", empty: "无 Cookie", stale: "已过期", expiring: "即将过期" };
const ACT_LABEL = {
  launch: "已启动", "session-end": "会话结束", warmup: "已预热",
  trust: "信任检测", align: "已自动校准", cookies: "已导入 Cookie",
  session: "已检查会话", created: "已创建",
};
// Relative "time ago" from a unix timestamp (seconds), mirroring the server's.
function relTime(ts) {
  if (!ts) return "";
  const secs = Math.max(0, Date.now() / 1000 - ts);
  if (secs < 60) return "刚刚";
  const m = secs / 60; if (m < 60) return `${Math.floor(m)} 分钟前`;
  const h = m / 60; if (h < 24) return `${Math.floor(h)} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

// Guess the WebGL vendor string from a renderer's GPU family (mirrors server).
function vendorFor(renderer) {
  const r = (renderer || "").toLowerCase();
  for (const [tok, name] of [["nvidia", "NVIDIA"], ["radeon", "AMD"], ["amd", "AMD"],
    ["intel", "Intel"], ["apple", "Apple"], ["adreno", "Qualcomm"], ["mali", "ARM"]])
    if (r.includes(tok)) return `Google Inc. (${name})`;
  return "Google Inc.";
}
const CHROME_VERSIONS = ["125.0.0.0", "126.0.0.0", "127.0.0.0", "128.0.0.0"];

// A fresh, coherent device identity for an OS — used when duplicating a profile
// so the copy is a genuinely different machine, not a fingerprint twin of the
// original. (In live mode the server does this; this mirrors it for demo mode.)
function freshDevice(os, locale = "en-US") {
  const rnd = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const chrome = rnd(CHROME_VERSIONS);
  const gpu = rnd(GPUS[os]);
  return {
    browserVersion: chrome, userAgent: uaFor(os, chrome),
    screen: rnd(SCREENS[os]), cores: rnd(CORES[os]), memory: rnd(RAM[os]),
    webglVendor: vendorFor(gpu), webglRenderer: gpu,
    locale, timezone: LOCALES[locale] || LOCALES["en-US"],
  };
}

/* ---- toasts ------------------------------------------------------ *
 * A tiny module-level pub/sub so any code — even outside React — can call
 * toast.error(msg) without the app threading a context through everything.  */
let _toastId = 0;
const _toastSubs = new Set();
function _pushToast(kind, message) {
  const t = { id: ++_toastId, kind, message: String(message) };
  _toastSubs.forEach(fn => fn(t));
}
const toast = {
  success: (m) => _pushToast("success", m),
  error: (m) => _pushToast("error", m),
  info: (m) => _pushToast("info", m),
};

function Toaster() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const on = (t) => {
      setItems(list => [...list, t]);
      setTimeout(() => setItems(list => list.filter(x => x.id !== t.id)), 3800);
    };
    _toastSubs.add(on);
    return () => _toastSubs.delete(on);
  }, []);
  const remove = (id) => setItems(list => list.filter(x => x.id !== id));
  return (
    <div className="ps-toaster">
      {items.map(t => (
        <div key={t.id} className={"ps-toast " + t.kind} onClick={() => remove(t.id)}>
          {t.kind === "success" ? <Check size={15} /> : t.kind === "error" ? <ShieldAlert size={15} /> : <Activity size={15} />}
          <span>{t.message}</span>
        </div>
      ))}
    </div>
  );
}

/* ================================================================== */
export default function App() {
  const [profiles, setProfiles] = useState(seed);
  const [view, setView] = useState("profiles");
  const [folder, setFolder] = useState("全部配置");
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(new Set());
  const [editor, setEditor] = useState(null);
  const [bulk, setBulk] = useState(false);
  const [sync, setSync] = useState(false);   // "edit all selected" modal
  const [filters, setFilters] = useState({ status: "", engine: "", os: "", proxy: "", tag: "" });
  const [mode, setMode] = useState("connecting");   // connecting | live | demo
  const [engines, setEngines] = useState(null);      // {name: installed} from API
  const [defaultEngine, setDefaultEngine] = useState(ENGINE_ORDER[0]); // new-profile default
  const [config, setConfig] = useState(null);        // {root, version, ...} from API
  const [folders, setFolders] = useState(() => FOLDERS.filter(f => f !== "全部配置"));
  const [palette, setPalette] = useState(() => {     // "dark" | "light"
    const t = (typeof localStorage !== "undefined" && localStorage.getItem("ps-theme")) || "dark";
    Object.assign(T, t === "light" ? LIGHT : DARK);  // paint before children render
    if (typeof document !== "undefined") document.documentElement.dataset.theme = t;
    return t;
  });
  const [, forceRepaint] = useState(0);              // bump to re-read T after mutating it
  const [cmdOpen, setCmdOpen] = useState(false);     // ⌘K command palette

  const toggleTheme = () => {
    const next = palette === "light" ? "dark" : "light";
    Object.assign(T, next === "light" ? LIGHT : DARK);
    try { localStorage.setItem("ps-theme", next); } catch { /* private mode */ }
    if (typeof document !== "undefined") document.documentElement.dataset.theme = next;
    setPalette(next); forceRepaint(n => n + 1);
  };

  // ⌘K / Ctrl-K opens the command palette; Esc closes it.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setCmdOpen(o => !o); }
      else if (e.key === "Escape") setCmdOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const live = mode === "live";

  const refresh = async () => setProfiles(await api.list());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const up = await api.health();
      if (cancelled) return;
      if (up) {
        try {
          await refresh();
          try { setEngines(await api.engines()); } catch { /* optional */ }
          try {
            const cfg = await api.getConfig();
            setConfig(cfg);
            if (cfg?.default_engine) setDefaultEngine(cfg.default_engine);
            if (Array.isArray(cfg?.folders) && cfg.folders.length) setFolders(cfg.folders);
          } catch { /* optional */ }
          setMode("live");
        } catch { setMode("demo"); }
      } else { setMode("demo"); }
    })();
    return () => { cancelled = true; };
  }, []);

  // Keep run status in sync: the browser can be closed by the user directly, so
  // poll the API in live mode and flip the launch button back to "start".
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    // Poll less often once the list is large — refetching thousands of profiles
    // every few seconds is wasteful, and run-status doesn't change that fast.
    const every = profiles.length > 500 ? 12000 : 3000;
    const id = setInterval(() => {
      if (!cancelled && !editor && !bulk && !sync) refresh().catch(() => {});
    }, every);
    return () => { cancelled = true; clearInterval(id); };
  }, [live, editor, bulk, sync, profiles.length > 500]);

  const filtered = useMemo(() =>
    profiles.filter(p =>
      (folder === "全部配置" || p.folder === folder) &&
      (p.name.toLowerCase().includes(query.toLowerCase()) ||
       p.tags.some(t => t.includes(query.toLowerCase()))) &&
      (!filters.status || p.status === filters.status) &&
      (!filters.engine || (p.engine || "playwright") === filters.engine) &&
      (!filters.os || p.os === filters.os) &&
      (!filters.tag || (p.tags || []).includes(filters.tag)) &&
      (!filters.proxy || (filters.proxy === "with" ? !!p.proxy : !p.proxy))),
    [profiles, folder, query, filters]);

  // Every distinct tag in use, for the filter popover.
  const allTags = useMemo(
    () => [...new Set(profiles.flatMap(p => p.tags || []))].sort(),
    [profiles]);

  // Folders shown everywhere: the persisted/created ones, plus any a profile
  // currently lives in (so an imported "Unfiled" bucket appears on its own).
  const folderList = useMemo(
    () => [...new Set([...folders, ...profiles.map(p => p.folder).filter(Boolean)])],
    [folders, profiles]);

  // Memoised so a 10k-profile list isn't re-scanned on every render / poll tick.
  const { running, proxyCount, coherentCount } = useMemo(() => ({
    running: profiles.filter(p => p.status === "running").length,
    proxyCount: new Set(profiles.filter(p => p.proxy).map(p => p.proxy.host)).size,
    coherentCount: profiles.filter(p => coherence(p).length === 0).length,
  }), [profiles]);

  const toggleRun = async (id) => {
    const p = profiles.find(x => x.id === id);
    if (live) {
      try { await (p?.status === "running" ? api.stop(id) : api.launch(id)); await refresh(); }
      catch (e) { toast.error("启动失败: " + e.message); }
      return;
    }
    setProfiles(ps => ps.map(x => x.id === id ? { ...x, status: x.status === "running" ? "stopped" : "running", lastActive: "now" } : x));
  };
  const clone = async (p) => {
    // A duplicate keeps the settings but gets a *fresh* fingerprint, so the copy
    // is a distinct device — not a fingerprint twin that could link the two.
    if (live) {
      try { const dup = await api.duplicate(p.id); await refresh(); toast.success(`已复制 "${p.name}"。`); return dup; }
      catch (e) { toast.error("复制失败: " + e.message); return; }
    }
    const copy = {
      ...p, ...freshDevice(p.os, p.locale), id: nid(),
      name: p.name + " copy", status: "stopped", lastActive: "never",
    };
    setProfiles(ps => [...ps, copy]);
    toast.success(`已复制 "${p.name}"。`);
  };
  const remove = async (id) => {
    if (live) { try { await api.remove(id); await refresh(); } catch (e) { toast.error("删除失败: " + e.message); } return; }
    setProfiles(ps => ps.filter(p => p.id !== id));
  };
  const save = async (p) => {
    if (p.engine) setDefaultEngine(p.engine);   // "last engine wins" for the next new profile
    if (live) {
      try { const exists = profiles.some(x => x.id === p.id) && !p._new; await (exists ? api.update(p) : api.create({ ...p, id: undefined })); await refresh(); }
      catch (e) { toast.error("保存失败: " + e.message); }
      return;
    }
    setProfiles(ps => ps.some(x => x.id === p.id) ? ps.map(x => x.id === p.id ? p : x) : [...ps, p]);
  };

  // ---- folder management (used by the Folders tab) ----
  const createFolder = async (name) => {
    name = (name || "").trim();
    if (!name || folderList.includes(name)) { if (name) toast.info(`文件夹 "${name}" 已存在。`); return; }
    setFolders(f => [...f, name]);
    if (live) { try { await api.createFolder(name); } catch (e) { toast.error("创建文件夹失败: " + e.message); } }
    else toast.success(`文件夹 "${name}" 已创建。`);
  };
  const renameFolder = async (from, to) => {
    to = (to || "").trim();
    if (!to || to === from) return;
    if (folderList.includes(to)) { toast.info(`文件夹 "${to}" 已存在。`); return; }
    setFolders(f => f.map(x => x === from ? to : x));
    setProfiles(ps => ps.map(p => p.folder === from ? { ...p, folder: to } : p));
    if (folder === from) setFolder(to);
    if (live) { try { const r = await api.renameFolder(from, to); if (r?.folders) setFolders(r.folders); await refresh(); } catch (e) { toast.error("重命名失败: " + e.message); } }
  };
  const deleteFolder = async (name) => {
    setFolders(f => f.filter(x => x !== name));
    setProfiles(ps => ps.map(p => p.folder === name ? { ...p, folder: "Unfiled" } : p));
    if (folder === name) setFolder("全部配置");
    if (live) { try { const r = await api.deleteFolder(name); if (r?.folders) setFolders(r.folders); await refresh(); } catch (e) { toast.error("删除文件夹失败: " + e.message); } }
    else toast.success(`文件夹 "${name}" 已删除——其中的配置移到了未分类。`);
  };

  // Change the engine used for every new profile (Settings tab).
  const changeDefaultEngine = async (name) => {
    setDefaultEngine(name);
    if (live) { try { await api.setDefaultEngine(name); toast.success(`新配置将使用 ${ENGINE_META[name]?.label || name}。`); } catch (e) { toast.error("无法保存默认引擎: " + e.message); } }
    else toast.info("连接引擎（persona serve）以保存此设置。");
  };

  // Import profiles exported from GoLogin / AdsPower / Multilogin.
  const importProfiles = () => {
    if (!live) { toast.info("启动引擎（persona serve）以导入配置。"); return; }
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = ".json,application/json";
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return;
      try {
        const res = await api.importProfiles(await f.text());
        await refresh();
        const flagged = (res.results || []).filter(r => r.issues?.length).length;
        toast.success(`已导入 ${res.imported} 个配置。`
          + (flagged ? ` 有 ${flagged} 个标记为待复核——打开它们查看一致性说明。` : ""));
      } catch (e) { toast.error("导入失败: " + e.message); }
    };
    inp.click();
  };

  const toggleSel = (id) => setSel(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allSel = filtered.length > 0 && filtered.every(p => sel.has(p.id));

  return (
    <div style={{ background: T.bg, color: T.text, minHeight: "100vh", fontFamily: FONT.body }}>
      <style>{makeCss()}</style>
      <div className="ps-shell">
        {/* ---- Sidebar ---- */}
        <aside className="ps-side">
          <div className="ps-brand">
            <div className="ps-logo"><span className="ps-logo-glow" /><Fingerprint size={19} color="#fff" strokeWidth={2.2} /></div>
            <div>
              <div className="ps-brand-name">Persona</div>
              <div className="ps-brand-sub">Studio</div>
            </div>
          </div>

          <nav className="ps-nav">
            {[
              ["profiles", Layers, "配置文件"],
              ["health", Activity, "健康"],
              ["engines", Blocks, "引擎"],
              ["proxies", Globe, "代理"],
              ["folders", FolderTree, "文件夹"],
              ["automation", Zap, "自动化"],
              ["team", Users, "团队"],
              ["settings", Settings, "设置"],
            ].map(([k, Ic, label]) => (
              <button key={k} onClick={() => setView(k)} className={"ps-navitem" + (view === k ? " active" : "")}>
                <Ic size={16} /> <span>{label}</span>
                {k === "engines" && <span className="ps-nav-tag">new</span>}
              </button>
            ))}
          </nav>

          <div className="ps-folders">
            <div className="ps-folders-h">
              <span style={{ flex: 1 }}>文件夹</span>
              <button className="ps-folders-manage" title="管理文件夹" onClick={() => setView("folders")}>管理</button>
            </div>
            {["全部配置", ...folderList].map(f => (
              <button key={f} onClick={() => { setView("profiles"); setFolder(f); }}
                className={"ps-folder" + (folder === f && view === "profiles" ? " active" : "")}>
                <FolderTree size={13} />
                <span style={{ flex: 1, textAlign: "left" }}>{f}</span>
                <span className="ps-count">{f === "全部配置" ? profiles.length : profiles.filter(p => p.folder === f).length}</span>
              </button>
            ))}
          </div>

          <div className={"ps-side-foot " + mode} title={live ? "已连接引擎 —— 启动将打开真实浏览器。" : "未找到引擎 API —— 仅使用示例数据。用 persona serve 启动。"}>
            <span className="ps-foot-dot" />
            <span>{mode === "connecting" ? "连接中…" : live ? "引擎在线" : "演示模式"}</span>
            <span className="ps-foot-ver">v0.1.0</span>
          </div>
        </aside>

        {/* ---- Main ---- */}
        <main className="ps-main">
          <div className="ps-stats">
            <Stat icon={<Boxes size={16} />} label="配置" value={profiles.length} />
            <Stat icon={<Activity size={16} />} label="运行中" value={running} accent={T.mint} pulse={running > 0} />
            <Stat icon={<Server size={16} />} label="代理" value={proxyCount} accent={T.lilac} />
            <Stat icon={<ShieldCheck size={16} />} label="一致"
              value={coherentCount + "/" + profiles.length} accent={T.violet} />
            <div style={{ flex: 1 }} />
            <button className="ps-btn ghost" onClick={importProfiles}><Download size={14} /> 导入</button>
            <button className="ps-btn ghost" onClick={() => setBulk(true)}><Boxes size={14} /> 批量创建</button>
            <button className="ps-btn primary" onClick={() => setEditor(newProfile(folder, defaultEngine))}><Plus size={15} /> 新建配置</button>
            <button className="ps-iconbtn" title="命令面板 (⌘K / Ctrl-K)" onClick={() => setCmdOpen(true)}><Command size={15} /></button>
            <button className="ps-iconbtn" title={palette === "light" ? "切换到深色" : "切换到浅色"} onClick={toggleTheme}>
              {palette === "light" ? <Moon size={15} /> : <Sun size={15} />}
            </button>
          </div>

          {view === "profiles" && (
            <ProfilesView {...{ filtered, query, setQuery, folder, sel, setSel, toggleSel, allSel, toggleRun, clone, remove, setEditor, setProfiles, setSync, filters, setFilters, allTags, live, refresh }} />
          )}
          {view === "health" && <HealthView profiles={profiles} live={live} refresh={refresh} setEditor={setEditor} />}
          {view === "engines" && <EnginesView engines={engines} live={live} />}
          {view === "proxies" && <ProxiesView profiles={profiles} live={live} refresh={refresh} />}
          {view === "automation" && <AutomationView profiles={profiles} live={live} refresh={refresh} />}
          {view === "folders" && (
            <FoldersView folders={folderList} profiles={profiles}
              onOpen={(f) => { setFolder(f); setView("profiles"); }}
              onCreate={createFolder} onRename={renameFolder} onDelete={deleteFolder} />
          )}
          {view === "settings" && (
            <SettingsView live={live} config={config} engines={engines}
              defaultEngine={defaultEngine} onChangeEngine={changeDefaultEngine}
              palette={palette} toggleTheme={toggleTheme}
              counts={{ profiles: profiles.length, folders: folderList.length, proxies: proxyCount }} />
          )}
          {!["profiles", "health", "engines", "proxies", "automation", "folders", "settings"].includes(view) && <Placeholder view={view} />}
        </main>
      </div>

      {editor && <Editor profile={editor} live={live} folders={folderList} onClose={() => setEditor(null)} onSave={(p) => { save(p); setEditor(null); }} />}
      {sync && <SyncModal ids={[...sel]} folders={folderList} onClose={() => setSync(false)} onApply={async (patch) => {
        const ids = [...sel];
        if (live) {
          try { await api.bulkUpdate(ids, patch); await refresh(); }
          catch (e) { toast.error("批量编辑失败: " + e.message); }
        } else {
          const { addTags, ...fields } = patch;
          setProfiles(ps => ps.map(p => !ids.includes(p.id) ? p : {
            ...p, ...fields,
            timezone: patch.locale ? LOCALES[patch.locale] : p.timezone,
            tags: addTags ? [...new Set([...p.tags, ...addTags])] : p.tags,
          }));
        }
        if (patch.engine) setDefaultEngine(patch.engine);
        setSel(new Set());
        setSync(false);
      }} />}
      {bulk && <BulkModal onClose={() => setBulk(false)} folder={folder} defaultEngine={defaultEngine}
        onCreate={async (list, onProgress) => {
          if (live) {
            const CHUNK = 500;   // one request per chunk keeps 10k creates snappy
            for (let i = 0; i < list.length; i += CHUNK) {
              await api.batchCreate(list.slice(i, i + CHUNK));
              onProgress?.(Math.min(list.length, i + CHUNK), list.length);
            }
            await refresh();
          } else {
            setProfiles(ps => [...ps, ...list]);
            onProgress?.(list.length, list.length);
          }
        }} />}
      {cmdOpen && <CommandPalette onClose={() => setCmdOpen(false)} profiles={profiles}
        setView={setView} setEditor={setEditor} toggleRun={toggleRun} toggleTheme={toggleTheme}
        newProfile={() => setEditor(newProfile(folder, defaultEngine))} />}
      <Toaster />
    </div>
  );
}

/* ---- Profiles view ----------------------------------------------- */
function ProfilesView({ filtered, query, setQuery, folder, sel, setSel, toggleSel, allSel, toggleRun, clone, remove, setEditor, setProfiles, setSync, filters, setFilters, allTags, live, refresh }) {
  const [filterOpen, setFilterOpen] = useState(false);
  const activeFilters = Object.values(filters).filter(Boolean).length;
  const setFilter = (key, value) => setFilters(f => ({ ...f, [key]: f[key] === value ? "" : value }));
  const clearFilters = () => setFilters({ status: "", engine: "", os: "", proxy: "", tag: "" });

  // Warm up every selected profile (live only — it opens real headless browsers).
  const warmSelected = async () => {
    const ids = [...sel];
    if (!live) { toast.info("预热依赖在线引擎——请先运行 persona serve。"); return; }
    setSel(new Set());
    await Promise.all(ids.map(id => api.warmup(id, 5, "general").catch(() => {})));
    await refresh();
  };

  // Export the selected profiles as one JSON file (config: fingerprint, proxy,
  // tags — not the browser session; use `persona backup` for a full session).
  const exportSelected = () => {
    const chosen = filtered.filter(p => sel.has(p.id));
    const blob = new Blob([JSON.stringify(chosen, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `persona-profiles-${chosen.length}.json`; a.click();
    URL.revokeObjectURL(url);
  };

  // Pagination keeps the grid responsive when there are thousands of profiles.
  const PAGE = 100;
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [query, folder, filters.status, filters.engine, filters.os, filters.proxy]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE));
  const cur = Math.min(page, pageCount - 1);
  const rows = filtered.slice(cur * PAGE, cur * PAGE + PAGE);

  const FilterRow = ({ label, options, value, onPick }) => (
    <div className="ps-filter-row">
      <span className="ps-filter-label">{label}</span>
      <div className="ps-filter-opts">
        {options.map(([val, text]) => (
          <button key={val} className={"ps-chip" + (value === val ? " on" : "")}
            onClick={() => onPick(val)}>{text}</button>
        ))}
      </div>
    </div>
  );

  return (
    <>
      <div className="ps-toolbar">
        <div className="ps-search">
          <Search size={15} color={T.dim} />
          <input placeholder="搜索配置、标签…" value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        <div className="ps-crumb"><FolderTree size={13} /> {folder}</div>
        <div style={{ flex: 1 }} />
        {sel.size > 0 && (
          <div className="ps-bulkbar">
            <span>{sel.size} 已选择</span>
            <button onClick={() => { sel.forEach(toggleRun); setSel(new Set()); }}><Play size={13} /> 启动</button>
            <button onClick={warmSelected}><Flame size={13} /> 预热</button>
            <button onClick={() => setSync(true)}><Copy size={13} /> 批量编辑</button>
            <button onClick={exportSelected}><Download size={13} /> 导出</button>
            <button className="danger" onClick={async () => { const ids = [...sel]; setSel(new Set()); if (live) { for (const id of ids) { try { await api.remove(id); } catch {} } await refresh(); } else { setProfiles(ps => ps.filter(p => !ids.includes(p.id))); } }}><Trash2 size={13} /> 删除</button>
          </div>
        )}
        <div className="ps-filter-wrap">
          <button className={"ps-btn ghost sm" + (activeFilters ? " active" : "")}
            onClick={() => setFilterOpen(o => !o)}>
            <Filter size={13} /> 筛选{activeFilters ? ` · ${activeFilters}` : ""}
          </button>
          {filterOpen && (
            <>
              <div className="ps-filter-scrim" onClick={() => setFilterOpen(false)} />
              <div className="ps-filter-pop">
                <div className="ps-filter-head">
                  <span>筛选配置</span>
                  {activeFilters > 0 && <button className="ps-filter-clear" onClick={clearFilters}>清除全部</button>}
                </div>
                <FilterRow label="状态" value={filters.status} onPick={v => setFilter("status", v)}
                  options={[["running", "运行中"], ["stopped", "已停止"]]} />
                <FilterRow label="引擎" value={filters.engine} onPick={v => setFilter("engine", v)}
                  options={ENGINE_ORDER.map(en => [en, ENGINE_META[en].label])} />
                <FilterRow label="操作系统" value={filters.os} onPick={v => setFilter("os", v)}
                  options={OS_LIST.map(o => [o, o])} />
                <FilterRow label="代理" value={filters.proxy} onPick={v => setFilter("proxy", v)}
                  options={[["with", "带代理"], ["without", "直连"]]} />
                {allTags.length > 0 && (
                  <FilterRow label="标签" value={filters.tag} onPick={v => setFilter("tag", v)}
                    options={allTags.map(t => [t, t])} />
                )}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="ps-scroll">
        {filtered.length === 0 ? (
          (activeFilters || query) ? (
            <div className="ps-empty">
              <Filter size={28} color={T.dim} />
              <div>没有匹配你的{activeFilters ? "筛选条件" : "搜索"}的配置。</div>
              <button className="ps-btn ghost sm" onClick={() => { clearFilters(); setQuery(""); }}>
                <X size={14} /> 清除{activeFilters ? "筛选条件" : "搜索"}
              </button>
            </div>
          ) : (
          <div className="ps-empty">
            <Layers size={28} color={T.dim} />
            <div>这里还没有配置。</div>
            <button className="ps-btn primary sm" onClick={() => setEditor(newProfile(folder))}><Plus size={14} /> 创建一个</button>
          </div>
          )
        ) : (
          <table className="ps-table">
            <thead>
              <tr>
                <th style={{ width: 34 }}>
                  <input type="checkbox" checked={allSel} onChange={() => setSel(allSel ? new Set() : new Set(filtered.map(p => p.id)))} />
                </th>
                <th>配置</th><th>环境</th><th>引擎</th><th>代理</th>
                <th>一致性</th><th>最近活动</th><th style={{ width: 150, textAlign: "right" }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p, i) => {
                const iss = coherence(p);
                return (
                  <tr key={p.id} className={"ps-rise" + (sel.has(p.id) ? " sel" : "")} style={{ animationDelay: `${Math.min(i, 12) * 28}ms` }}>
                    <td><input type="checkbox" checked={sel.has(p.id)} onChange={() => toggleSel(p.id)} /></td>
                    <td>
                      <div className="ps-name">
                        <span className={"ps-status " + p.status} />
                        <div>
                          <div className="ps-pname">{p.name}</div>
                          <div className="ps-tags">{p.tags.map(t => (
                            <span key={t} className={"ps-tag clickable" + (filters.tag === t ? " on" : "")}
                              title={filters.tag === t ? "清除标签筛选" : `按 "${t}" 筛选`}
                              onClick={() => setFilter("tag", t)}>{t}</span>
                          ))}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="ps-env">
                        <span className="ps-os">{p.os}</span>
                        <span className="ps-mono">{p.browser} {p.browserVersion.split(".")[0]}</span>
                        <span className="ps-mono dim">{p.screen}</span>
                      </div>
                    </td>
                    <td><span className="ps-engine-chip">{ENGINE_META[p.engine]?.label || p.engine || "Playwright"}</span></td>
                    <td>
                      {p.proxy
                        ? <div className="ps-proxy"><Wifi size={13} color={T.mint} /><span className="ps-mono">{p.proxy.country}</span><span className="ps-mono dim">{p.proxy.type}</span></div>
                        : <div className="ps-proxy off"><WifiOff size={13} color={T.dim} /> <span className="dim">直连</span></div>}
                    </td>
                    <td>
                      {iss.length === 0
                        ? <span className="ps-pill ok"><ShieldCheck size={12} /> 一致</span>
                        : <span className="ps-pill warn" title={iss.join("\n")}><ShieldAlert size={12} /> {iss.length} 个问题</span>}
                    </td>
                    <td><span className="ps-mono dim">{p.lastActive}</span></td>
                    <td>
                      <div className="ps-actions">
                        <button title={p.status === "running" ? "停止" : "启动"} className={p.status === "running" ? "stop" : "run"} onClick={() => toggleRun(p.id)}>
                          {p.status === "running" ? <Square size={13} /> : <Play size={13} />}
                        </button>
                        <button title="编辑" onClick={() => setEditor({ ...p })}><Pencil size={13} /></button>
                        <button title="复制（全新指纹）" onClick={() => clone(p)}><Copy size={13} /></button>
                        <button title="删除" className="del" onClick={() => remove(p.id)}><Trash2 size={13} /></button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {pageCount > 1 && (
          <div className="ps-pager">
            <button className="ps-btn ghost sm" disabled={cur === 0} onClick={() => setPage(0)}>« 首页</button>
            <button className="ps-btn ghost sm" disabled={cur === 0} onClick={() => setPage(cur - 1)}>‹ 上一页</button>
            <span className="ps-pager-info">
              第 <b>{cur + 1}</b> 页，共 {pageCount} 页 · <b>{filtered.length.toLocaleString()}</b> 个配置
            </span>
            <button className="ps-btn ghost sm" disabled={cur >= pageCount - 1} onClick={() => setPage(cur + 1)}>下一页 ›</button>
            <button className="ps-btn ghost sm" disabled={cur >= pageCount - 1} onClick={() => setPage(pageCount - 1)}>末页 »</button>
          </div>
        )}
      </div>
    </>
  );
}

/* ---- Engines view (the signature: pluggable stealth backends) ---- */
function EnginesView({ engines, live }) {
  const recommended = ENGINE_ORDER.filter(k => ENGINE_META[k].recommended);
  const others = ENGINE_ORDER.filter(k => !ENGINE_META[k].recommended);
  return (
    <div className="ps-scroll">
      <div className="ps-eng-hero ps-rise">
        <div className="ps-eng-hero-badge"><Blocks size={13} /> 可插拔引擎</div>
        <h1 className="ps-eng-title">Persona 管理身份。<br /><span className="grad">引擎负责渲染。</span></h1>
        <p className="ps-eng-lead">
          每个配置都带有一致的指纹、代理与会话——那是 Persona 的职责。接入与你目标匹配的隐身后端。安装它、按配置选择它、启动它。
        </p>
        <div className="ps-eng-flow">
          <span className="ps-flow-node"><Fingerprint size={14} /> 身份</span>
          <ArrowRight size={15} color={T.dim} />
          <span className="ps-flow-node"><Blocks size={14} /> 引擎</span>
          <ArrowRight size={15} color={T.dim} />
          <span className="ps-flow-node"><MonitorSmartphone size={14} /> 真实浏览器</span>
        </div>
      </div>

      <SectionHead icon={<Star size={13} />} text="推荐" note="对现代检测最强" />
      <div className="ps-eng-grid">
        {recommended.map((k, i) => <EngineCard key={k} id={k} status={engines?.[k]} live={live} delay={i * 60} featured />)}
      </div>

      <SectionHead icon={<Blocks size={13} />} text="其他可用" />
      <div className="ps-eng-grid">
        {others.map((k, i) => <EngineCard key={k} id={k} status={engines?.[k]} live={live} delay={i * 60} />)}
      </div>

      <div className="ps-eng-note">
        <Sparkles size={14} color={T.violet} />
        <span>通过注册到 <code>engine/persona/drivers.py</code> 添加你自己的后端——一个函数、一个装饰器。</span>
      </div>
    </div>
  );
}

function EngineCard({ id, status, live, delay, featured }) {
  const m = ENGINE_META[id];
  const [copied, setCopied] = useState(false);
  const copy = () => { navigator.clipboard?.writeText(m.install); setCopied(true); setTimeout(() => setCopied(false), 1400); };
  // status: true=installed, false=not, undefined=unknown (demo / builtin)
  const state = m.builtin ? "builtin" : status === true ? "ready" : status === false ? "missing" : "unknown";
  return (
    <div className={"ps-eng-card ps-rise" + (featured ? " featured" : "")} style={{ animationDelay: `${delay}ms` }}>
      <div className="ps-eng-card-top">
        <div>
          <div className="ps-eng-name">{m.label} {m.recommended && <span className="ps-rec"><Star size={10} /> 推荐</span>}</div>
          <div className="ps-eng-kind">{m.kind}</div>
        </div>
        <StatusDot state={state} />
      </div>
      <StrengthMeter value={m.strength} />
      <p className="ps-eng-desc">{m.desc}</p>
      {m.install ? (
        <div className="ps-eng-install">
          <code>{m.install}</code>
          <button onClick={copy} title="复制安装命令">{copied ? <Check size={13} color={T.mint} /> : <Clipboard size={13} />}</button>
        </div>
      ) : (
        <div className="ps-eng-builtin"><Check size={13} color={T.mint} /> 随 Persona 内置——无需安装。</div>
      )}
      {m.docs && <a className="ps-eng-docs" href={m.docs} target="_blank" rel="noreferrer">安装指南 <ArrowRight size={12} /></a>}
    </div>
  );
}

function StatusDot({ state }) {
  const map = {
    builtin: [T.mint, "内置"], ready: [T.mint, "已安装"],
    missing: [T.dim, "未安装"], unknown: [T.violet, "可用"],
  };
  const [c, label] = map[state];
  return <span className="ps-eng-status" style={{ color: c }}><span className="ps-eng-status-dot" style={{ background: c }} />{label}</span>;
}

function StrengthMeter({ value }) {
  return (
    <div className="ps-strength" title={`隐身强度 ${value}/4`}>
      <span className="ps-strength-label">隐身</span>
      <div className="ps-strength-bars">
        {[1, 2, 3, 4].map(n => <span key={n} className={"ps-sb" + (n <= value ? " on" : "")} />)}
      </div>
    </div>
  );
}

/* ---- small pieces ------------------------------------------------ */
function Stat({ icon, label, value, accent, pulse }) {
  return (
    <div className="ps-stat">
      <div className={"ps-stat-ic" + (pulse ? " pulse" : "")} style={{ color: accent || T.muted }}>{icon}</div>
      <div>
        <div className="ps-stat-val">{value}</div>
        <div className="ps-stat-label">{label}</div>
      </div>
    </div>
  );
}

function newProfile(folder, defaultEngine = ENGINE_ORDER[0]) {
  const os = "Windows";
  return {
    id: nid(), name: "", folder: folder === "全部配置" ? "Facebook Ads" : folder,
    status: "stopped", os, tags: [], engine: defaultEngine, browser: "Chrome", browserVersion: "128.0.0.0",
    userAgent: uaFor(os), screen: SCREENS[os][0], cores: CORES[os][1], memory: RAM[os][1],
    webglVendor: "Google Inc. (NVIDIA)", webglRenderer: GPUS[os][0],
    canvas: "Noise", webrtc: "Altered", audio: "Noise", fonts: "Masked",
    locale: "en-US", timezone: "America/New_York", geo: "Prompt",
    mediaVideo: 1, mediaAudio: 1, dnt: false, proxy: null, notes: "", startupUrls: "", extensions: "",
    lastActive: "never", _new: true,
  };
}

/* ---- Probe result panel (proxy test / trust check) ---------------- */
function ProbePanel({ probe, kind }) {
  if (!probe || probe.kind !== kind) return null;
  if (probe.state === "running")
    return <div className="ps-hint"><RefreshCw size={12} className="ps-spin" /> 正在后台打开配置——需要几秒钟。</div>;
  if (probe.state === "error")
    return <div className="ps-hint"><ShieldAlert size={12} /> {probe.data}</div>;

  const d = probe.data || {};
  const checks = d.checks || [];
  const gColor = (s) => (s >= 95 ? T.mint : s >= 70 ? T.amber : T.red);
  return (
    <div className="ps-probe">
      {d.before && d.after && (
        <div className="ps-probe-head">
          <span className="ps-probe-score" style={{ color: gColor(d.before.score) }}>{d.before.grade} {d.before.score}%</span>
          <ArrowRight size={14} color={T.dim} />
          <span className="ps-probe-score" style={{ color: gColor(d.after.score) }}>{d.after.grade} {d.after.score}%</span>
          <span>{d.after.passed}/{d.after.total} 项检测通过</span>
        </div>
      )}
      {d.changed && (
        <div className="ps-check ok">
          <Sparkles size={12} />
          <span>{d.changed.length
            ? <>已将 <em>{d.changed.join(", ")}</em> 对齐到真实浏览器{d.os ? ` · 现在显示为 ${d.os}` : ""}。</>
            : "已与浏览器匹配——无需改动。"}</span>
        </div>
      )}
      {d.score !== undefined && (
        <div className="ps-probe-head">
          <span className="ps-probe-score" style={{ color: d.score >= 95 ? T.mint : d.score >= 70 ? T.amber : T.red }}>
            {d.score}%
          </span>
          <span>等级 {d.grade} · {d.passed}/{d.total} 项检测通过</span>
        </div>
      )}
      {d.ip && (
        <div className="ps-probe-head">
          <span className="ps-probe-score" style={{ color: T.mint, fontSize: 15 }}>{d.ip}</span>
          <span>{[d.city, d.country].filter(Boolean).join(", ")}{d.latencyMs ? ` · ${d.latencyMs} ms` : ""}</span>
        </div>
      )}
      {(d.ja3Hash || d.ja4) && (
        <div className="ps-probe-head" style={{ display: "block" }}>
          {d.ja3Hash && <div className="ps-mono" style={{ fontSize: 11 }}>JA3 {d.ja3Hash}</div>}
          {d.ja4 && <div className="ps-mono" style={{ fontSize: 11 }}>JA4 {d.ja4}</div>}
        </div>
      )}
      {kind === "dns" && d.countries && (
        <div className="ps-probe-head">
          <span className="ps-probe-score" style={{ color: T.lilac, fontSize: 14 }}>
            {d.resolvers?.length || 0} 个解析器
          </span>
          <span>{d.countries.join(", ") || "未知"}</span>
        </div>
      )}
      {d.error && <div className="ps-check">{d.error}</div>}
      {checks.map((c, i) => (
        <div key={i} className={"ps-check" + (c.ok ? " ok" : "")}>
          {c.ok ? <Check size={12} /> : <X size={12} />}
          <span>{c.name}{!c.ok && c.detail ? <em> — {c.detail}</em> : null}</span>
        </div>
      ))}
    </div>
  );
}

/* ---- Fingerprint editor ------------------------------------------ */
function Editor({ profile, live, folders = [], onClose, onSave }) {
  const [p, setP] = useState(profile);
  const [tab, setTab] = useState("general");
  const set = (patch) => setP(x => ({ ...x, ...patch }));
  const changeOS = (os) => set({ os, userAgent: uaFor(os), screen: SCREENS[os][0], cores: CORES[os][1], memory: RAM[os][1], webglRenderer: GPUS[os][0] });
  const changeLocale = (locale) => set({ locale, timezone: LOCALES[locale] });
  const setProxy = (patch) => set({ proxy: { ...(p.proxy || { type: "HTTP", host: "", port: "", user: "", pass: "", country: "" }), ...patch } });

  const iss = coherence(p);
  const score = Math.max(0, 100 - iss.length * 22);

  // Cookies live in the profile's real browser session, so they can only be
  // moved when the engine is running and the profile has been saved.
  const cookiesReady = live && !p._new;
  const [ckBusy, setCkBusy] = useState("");
  const [ckMsg, setCkMsg] = useState("");
  const [ckReplace, setCkReplace] = useState(false);

  const exportCookies = async () => {
    setCkBusy("export"); setCkMsg("");
    try {
      const { cookies } = await api.exportCookies(p.id);
      const blob = new Blob([JSON.stringify({ cookies, origins: [] }, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(p.name || "profile").replace(/[^\w.-]+/g, "-")}-cookies.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      setCkMsg(`已导出 ${cookies.length} 个 Cookie。`);
    } catch (e) { setCkMsg("导出失败: " + e.message); }
    setCkBusy("");
  };

  // Probes and warm-up all open the profile headlessly, so they share one
  // "something is running" flag and one result panel per tab.
  const [probe, setProbe] = useState(null);     // { kind, state, data }
  const runProbe = async (kind, fn) => {
    setProbe({ kind, state: "running" });
    try { setProbe({ kind, state: "done", data: await fn() }); }
    catch (e) { setProbe({ kind, state: "error", data: e.message }); }
  };

  // Auto-adjust: align the profile to what its browser really shows, then pull
  // the rewritten values straight back into the editor so you see the change.
  const autoAdjust = async () => {
    setProbe({ kind: "align", state: "running" });
    try {
      const res = await api.align(p.id);
      if (res.profile) setP(x => ({ ...x, ...res.profile }));
      setProbe({ kind: "align", state: "done", data: res });
    } catch (e) { setProbe({ kind: "align", state: "error", data: e.message }); }
  };

  // Session health + activity log. Both need a saved profile on a live server;
  // the session check also opens the browser (like cookies), so it's gated the
  // same way. Activity is just the stored log, so it loads whenever the tab opens.
  const [sess, setSess] = useState(null);
  const [sessBusy, setSessBusy] = useState(false);
  const [activity, setActivity] = useState(null);   // null = not loaded yet
  const loadActivity = async () => {
    if (!cookiesReady) return;
    try { setActivity((await api.activity(p.id)).activity || []); } catch { /* offline */ }
  };
  const checkSession = async () => {
    setSessBusy(true);
    try { setSess(await api.sessionCheck(p.id)); await loadActivity(); }
    catch (e) { toast.error("会话检查失败: " + e.message); }
    setSessBusy(false);
  };
  useEffect(() => { if (tab === "session") loadActivity(); }, [tab, p.id]);   // eslint-disable-line

  // Warm-up: pick a per-vertical site set, run it now, or schedule it to
  // recur unattended. The schedule for this profile (if any) is loaded live.
  const [preset, setPreset] = useState("general");
  const [sched, setSched] = useState(null);
  const [schedBusy, setSchedBusy] = useState(false);
  useEffect(() => {
    if (!cookiesReady) return;
    api.listSchedules().then(list => setSched(list.find(s => s.profileId === p.id) || null)).catch(() => {});
  }, [cookiesReady, p.id]);

  const warmNow = () =>
    api.warmup(p.id, 5, preset)
      .then(() => setCkMsg(`预热已启动（${preset}）——约 5 分钟在后台运行。`))
      .catch(e => setCkMsg("预热失败: " + e.message));

  const toggleSchedule = async () => {
    setSchedBusy(true);
    try {
      if (sched) { await api.deleteSchedule(sched.id); setSched(null); }
      else { setSched(await api.addSchedule({ profileId: p.id, everyHours: 12, minutes: 5, preset })); }
    } catch (e) { setCkMsg("计划失败: " + e.message); }
    setSchedBusy(false);
  };
  const patchSchedule = async (patch) => {
    if (!sched) return;
    setSchedBusy(true);
    try { setSched(await api.updateSchedule(sched.id, patch)); }
    catch (e) { setCkMsg("计划失败: " + e.message); }
    setSchedBusy(false);
  };

  const importCookies = async (file) => {
    if (!file) return;
    setCkBusy("import"); setCkMsg("");
    try {
      const res = await api.importCookies(p.id, await file.text(), ckReplace);
      setCkMsg(`从 ${file.name} 导入 ${res.imported} 个 Cookie。`);
    } catch (e) { setCkMsg("导入失败: " + e.message); }
    setCkBusy("");
  };

  return (
    <div className="ps-overlay" onClick={onClose}>
      <div className="ps-drawer" onClick={e => e.stopPropagation()}>
        <div className="ps-drawer-h">
          <div>
            <div className="ps-eyebrow">{p._new ? "新建配置" : "编辑配置"}</div>
            <div className="ps-drawer-title">{p.name || "未命名配置"}</div>
          </div>
          <button className="ps-x" onClick={onClose}><X size={18} /></button>
        </div>

        <div className="ps-coh">
          <div className="ps-coh-top">
            <span className="ps-coh-h">
              {iss.length === 0 ? <ShieldCheck size={14} color={T.mint} /> : <ShieldAlert size={14} color={T.amber} />}
              指纹一致性
            </span>
            <span className="ps-coh-score" style={{ color: iss.length ? T.amber : T.mint }}>{score}%</span>
          </div>
          <div className="ps-coh-bar"><div style={{ width: score + "%", background: iss.length ? T.amber : T.mint }} /></div>
          {iss.length > 0
            ? <div className="ps-coh-iss">{iss.map((i, k) => <div key={k}>· {i}</div>)}</div>
            : <div className="ps-coh-ok">所有信号一致——这个身份看起来就像一台真实设备。</div>}
        </div>

        <div className="ps-tabs">
          {["general", "fingerprint", "proxy", "advanced", "session"].map(t => (
            <button key={t} className={"ps-tab" + (tab === t ? " active" : "")} onClick={() => setTab(t)}>{{general:"通用",fingerprint:"指纹",proxy:"代理",advanced:"高级",session:"会话"}[t]}</button>
          ))}
        </div>

        <div className="ps-drawer-body">
          {tab === "general" && (
            <>
              <Field label="配置名称"><input className="ps-in" value={p.name} onChange={e => set({ name: e.target.value })} placeholder="例如 FB-Ads-03" /></Field>
              <Row>
                <Field label="文件夹">
                  <select className="ps-in" value={p.folder} onChange={e => set({ folder: e.target.value })}>
                    {[...new Set([p.folder, ...folders].filter(f => f && f !== "全部配置"))].map(f => <option key={f}>{f}</option>)}
                  </select>
                </Field>
                <Field label="标签（逗号分隔）">
                  <input className="ps-in" value={p.tags.join(", ")} onChange={e => set({ tags: e.target.value.split(",").map(s => s.trim()).filter(Boolean) })} placeholder="client-a, priority" />
                </Field>
              </Row>
              <Field label="备注"><textarea className="ps-in" rows={3} value={p.notes} onChange={e => set({ notes: e.target.value })} placeholder="值得记住的关于该账号的信息…" /></Field>
              <Field label="启动引擎">
                <select className="ps-in" value={p.engine || "playwright"} onChange={e => set({ engine: e.target.value })}>
                  {ENGINE_ORDER.map(en => <option key={en} value={en}>{ENGINE_META[en].label}{ENGINE_META[en].recommended ? "  ★ 推荐" : ""}</option>)}
                </select>
              </Field>
              <div className="ps-hint"><Blocks size={12} /> Persona 管理这个配置；引擎负责渲染。在 <b style={{ color: T.text }}>引擎</b> 标签页管理引擎。</div>
            </>
          )}

          {tab === "fingerprint" && (
            <>
              <SectionLabel icon={<MonitorSmartphone size={13} />} text="操作系统与浏览器" />
              <Row>
                <Field label="操作系统">
                  <select className="ps-in" value={p.os} onChange={e => changeOS(e.target.value)}>{OS_LIST.map(o => <option key={o}>{o}</option>)}</select>
                </Field>
                <Field label="浏览器版本"><input className="ps-in" value={p.browserVersion} onChange={e => set({ browserVersion: e.target.value })} /></Field>
              </Row>
              <Field label="User-Agent"><textarea className="ps-in mono" rows={2} value={p.userAgent} onChange={e => set({ userAgent: e.target.value })} /></Field>

              <SectionLabel icon={<Cpu size={13} />} text="硬件" />
              <Row>
                <Field label="屏幕分辨率">
                  <select className="ps-in" value={p.screen} onChange={e => set({ screen: e.target.value })}>{[...new Set([p.screen, ...SCREENS[p.os]])].map(s => <option key={s}>{s}</option>)}</select>
                </Field>
                <Field label="CPU 核心数">
                  <select className="ps-in" value={p.cores} onChange={e => set({ cores: Number(e.target.value) })}>{[...new Set([p.cores, ...CORES[p.os]])].map(c => <option key={c}>{c}</option>)}</select>
                </Field>
                <Field label="内存 (GB)">
                  <select className="ps-in" value={p.memory} onChange={e => set({ memory: Number(e.target.value) })}>{[...new Set([p.memory, ...RAM[p.os]])].map(m => <option key={m}>{m}</option>)}</select>
                </Field>
              </Row>
              <Field label="WebGL 渲染器 (GPU)">
                <select className="ps-in mono" value={p.webglRenderer} onChange={e => set({ webglRenderer: e.target.value })}>{[...new Set([p.webglRenderer, ...GPUS[p.os]])].map(g => <option key={g}>{g}</option>)}</select>
              </Field>

              <SectionLabel icon={<Fingerprint size={13} />} text="伪装模式" />
              <Row><Pick label="Canvas" opts={MODES.canvas} val={p.canvas} on={v => set({ canvas: v })} /><Pick label="WebRTC" opts={MODES.webrtc} val={p.webrtc} on={v => set({ webrtc: v })} /></Row>
              <Row><Pick label="音频上下文" opts={MODES.audio} val={p.audio} on={v => set({ audio: v })} /><Pick label="字体" opts={MODES.fonts} val={p.fonts} on={v => set({ fonts: v })} /></Row>

              <SectionLabel icon={<Globe size={13} />} text="地理与语言" />
              <Row>
                <Field label="区域设置"><select className="ps-in" value={p.locale} onChange={e => changeLocale(e.target.value)}>{Object.keys(LOCALES).map(l => <option key={l}>{l}</option>)}</select></Field>
                <Field label={<span><Clock size={11} /> 时区</span>}><input className="ps-in mono" value={p.timezone} onChange={e => set({ timezone: e.target.value })} /></Field>
                <Pick label="地理位置" opts={MODES.geo} val={p.geo} on={v => set({ geo: v })} />
              </Row>
              <Row>
                <Field label={<span><Camera size={11} /> 摄像头</span>}><input type="number" className="ps-in" value={p.mediaVideo} onChange={e => set({ mediaVideo: Number(e.target.value) })} /></Field>
                <Field label={<span><Mic size={11} /> 麦克风</span>}><input type="number" className="ps-in" value={p.mediaAudio} onChange={e => set({ mediaAudio: Number(e.target.value) })} /></Field>
                <Field label="禁追踪">
                  <button className={"ps-toggle" + (p.dnt ? " on" : "")} onClick={() => set({ dnt: !p.dnt })}><span className="knob" /> <em>{p.dnt ? "开" : "关"}</em></button>
                </Field>
              </Row>

              <SectionLabel icon={<ShieldCheck size={13} />} text="信任检测" />
              <div className="ps-cookie-actions">
                <button className="ps-btn ghost sm" disabled={!cookiesReady || probe?.state === "running"}
                  onClick={() => runProbe("trust", () => api.trust(p.id))}>
                  <ShieldCheck size={13} /> 运行信任检测
                </button>
                <button className="ps-btn ghost sm" disabled={!cookiesReady || probe?.state === "running"}
                  onClick={() => runProbe("tls", () => api.tls(p.id))}>
                  <Wifi size={13} /> 检测 TLS / JA3
                </button>
                <button className="ps-btn primary sm" disabled={!cookiesReady || probe?.state === "running"}
                  onClick={autoAdjust} title="重写不匹配的值，使其匹配浏览器实际呈现的内容">
                  <Sparkles size={13} /> 自动校准
                </button>
              </div>
              <ProbePanel probe={probe} kind="trust" />
              <ProbePanel probe={probe} kind="tls" />
              <ProbePanel probe={probe} kind="align" />
              <div className="ps-hint"><ShieldCheck size={12} /> {cookiesReady
                ? "信任检测给真实浏览器打分；TLS/JA3 读取 JavaScript 无法触及的握手信息。自动校准弥合差距——它会将平台、CPU、GPU、字体等改为浏览器实际显示的内容（若引擎渲染出不同的操作系统身份则重新生成），使所有信号互不矛盾。"
                : "保存配置并启动引擎，即可对真实浏览器进行打分——并自动校准。"}</div>
            </>
          )}

          {tab === "proxy" && (
            <>
              <div className="ps-proxy-toggle">
                <span style={{ fontSize: 13, fontWeight: 600 }}>为此配置使用代理</span>
                <button className={"ps-toggle" + (p.proxy ? " on" : "")} onClick={() => set({ proxy: p.proxy ? null : { type: "HTTP", host: "", port: "", user: "", pass: "", country: "US" } })}>
                  <span className="knob" /> <em>{p.proxy ? "开" : "关"}</em>
                </button>
              </div>
              {p.proxy ? (
                <>
                  <Row>
                    <Field label="类型"><select className="ps-in" value={p.proxy.type} onChange={e => setProxy({ type: e.target.value })}>{["HTTP", "HTTPS", "SOCKS5"].map(t => <option key={t}>{t}</option>)}</select></Field>
                    <Field label="国家"><select className="ps-in" value={p.proxy.country} onChange={e => setProxy({ country: e.target.value })}>{Object.keys(COUNTRY_LOCALE).map(c => <option key={c}>{c}</option>)}</select></Field>
                  </Row>
                  <Row>
                    <Field label="主机"><input className="ps-in mono" value={p.proxy.host} onChange={e => setProxy({ host: e.target.value })} placeholder="host.proxy.io" /></Field>
                    <Field label="端口"><input className="ps-in mono" value={p.proxy.port} onChange={e => setProxy({ port: e.target.value })} placeholder="8080" /></Field>
                  </Row>
                  <Row>
                    <Field label="用户名"><input className="ps-in mono" value={p.proxy.user} onChange={e => setProxy({ user: e.target.value })} /></Field>
                    <Field label="密码"><input className="ps-in mono" type="password" value={p.proxy.pass} onChange={e => setProxy({ pass: e.target.value })} /></Field>
                  </Row>
                  <div className="ps-cookie-actions" style={{ marginTop: 4 }}>
                    <button className="ps-btn ghost sm"
                      disabled={!cookiesReady || probe?.state === "running"}
                      onClick={() => runProbe("proxy", () => api.proxyTest(p.id))}>
                      <RefreshCw size={13} /> 测试连接
                    </button>
                    <button className="ps-btn ghost sm"
                      disabled={!cookiesReady || probe?.state === "running"}
                      onClick={() => runProbe("dns", () => api.dns(p.id))}
                      title="配置的 DNS 查询是否走代理退出，还是泄漏到你的真实 ISP？">
                      <Globe size={13} /> DNS 泄漏测试
                    </button>
                  </div>
                  <ProbePanel probe={probe} kind="proxy" />
                  <ProbePanel probe={probe} kind="dns" />
                  <div className="ps-hint"><MapPin size={12} /> {cookiesReady
                    ? "测试连接会发出真实请求，并报告出口 IP、国家和 WebRTC 泄漏。DNS 泄漏测试检查域名查询是否绕过代理、落到你真实 ISP 的解析器上。"
                    : "保存配置并启动引擎，即可真实地测试连接。"}</div>
                </>
              ) : <div className="ps-hint">无代理——此配置直连。开启后可走住宅或数据中心代理。</div>}
            </>
          )}

          {tab === "advanced" && (
            <>
              <Field label="启动 URL（每行一个）"><textarea className="ps-in mono" rows={3} value={p.startupUrls} onChange={e => set({ startupUrls: e.target.value })} placeholder={"https://facebook.com\nhttps://business.facebook.com"} /></Field>
              <Field label="WebGL 供应商"><input className="ps-in mono" value={p.webglVendor} onChange={e => set({ webglVendor: e.target.value })} /></Field>
              <div className="ps-hint"><Fingerprint size={12} /> 种子与 canvas 噪点由引擎管理，并在该配置的多次启动间保持稳定。</div>

              <SectionLabel icon={<Blocks size={13} />} text="扩展" />
              <Field label="未解压扩展文件夹（每行一个）">
                <textarea className="ps-in mono" rows={2} value={p.extensions || ""}
                  onChange={e => set({ extensions: e.target.value })}
                  placeholder={"C:\\\\tools\\\\metamask\\n/home/me/ext/ublock"} />
              </Field>
              <div className="ps-hint"><Blocks size={12} /> 指向包含 <code>manifest.json</code> 的文件夹。只加载这些扩展，因此配置之间不会相互带入任何东西。</div>

              <SectionLabel icon={<Sparkles size={13} />} text="预热" />
              <Row>
                <Field label="垂直领域（浏览哪些站点）">
                  <select className="ps-in" value={preset} onChange={e => setPreset(e.target.value)}>
                    {WARMUP_PRESETS.map(v => <option key={v.key} value={v.key}>{v.label}</option>)}
                  </select>
                </Field>
                <Field label="立即运行">
                  <button className="ps-btn ghost sm" disabled={!cookiesReady} onClick={warmNow} style={{ width: "100%", justifyContent: "center" }}>
                    <Sparkles size={13} /> 预热 5 分钟
                  </button>
                </Field>
              </Row>
              <div className="ps-proxy-toggle" style={{ marginTop: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>定期重复预热</span>
                <button className={"ps-toggle" + (sched ? " on" : "")} disabled={!cookiesReady || schedBusy} onClick={toggleSchedule}>
                  <span className="knob" /> <em>{sched ? "开" : "关"}</em>
                </button>
              </div>
              {sched && (
                <Row>
                  <Field label="间隔（小时）">
                    <input type="number" min="1" className="ps-in" value={sched.everyHours}
                      disabled={schedBusy} onChange={e => patchSchedule({ everyHours: Number(e.target.value) })} />
                  </Field>
                  <Field label="垂直领域">
                    <select className="ps-in" value={sched.preset} disabled={schedBusy}
                      onChange={e => patchSchedule({ preset: e.target.value })}>
                      {WARMUP_PRESETS.map(v => <option key={v.key} value={v.key}>{v.label}</option>)}
                    </select>
                  </Field>
                </Row>
              )}
              <div className="ps-hint"><Sparkles size={12} /> 几分钟前创建、毫无历史的配置本身就是一种信号。预热以人类速度浏览该垂直领域的站点，让会话带着可信的过去出现。定期预热会在无人看管下重复运行（引擎必须运行），使会话永不过期。{cookiesReady ? "" : "保存配置并启动引擎以启用。"}</div>

              <SectionLabel icon={<Cookie size={13} />} text="会话 Cookie" />
              {cookiesReady ? (
                <>
                  <div className="ps-cookie-actions">
                    <button className="ps-btn ghost sm" disabled={!!ckBusy} onClick={exportCookies}>
                      <Download size={13} /> {ckBusy === "export" ? "正在读取会话…" : "导出 Cookie"}
                    </button>
                    <label className={"ps-btn ghost sm" + (ckBusy ? " disabled" : "")}>
                      <Upload size={13} /> {ckBusy === "import" ? "正在写入会话…" : "导入 Cookie"}
                      <input type="file" accept=".json,.txt" style={{ display: "none" }} disabled={!!ckBusy}
                        onChange={e => { importCookies(e.target.files?.[0]); e.target.value = ""; }} />
                    </label>
                    <button className={"ps-toggle sm" + (ckReplace ? " on" : "")} onClick={() => setCkReplace(v => !v)}>
                      <span className="knob" /> <em>替换现有</em>
                    </button>
                  </div>
                  {ckMsg && <div className="ps-hint">{ckMsg}</div>}
                  <div className="ps-hint"><Cookie size={12} /> 读取并写入配置的真实 cookie 库。支持 Cookie-Editor / EditThisCookie JSON、Playwright 存储状态以及 Netscape <code>cookies.txt</code>。请先停止该配置——它的会话不能同时打开两次。</div>
                </>
              ) : (
                <div className="ps-hint"><Cookie size={12} /> {p._new
                  ? "请先保存此配置，然后才能导入或导出会话。"
                  : "Cookie 传输需要引擎运行——请用 persona serve 启动。"}</div>
              )}
            </>
          )}

          {tab === "session" && (
            <>
              <SectionLabel icon={<Cookie size={13} />} text="会话健康" />
              {cookiesReady ? (
                <>
                  <button className="ps-btn primary sm" disabled={sessBusy} onClick={checkSession}>
                    <ShieldCheck size={13} /> {sessBusy ? "正在读取会话…" : "检查会话"}
                  </button>
                  {sess && (
                    <div className={"ps-sess ps-sess-" + sess.status}>
                      <div className="ps-sess-top">
                        <span className={"ps-pill sess " + sess.status}>{SESS_LABEL[sess.status] || sess.status}</span>
                        <span className="ps-mono dim">{sess.total} 个 Cookie · {sess.persistent} 持久 · {sess.session} 会话</span>
                      </div>
                      {(sess.expired > 0 || sess.expiringSoon > 0) && (
                        <div className="ps-sess-warn">
                          {sess.expired > 0 && <span>{sess.expired} 个已过期</span>}
                          {sess.expiringSoon > 0 && <span>{sess.expiringSoon} 个将在 {sess.soonDays} 天内过期</span>}
                        </div>
                      )}
                      <div className="ps-sess-logins">
                        {sess.logins.length
                          ? <>在线登录：{sess.logins.map(s => <span key={s} className="ps-tag on">{s}</span>)}</>
                          : <span className="dim">未检测到任何在线登录。</span>}
                      </div>
                    </div>
                  )}
                  <div className="ps-hint"><Cookie size={12} /> 无头打开配置并读取其真实 cookie 库——标出已过期/即将过期的 Cookie 以及仍然登录的账号。请先停止该配置。</div>
                </>
              ) : (
                <div className="ps-hint"><Cookie size={12} /> {p._new
                  ? "请先保存配置，再运行会话检查。"
                  : "会话检查需要引擎运行——请用 persona serve 启动。"}</div>
              )}

              <SectionLabel icon={<Activity size={13} />} text="活动" />
              {!cookiesReady ? (
                <div className="ps-hint"><Clock size={12} /> 一旦配置在在线服务器上保存，活动日志就会记录启动、预热、信任检测等。</div>
              ) : activity === null ? (
                <div className="ps-hint"><Clock size={12} /> 加载中…</div>
              ) : activity.length === 0 ? (
                <div className="ps-hint"><Clock size={12} /> 尚无记录——启动或预热该配置，它就会显示在这里。</div>
              ) : (
                <div className="ps-timeline">
                  {activity.map((e, k) => (
                    <div key={k} className="ps-tl-row">
                      <span className="ps-tl-dot" />
                      <span className="ps-tl-kind">{ACT_LABEL[e.kind] || e.kind}</span>
                      {e.detail && <span className="ps-tl-detail">{e.detail}</span>}
                      <span className="ps-tl-time">{relTime(e.at)}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <div className="ps-drawer-foot">
          <button className="ps-btn ghost" onClick={onClose}>取消</button>
          <button className="ps-btn primary" disabled={!p.name} onClick={() => onSave({ ...p, _new: false })}>
            <Check size={15} /> {p._new ? "创建配置" : "保存更改"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---- Multi-profile synchroniser: one change, applied to many ------ */
function SyncModal({ ids, folders = [], onClose, onApply }) {
  const [engine, setEngine] = useState("");
  const [locale, setLocale] = useState("");
  const [tag, setTag] = useState("");
  const [folder, setFolder] = useState("");

  // Only the fields you actually filled in get sent — a bulk edit should never
  // quietly reset something you left blank.
  const patch = {};
  if (engine) patch.engine = engine;
  if (locale) patch.locale = locale;
  if (folder) patch.folder = folder;
  if (tag.trim()) patch.addTags = tag.split(",").map(s => s.trim()).filter(Boolean);
  const count = Object.keys(patch).length;

  return (
    <div className="ps-overlay center" onClick={onClose}>
      <div className="ps-modal ps-pop" onClick={e => e.stopPropagation()}>
        <div className="ps-drawer-h">
          <div>
            <div className="ps-eyebrow">编辑 {ids.length} 个配置</div>
            <div className="ps-drawer-title">改一次，应用到全部</div>
          </div>
          <button className="ps-x" onClick={onClose}><X size={18} /></button>
        </div>
        <div style={{ padding: 20 }}>
          <Row>
            <Field label="启动引擎">
              <select className="ps-in" value={engine} onChange={e => setEngine(e.target.value)}>
                <option value="">— 保持不变 —</option>
                {ENGINE_ORDER.map(en => <option key={en} value={en}>{ENGINE_META[en].label}</option>)}
              </select>
            </Field>
            <Field label="区域设置（同时与时区联动）">
              <select className="ps-in" value={locale} onChange={e => setLocale(e.target.value)}>
                <option value="">— 保持不变 —</option>
                {Object.keys(LOCALES).map(l => <option key={l}>{l}</option>)}
              </select>
            </Field>
          </Row>
          <Row>
            <Field label="移动到文件夹">
              <select className="ps-in" value={folder} onChange={e => setFolder(e.target.value)}>
                <option value="">— 保持不变 —</option>
                {folders.filter(f => f !== "全部配置").map(f => <option key={f}>{f}</option>)}
              </select>
            </Field>
            <Field label="添加标签（逗号分隔）">
              <input className="ps-in" value={tag} onChange={e => setTag(e.target.value)} placeholder="q3-campaign" />
            </Field>
          </Row>
          <div className="ps-hint"><Copy size={12} /> 空白字段不会被改动，因此你之后可以再次运行它来改变另一项。</div>
        </div>
        <div className="ps-drawer-foot">
          <button className="ps-btn ghost" onClick={onClose}>取消</button>
          <button className="ps-btn primary" disabled={!count} onClick={() => onApply(patch)}>
            <Check size={15} /> 应用到 {ids.length}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---- Bulk create ------------------------------------------------- */
// A row of toggle chips for picking several values (OS, country, browser).
function ChipPick({ options, value, onToggle }) {
  return (
    <div className="ps-chiprow">
      {options.map(o => (
        <button key={o} type="button" className={"ps-chip-btn" + (value.includes(o) ? " on" : "")}
          onClick={() => onToggle(o)}>{value.includes(o) && <Check size={11} />}{o}</button>
      ))}
    </div>
  );
}

function BulkModal({ onClose, onCreate, folder, defaultEngine }) {
  const [n, setN] = useState(50);
  const [oses, setOses] = useState(["Windows"]);
  const [countries, setCountries] = useState(["US"]);
  const [browsers, setBrowsers] = useState([...CHROME_VERSIONS]);
  const [engine, setEngine] = useState(defaultEngine || ENGINE_ORDER[0]);
  const [randomize, setRandomize] = useState(true);
  const [prefix, setPrefix] = useState("Batch");
  const [start, setStart] = useState(1);
  const [tagStr, setTagStr] = useState("bulk");
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState(0);

  // Keep at least one selected in each multi-pick.
  const toggle = (setArr) => (v) => setArr(a => a.includes(v) ? (a.length > 1 ? a.filter(x => x !== v) : a) : [...a, v]);
  const pad = Math.max(2, String(start + n - 1).length);

  const build = () => {
    const tags = tagStr.split(",").map(s => s.trim()).filter(Boolean);
    const rnd = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const pick = (arr, dflt) => randomize ? rnd(arr) : (dflt ?? arr[0]);
    const list = new Array(n);
    for (let i = 0; i < n; i++) {
      const os = oses[i % oses.length];
      const country = countries[Math.floor(i / oses.length) % countries.length];
      const chrome = rnd(browsers) || "128.0.0.0";
      const gpu = pick(GPUS[os]);
      const locale = COUNTRY_LOCALE[country] || "en-US";
      list[i] = {
        name: `${prefix}-${String(start + i).padStart(pad, "0")}`,
        folder: folder === "全部配置" ? "Facebook Ads" : folder,
        status: "stopped", os, tags, engine, browser: "Chrome", browserVersion: chrome,
        userAgent: uaFor(os, chrome), screen: pick(SCREENS[os]),
        cores: pick(CORES[os], CORES[os][1]), memory: pick(RAM[os], RAM[os][1]),
        webglVendor: vendorFor(gpu), webglRenderer: gpu,
        canvas: "Noise", webrtc: "Altered", audio: "Noise", fonts: "Masked",
        locale, timezone: LOCALES[locale], geo: "Prompt", mediaVideo: 1, mediaAudio: 1, dnt: false,
        proxy: null,   // real proxies are attached from the pool (Proxies → Assign)
        notes: "", startupUrls: "", extensions: "", lastActive: "never", _new: true,
      };
    }
    return list;
  };

  const create = async () => {
    setBusy(true); setProg(0);
    try { await onCreate(build(), (done) => setProg(done)); onClose(); }
    catch (e) { toast.error("批量创建失败: " + e.message); setBusy(false); }
  };

  return (
    <div className="ps-overlay center" onClick={busy ? undefined : onClose}>
      <div className="ps-modal ps-pop" onClick={e => e.stopPropagation()} style={{ maxWidth: 560 }}>
        <div className="ps-drawer-h">
          <div><div className="ps-eyebrow">批量创建</div><div className="ps-drawer-title">大规模生成配置</div></div>
          <button className="ps-x" onClick={onClose} disabled={busy}><X size={18} /></button>
        </div>
        <div style={{ padding: 20, maxHeight: "62vh", overflowY: "auto" }}>
          <Row>
            <Field label="数量（最多 10,000）">
              <input type="number" className="ps-in" value={n} min={1} max={10000}
                onChange={e => setN(Math.min(10000, Math.max(1, Number(e.target.value) || 1)))} />
            </Field>
            <Field label="启动引擎">
              <select className="ps-in" value={engine} onChange={e => setEngine(e.target.value)}>
                {ENGINE_ORDER.map(en => <option key={en} value={en}>{ENGINE_META[en].label}{ENGINE_META[en].recommended ? "  ★" : ""}</option>)}
              </select>
            </Field>
          </Row>

          <Field label="操作系统（分布）"><ChipPick options={OS_LIST} value={oses} onToggle={toggle(setOses)} /></Field>
          <Field label="国家 / 区域（分布）"><ChipPick options={Object.keys(COUNTRY_LOCALE)} value={countries} onToggle={toggle(setCountries)} /></Field>
          <Field label="浏览器版本（Chrome）"><ChipPick options={CHROME_VERSIONS} value={browsers} onToggle={toggle(setBrowsers)} /></Field>

          <Row>
            <Field label="名称前缀"><input className="ps-in" value={prefix} onChange={e => setPrefix(e.target.value)} /></Field>
            <Field label="起始编号"><input type="number" className="ps-in" value={start} min={0} onChange={e => setStart(Math.max(0, Number(e.target.value) || 0))} /></Field>
            <Field label="标签"><input className="ps-in" value={tagStr} onChange={e => setTagStr(e.target.value)} placeholder="bulk, q3" /></Field>
          </Row>

          <Field label="变化 GPU / 屏幕 / CPU / RAM">
            <button className={"ps-toggle" + (randomize ? " on" : "")} onClick={() => setRandomize(v => !v)}><span className="knob" /> <em>{randomize ? "每个配置随机" : "每个操作系统固定"}</em></button>
          </Field>

          <div className="ps-hint"><Boxes size={12} /> 每个配置都有自己一致的指纹、种子与会话——{randomize ? "硬件每个配置随机" : "硬件每个操作系统固定"}。预览：<b style={{ color: T.text }}>{prefix}-{String(start).padStart(pad, "0")} … {prefix}-{String(start + n - 1).padStart(pad, "0")}</b> · {oses.join("/")} · {countries.join("/")}</div>
          <div className="ps-hint"><Globe size={12} /> 这些配置创建时不含代理。可从 <b style={{ color: T.text }}>代理 → 分配到配置</b> 以批量挂接真实代理（轮询，并将区域与时区对齐到每个代理的国家）。</div>
        </div>
        <div className="ps-drawer-foot">
          <button className="ps-btn ghost" onClick={onClose} disabled={busy}>取消</button>
          <button className="ps-btn primary" onClick={create} disabled={busy}>
            {busy ? <><RefreshCw size={15} className="ps-spin" /> 创建中 {prog}/{n}…</> : <><Plus size={15} /> 创建 {n} 个配置</>}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---- Proxies view: a managed pool (import, test, assign) --------- */
function ProxyStatus({ p }) {
  const s = p.status;
  if (s === "ok") return <span className="ps-pill ok" title={p.lastCheck?.ip || ""}><Check size={12} /> {p.lastCheck?.country || "正常"}{p.lastCheck?.latencyMs ? ` · ${p.lastCheck.latencyMs}ms` : ""}</span>;
  if (s === "failed") return <span className="ps-pill warn" title={p.lastCheck?.error || ""}><ShieldAlert size={12} /> 失败</span>;
  if (s === "skipped") return <span className="ps-pill" title={p.lastCheck?.error || ""} style={{ background: T.violetDim, color: T.lilac }}><Circle size={10} /> SOCKS</span>;
  return <span className="ps-pill" style={{ color: T.dim }}><Circle size={10} /> 未测试</span>;
}

/* ---- Health overview --------------------------------------------- */
function GradeBadge({ grade }) {
  if (!grade) return <span className="ps-mono dim">—</span>;
  const c = grade === "A" ? T.mint : grade === "B" ? T.lilac : grade === "C" ? T.amber : T.red;
  return <span className="ps-grade" style={{ color: c, borderColor: c + "55", background: c + "18" }}>{grade}</span>;
}

function HealthView({ profiles, live, refresh, setEditor }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState({});           // id -> action label
  const load = async () => { try { setData(await api.health()); } catch { /* offline */ } };
  useEffect(() => { if (live) load(); }, [live]);

  // Demo mode: no engine to grade against, so derive coherence/proxy from the
  // sample profiles and be honest that trust and schedules need the engine.
  if (!live) {
    const colliding = collidingIds(profiles);
    const rows = profiles.map(p => ({ ...p, coherent: coherence(p).length === 0, issues: coherence(p), collides: colliding.has(p.id) }));
    const coherent = rows.filter(r => r.coherent).length;
    return (
      <div className="ps-scroll">
        <div className="ps-health-summary">
          <HealthChip label="配置" value={rows.length} />
          <HealthChip label="一致" value={`${coherent}/${rows.length}`} color={T.mint} />
          <HealthChip label="带代理" value={rows.filter(r => r.proxy).length} color={T.lilac} />
          <HealthChip label="共享指纹" value={colliding.size} color={colliding.size ? T.amber : T.mint} />
        </div>
        <div className="ps-hint"><Activity size={12} /> 启动引擎（<code>persona serve</code>）可获得在线信任评分、DNS/代理状态与预热计划。当前显示基于示例配置推导的一致性与指纹冲突。</div>
        <table className="ps-table" style={{ marginTop: 12 }}>
          <thead><tr><th>配置</th><th>引擎</th><th>操作系统</th><th>一致性</th><th>代理</th></tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={r.id || i} className={r.collides ? "ps-attention" : ""}>
              <td>{r.name}{r.collides && <SharedTag />}</td>
              <td className="ps-mono dim">{r.engine || "—"}</td>
              <td><span className="ps-os">{r.os}</span></td>
              <td>{r.coherent ? <span className="ps-check ok" style={{ padding: 0, background: "none" }}><Check size={12} /> 一致</span>
                : <span className="ps-check" style={{ padding: 0, background: "none" }}><ShieldAlert size={12} /> {r.issues.length} 个问题</span>}</td>
              <td className="ps-mono">{r.proxy ? (r.proxy.country || r.proxy.host) : "—"}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    );
  }

  const rows = data?.profiles || [];
  const s = data?.summary || {};
  const act = async (id, label, fn) => {
    setBusy(b => ({ ...b, [id]: label }));
    try { await fn(); await load(); await refresh(); }
    catch (e) { toast.error(`${label} 失败: ` + e.message); }
    setBusy(b => { const n = { ...b }; delete n[id]; return n; });
  };

  return (
    <div className="ps-scroll">
      <div className="ps-health-summary">
        <HealthChip label="配置" value={s.total ?? "—"} />
        <HealthChip label="一致" value={`${s.coherent ?? 0}/${s.total ?? 0}`} color={T.mint} />
        <HealthChip label="带代理" value={`${s.withProxy ?? 0}/${s.total ?? 0}`} color={T.lilac} />
        <HealthChip label="已计划" value={s.scheduled ?? 0} color={T.violet} />
        <HealthChip label="共享指纹" value={s.colliding ?? 0} color={s.colliding ? T.amber : T.mint} />
        {(() => { const bad = rows.filter(r => r.session && (r.session.status === "stale" || r.session.status === "expiring")).length;
          return <HealthChip label="会话提醒" value={bad} color={bad ? T.amber : T.mint} />; })()}
        <HealthChip label="需注意" value={s.needsAttention ?? 0} color={s.needsAttention ? T.amber : T.mint} />
        <div style={{ flex: 1 }} />
        <button className="ps-btn ghost sm" onClick={load}><RefreshCw size={13} /> 刷新</button>
      </div>

      {rows.length === 0
        ? <div className="ps-empty"><Activity size={26} color={T.dim} /><div>还没有配置。</div></div>
        : (
          <table className="ps-table">
            <thead><tr>
              <th>配置</th><th>引擎</th><th>一致性</th><th>代理</th>
              <th>信任</th><th>会话</th><th>预热</th><th>最近活动</th>
              <th style={{ width: 180, textAlign: "right" }}>操作</th>
            </tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id} className={"ps-rise" + (r.needsAttention ? " ps-attention" : "")}
                    style={{ animationDelay: `${Math.min(i, 12) * 28}ms` }}>
                  <td>
                    <button className="ps-linkish" onClick={() => setEditor(profiles.find(p => p.id === r.id) || null)}>{r.name}</button>
                    {r.status === "running" && <span className="ps-runtag">在线</span>}
                    {r.collides && <SharedTag />}
                  </td>
                  <td className="ps-mono dim">{r.engine}</td>
                  <td>{r.coherent
                    ? <span style={{ color: T.mint, display: "inline-flex", gap: 5, alignItems: "center" }}><Check size={13} /> 正常</span>
                    : <span style={{ color: T.amber, display: "inline-flex", gap: 5, alignItems: "center" }} title={(r.issues || []).join("; ")}><ShieldAlert size={13} /> {r.issues.length}</span>}</td>
                  <td className="ps-mono">{r.proxy?.set ? (r.proxy.country || r.proxy.type || "set") : <span className="dim">无</span>}</td>
                  <td><GradeBadge grade={r.trust?.grade} /></td>
                  <td>{r.session
                    ? <span className={"ps-pill sess " + r.session.status}
                        title={(r.session.logins || []).length ? "在线: " + r.session.logins.join(", ") : "没有已知的在线登录"}>
                        {SESS_LABEL[r.session.status] || r.session.status}
                      </span>
                    : <span className="dim">—</span>}</td>
                  <td className="ps-mono dim">{r.schedule
                    ? <span title={`${r.schedule.preset}, 每 ${r.schedule.everyHours} 小时`} style={{ color: r.schedule.enabled ? T.lilac : T.dim }}><Clock size={11} /> {r.schedule.everyHours}h</span>
                    : "—"}</td>
                  <td className="ps-mono dim">{r.lastActive}</td>
                  <td>
                    <div className="ps-actions">
                      <button title="运行信任检测" className="run" disabled={!!busy[r.id] || r.status === "running"}
                        onClick={() => act(r.id, "信任检测", () => api.trust(r.id))}>
                        {busy[r.id] === "信任检测" ? <RefreshCw size={13} className="ps-spin" /> : <ShieldCheck size={13} />}
                      </button>
                      <button title="自动校准到等级 A" className="run" disabled={!!busy[r.id] || r.status === "running"}
                        onClick={() => act(r.id, "自动校准", () => api.align(r.id))}>
                        {busy[r.id] === "自动校准" ? <RefreshCw size={13} className="ps-spin" /> : <Sparkles size={13} />}
                      </button>
                      <button title="检查会话健康" className="run" disabled={!!busy[r.id] || r.status === "running"}
                        onClick={() => act(r.id, "会话检查", () => api.sessionCheck(r.id))}>
                        {busy[r.id] === "会话检查" ? <RefreshCw size={13} className="ps-spin" /> : <Cookie size={13} />}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      <div className="ps-hint"><Activity size={12} /> 一致性与代理从每个配置即时读取；<b style={{ color: T.text }}>信任评分是最近一次测量值</b>（在线检查会打开真实浏览器）。用 <ShieldCheck size={11} /> 给配置打分，用 <Sparkles size={11} /> 自动校准到等级 A。需要关注的行（不一致、C/D 等级，或 <Link2 size={11} /> 共享指纹）会被高亮——重新生成共享指纹对中的一侧，以免账号被关联。</div>
    </div>
  );
}

function HealthChip({ label, value, color }) {
  return (
    <div className="ps-hchip">
      <span className="ps-hchip-val" style={color ? { color } : undefined}>{value}</span>
      <span className="ps-hchip-label">{label}</span>
    </div>
  );
}

// Small "shared FP" flag for a profile that isn't fingerprint-unique.
function SharedTag() {
  return (
    <span className="ps-shared" title="与另一个配置共享指纹——存在关联风险">
      <Link2 size={10} /> 共享指纹
    </span>
  );
}

// Demo-mode fingerprint collision: which profiles look like the same device.
// Mirrors engine/collision.py's signature over the fields the sample data has.
function fpSignature(p) {
  return [p.os, p.userAgent, p.screen, p.cores, p.memory, p.webglRenderer].join("|");
}
function collidingIds(profiles) {
  const bySig = {};
  for (const p of profiles) (bySig[fpSignature(p)] ||= []).push(p.id);
  const out = new Set();
  for (const ids of Object.values(bySig)) if (ids.length > 1) ids.forEach(id => out.add(id));
  return out;
}

function ProxiesView({ profiles, live, refresh }) {
  const [pool, setPool] = useState([]);
  const [importOpen, setImportOpen] = useState(false);
  const [testing, setTesting] = useState(new Set());
  const [busy, setBusy] = useState("");

  const load = async () => { try { setPool(await api.listProxies()); } catch { /* offline */ } };
  useEffect(() => { if (live) load(); }, [live]);

  // Demo mode: no engine, so show the proxies derived from profiles, read-only.
  if (!live) {
    const derived = Object.values(profiles.filter(p => p.proxy).reduce((m, p) => {
      const k = p.proxy.host; (m[k] ||= { ...p.proxy, used: 0 }).used++; return m;
    }, {}));
    return (
      <div className="ps-scroll">
        <div className="ps-toolbar" style={{ paddingLeft: 0, paddingRight: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: T.muted }}>代理池</div>
        </div>
        <div className="ps-hint"><Globe size={12} /> 启动引擎（<code>persona serve</code>）以导入、测试并分配真实代理池。当前显示各配置正在使用的代理。</div>
        {derived.length > 0 && (
          <table className="ps-table" style={{ marginTop: 12 }}>
            <thead><tr><th>主机</th><th>类型</th><th>国家</th><th>使用数</th></tr></thead>
            <tbody>{derived.map((x, i) => (
              <tr key={i}><td className="ps-mono">{x.host}:{x.port}</td><td><span className="ps-os">{x.type}</span></td><td className="ps-mono">{x.country}</td><td className="ps-mono dim">{x.used}</td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
    );
  }

  const testOne = async (id) => {
    setTesting(s => new Set(s).add(id));
    try { await api.testProxy(id); await load(); }
    catch (e) { toast.error("测试失败: " + e.message); }
    setTesting(s => { const n = new Set(s); n.delete(id); return n; });
  };
  const testAll = async () => {
    setBusy("test");
    for (const p of pool) { try { await api.testProxy(p.id); } catch { /* keep going */ } }
    await load(); setBusy("");
  };
  const del = async (id) => { try { await api.deleteProxy(id); await load(); } catch (e) { toast.error(e.message); } };
  const assign = async () => {
    if (!pool.length) return;
    if (!confirm(`将这 ${pool.length} 个代理按轮询分配到全部 ${profiles.length} 个配置？每个配置的区域/时区将对齐到其代理所在国家。`)) return;
    setBusy("assign");
    try { const r = await api.assignProxies(); toast.success(`已为 ${r.assigned} 个配置分配代理。`); await refresh(); }
    catch (e) { toast.error("分配失败: " + e.message); }
    setBusy("");
  };

  const okCount = pool.filter(p => p.status === "ok").length;
  return (
    <div className="ps-scroll">
      <div className="ps-toolbar" style={{ paddingLeft: 0, paddingRight: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: T.muted }}>
          代理池 <span className="ps-mono dim">· {pool.length} 总计{okCount ? ` · ${okCount} 在线` : ""}</span>
        </div>
        <div style={{ flex: 1 }} />
        <button className="ps-btn ghost sm" disabled={!pool.length || busy === "test"} onClick={testAll}>
          {busy === "test" ? <><RefreshCw size={13} className="ps-spin" /> 测试中…</> : <><Wifi size={13} /> 测试全部</>}
        </button>
        <button className="ps-btn ghost sm" disabled={!pool.length || !profiles.length || busy === "assign"} onClick={assign}>
          {busy === "assign" ? <><RefreshCw size={13} className="ps-spin" /> 分配中…</> : <><ArrowRight size={13} /> 分配到配置</>}
        </button>
        <button className="ps-btn primary sm" onClick={() => setImportOpen(true)}><Plus size={13} /> 导入代理</button>
      </div>

      {pool.length === 0
        ? <div className="ps-empty"><Globe size={26} color={T.dim} /><div>还没有代理。</div>
            <button className="ps-btn primary sm" onClick={() => setImportOpen(true)}><Plus size={14} /> 导入代理</button></div>
        : (
          <table className="ps-table">
            <thead><tr><th>主机</th><th>类型</th><th>国家</th><th>认证</th><th>状态</th><th style={{ width: 120, textAlign: "right" }}>操作</th></tr></thead>
            <tbody>
              {pool.map((x, i) => (
                <tr key={x.id} className="ps-rise" style={{ animationDelay: `${Math.min(i, 12) * 28}ms` }}>
                  <td className="ps-mono">{x.host}:{x.port}</td>
                  <td><span className="ps-os">{x.type}</span></td>
                  <td className="ps-mono">{x.country || "—"}</td>
                  <td className="ps-mono dim">{x.user ? "user:•••" : "无"}</td>
                  <td><ProxyStatus p={x} /></td>
                  <td>
                    <div className="ps-actions">
                      <button title="测试" className="run" disabled={testing.has(x.id)} onClick={() => testOne(x.id)}>
                        {testing.has(x.id) ? <RefreshCw size={13} className="ps-spin" /> : <Wifi size={13} />}
                      </button>
                      <button title="删除" className="del" onClick={() => del(x.id)}><Trash2 size={13} /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      <div className="ps-hint"><Globe size={12} /> 导入一份列表、测试哪些在线，然后 <b style={{ color: T.text }}>分配到配置</b> 会轮询分发，并把每个配置的区域/时区对齐到其代理国家。健康检查走 HTTP(S)；SOCKS 代理在你运行配置的代理测试时才测试。</div>

      {importOpen && <ImportProxiesModal onClose={() => setImportOpen(false)} onImport={async (text) => {
        const r = await api.addProxies(text); await load(); return r;
      }} />}
    </div>
  );
}

function ImportProxiesModal({ onClose, onImport }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const lines = text.split("\n").filter(l => l.trim() && !l.trim().startsWith("#")).length;
  const submit = async () => {
    setBusy(true);
    try { const r = await onImport(text); toast.success(`已添加 ${r.added} 个代理。代理池现有 ${r.total} 个。`); onClose(); }
    catch (e) { toast.error("导入失败: " + e.message); setBusy(false); }
  };
  return (
    <div className="ps-overlay center" onClick={busy ? undefined : onClose}>
      <div className="ps-modal ps-pop" onClick={e => e.stopPropagation()} style={{ maxWidth: 540 }}>
        <div className="ps-drawer-h">
          <div><div className="ps-eyebrow">代理池</div><div className="ps-drawer-title">导入代理</div></div>
          <button className="ps-x" onClick={onClose} disabled={busy}><X size={18} /></button>
        </div>
        <div style={{ padding: 20 }}>
          <Field label="每行粘贴一个代理">
            <textarea className="ps-in mono" rows={9} value={text} onChange={e => setText(e.target.value)}
              placeholder={"host:port\nhost:port:user:pass\nuser:pass@host:port\nhttp://user:pass@host:port\nsocks5://host:port\nhost:port:user:pass:US"} />
          </Field>
          <label className={"ps-btn ghost sm" + (busy ? " disabled" : "")} style={{ marginTop: 8 }}>
            <Upload size={13} /> 从文件加载
            <input type="file" accept=".txt,.csv,.json" style={{ display: "none" }} disabled={busy}
              onChange={async e => { const f = e.target.files?.[0]; if (f) setText(await f.text()); e.target.value = ""; }} />
          </label>
          <div className="ps-hint"><Server size={12} /> 支持 <code>host:port</code>、<code>host:port:user:pass</code>、<code>user:pass@host:port</code>、<code>scheme://…</code>，可带可选的结尾国家代码。{lines > 0 ? <b style={{ color: T.text }}>已检测到 {lines} 行。</b> : ""}</div>
        </div>
        <div className="ps-drawer-foot">
          <button className="ps-btn ghost" onClick={onClose} disabled={busy}>取消</button>
          <button className="ps-btn primary" onClick={submit} disabled={busy || !lines}>
            {busy ? <><RefreshCw size={15} className="ps-spin" /> 导入中…</> : <><Plus size={15} /> 添加 {lines || ""} 个代理</>}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---- Automation view --------------------------------------------- */
const CDP_LANGS = ["Playwright", "Puppeteer", "Selenium"];
function cdpSnippet(lang, port) {
  const base = `http://127.0.0.1:${port}`;
  if (lang === "Puppeteer")
    return `const browser = await puppeteer.connect({ browserURL: "${base}" });\nconst [page] = await browser.pages();`;
  if (lang === "Selenium")
    return `from selenium import webdriver\nopts = webdriver.ChromeOptions()\nopts.add_experimental_option("debuggerAddress", "127.0.0.1:${port}")\ndriver = webdriver.Chrome(options=opts)`;
  return `from playwright.sync_api import sync_playwright\npw = sync_playwright().start()\nbrowser = pw.chromium.connect_over_cdp("${base}")\npage = browser.contexts[0].pages[0]`;
}

function AutomationView({ profiles, live, refresh }) {
  const [info, setInfo] = useState({});     // pid -> { port, wsUrl, snippets }
  const [busy, setBusy] = useState("");
  const [lang, setLang] = useState("Playwright");
  const [copied, setCopied] = useState("");
  const [headless, setHeadless] = useState(false);
  const CHROMIUM = ["cloak", "patchright", "playwright"];

  const copy = (text, key) => {
    navigator.clipboard?.writeText(text);
    setCopied(key); setTimeout(() => setCopied(c => (c === key ? "" : c)), 1200);
  };
  const attach = async (id) => {
    setBusy(id);
    try {
      const r = await api.attach(id, headless);
      setInfo(m => ({ ...m, [id]: r }));
      toast.success(`已在 :${r.port} 附加${r.headless ? "（无头）" : ""}`);
      await refresh();
    } catch (e) { toast.error("附加失败: " + e.message); }
    setBusy("");
  };
  const detach = async (id) => {
    setBusy(id);
    try { await api.stop(id); setInfo(m => { const n = { ...m }; delete n[id]; return n; }); await refresh(); }
    catch (e) { toast.error("分离失败: " + e.message); }
    setBusy("");
  };

  const intro = (
    <div className="ps-hint"><Zap size={12} /> Persona 以该身份打开浏览器；你的脚本通过 Chrome DevTools 协议 <b style={{ color: T.text }}>附加到同一个窗口</b>——因此会话、Cookie、代理与指纹都保持原样。（你自己启动的自动化浏览器不会被伪装。）仅用于 Chromium 引擎——<code>cloak</code>、<code>patchright</code>、<code>playwright</code>。</div>
  );

  // Demo mode: no engine to attach to, so show how it works with the CLI and a
  // static example.
  if (!live) {
    return (
      <div className="ps-scroll">
        {intro}
        <div className="ps-cdp" style={{ marginTop: 12 }}>
          <div className="ps-cdp-h"><Server size={13} /> 启动引擎，然后附加</div>
          <pre className="ps-code">persona attach acct-01 --port 9222</pre>
          <div className="ps-lang-tabs">{CDP_LANGS.map(l => (
            <button key={l} className={"ps-chip" + (lang === l ? " on" : "")} onClick={() => setLang(l)}>{l}</button>
          ))}</div>
          <pre className="ps-code">{cdpSnippet(lang, 9222)}</pre>
        </div>
        <div className="ps-hint"><Activity size={12} /> 启动 <code>persona serve</code> 即可从这里一键附加一个真实配置。</div>
      </div>
    );
  }

  return (
    <div className="ps-scroll">
      {intro}
      <label className="ps-hcheck">
        <input type="checkbox" checked={headless} onChange={e => setHeadless(e.target.checked)} />
        <span>无头——无可见窗口附加（用于服务器 / CI）</span>
      </label>
      {profiles.length === 0
        ? <div className="ps-empty"><Zap size={26} color={T.dim} /><div>还没有可附加的配置。</div></div>
        : (
          <table className="ps-table" style={{ marginTop: 12 }}>
            <thead><tr>
              <th>配置</th><th>引擎</th><th>状态</th>
              <th style={{ width: 160, textAlign: "right" }}>自动化</th>
            </tr></thead>
            <tbody>
              {profiles.map((p, i) => {
                const canAttach = CHROMIUM.includes(p.engine || "playwright");
                const conn = info[p.id];
                const attachedHere = !!conn;
                const running = p.status === "running";
                return (
                  <React.Fragment key={p.id}>
                    <tr className={"ps-rise" + (attachedHere ? " sel" : "")} style={{ animationDelay: `${Math.min(i, 12) * 28}ms` }}>
                      <td className="ps-pname">{p.name}</td>
                      <td><span className="ps-engine-chip">{ENGINE_META[p.engine]?.label || p.engine || "Playwright"}</span></td>
                      <td>{attachedHere
                        ? <span style={{ color: T.mint, display: "inline-flex", gap: 5, alignItems: "center" }}><Circle size={9} /> 已附加 :{conn.port}</span>
                        : running ? <span className="ps-mono dim">运行中</span> : <span className="ps-mono dim">已停止</span>}</td>
                      <td>
                        <div className="ps-actions" style={{ justifyContent: "flex-end" }}>
                          {attachedHere
                            ? <button className="danger" title="关闭已附加的浏览器" disabled={busy === p.id}
                                onClick={() => detach(p.id)}>{busy === p.id ? <RefreshCw size={13} className="ps-spin" /> : <Square size={13} />} 分离</button>
                            : <button className="run" disabled={!canAttach || running || busy === p.id}
                                title={!canAttach ? "此引擎没有 DevTools——请切换到 cloak/patchright/playwright"
                                       : running ? "请先停止该配置" : "以 CDP 端口打开"}
                                onClick={() => attach(p.id)}>{busy === p.id ? <RefreshCw size={13} className="ps-spin" /> : <Zap size={13} />} 附加</button>}
                        </div>
                      </td>
                    </tr>
                    {attachedHere && (
                      <tr className="ps-cdp-row"><td colSpan={4}>
                        <div className="ps-cdp">
                          <div className="ps-cdp-h"><Server size={13} /> 连接你的自动化
                            <span style={{ flex: 1 }} />
                            <button className="ps-copy" onClick={() => copy(`http://127.0.0.1:${conn.port}`, p.id + "url")}>
                              <Clipboard size={12} /> {copied === p.id + "url" ? "已复制" : `127.0.0.1:${conn.port}`}</button>
                          </div>
                          <div className="ps-lang-tabs">{CDP_LANGS.map(l => (
                            <button key={l} className={"ps-chip" + (lang === l ? " on" : "")} onClick={() => setLang(l)}>{l}</button>
                          ))}</div>
                          <div className="ps-code-wrap">
                            <pre className="ps-code">{cdpSnippet(lang, conn.port)}</pre>
                            <button className="ps-copy floaty" onClick={() => copy(cdpSnippet(lang, conn.port), p.id + lang)}>
                              <Clipboard size={12} /> {copied === p.id + lang ? "已复制" : "复制"}</button>
                          </div>
                        </div>
                      </td></tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}
    </div>
  );
}

/* ---- Command palette (⌘K) ---------------------------------------- */
function CommandPalette({ onClose, profiles, setView, setEditor, toggleRun, toggleTheme, newProfile }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef(null);
  useEffect(() => { inputRef.current?.focus(); }, []);

  const cmds = useMemo(() => {
    const nav = [
      ["前往配置", () => setView("profiles"), Layers],
      ["前往健康", () => setView("health"), Activity],
      ["前往引擎", () => setView("engines"), Blocks],
      ["前往代理", () => setView("proxies"), Globe],
      ["前往自动化", () => setView("automation"), Zap],
      ["前往文件夹", () => setView("folders"), FolderTree],
      ["前往设置", () => setView("settings"), Settings],
    ].map(([label, run, Ic]) => ({ label, run, Ic, group: "导航" }));
    const actions = [
      ["新建配置", () => newProfile(), Plus],
      ["切换浅色 / 深色主题", () => toggleTheme(), Sun],
    ].map(([label, run, Ic]) => ({ label, run, Ic, group: "操作" }));
    // Cap the per-profile commands so a 10k list doesn't build 20k entries.
    const profs = profiles.slice(0, 150).flatMap(p => ([
      { label: `打开 ${p.name}`, run: () => setEditor(p), Ic: Pencil, group: "配置" },
      { label: `${p.status === "running" ? "停止" : "启动"} ${p.name}`, run: () => toggleRun(p.id),
        Ic: p.status === "running" ? Square : Play, group: "配置" },
    ]));
    return [...nav, ...actions, ...profs];
  }, [profiles]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (s ? cmds.filter(c => c.label.toLowerCase().includes(s)) : cmds).slice(0, 40);
  }, [q, cmds]);
  useEffect(() => { setSel(0); }, [q]);

  const runAt = (i) => { const c = filtered[i]; if (c) { c.run(); onClose(); } };
  const onKey = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel(s => Math.min(s + 1, filtered.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel(s => Math.max(s - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); runAt(sel); }
  };

  return (
    <div className="ps-cmd-scrim" onClick={onClose}>
      <div className="ps-cmd" onClick={e => e.stopPropagation()}>
        <div className="ps-cmd-in">
          <Search size={16} color={T.dim} />
          <input ref={inputRef} value={q} onChange={e => setQ(e.target.value)} onKeyDown={onKey}
            placeholder="搜索命令与配置…" />
          <kbd className="ps-kbd">esc</kbd>
        </div>
        <div className="ps-cmd-list">
          {filtered.length === 0 && <div className="ps-cmd-empty">无匹配</div>}
          {filtered.map((c, i) => (
            <button key={i} className={"ps-cmd-item" + (i === sel ? " on" : "")}
              onMouseEnter={() => setSel(i)} onClick={() => runAt(i)}>
              <c.Ic size={15} />
              <span style={{ flex: 1, textAlign: "left" }}>{c.label}</span>
              <span className="ps-cmd-group">{c.group}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---- Folders manager --------------------------------------------- */
function FoldersView({ folders, profiles, onOpen, onCreate, onRename, onDelete }) {
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState(null);   // folder being renamed
  const [draft, setDraft] = useState("");
  const [confirm, setConfirm] = useState(null);    // folder pending delete

  const stat = (name) => {
    const inF = profiles.filter(p => p.folder === name);
    return {
      total: inF.length,
      running: inF.filter(p => p.status === "running").length,
      coherent: inF.filter(p => coherence(p).length === 0).length,
    };
  };
  const submitNew = () => { const n = newName.trim(); if (n) { onCreate(n); setNewName(""); } };
  const commitRename = () => { if (editing) onRename(editing, draft); setEditing(null); setDraft(""); };

  return (
    <div className="ps-scroll">
      <div className="ps-view-head">
        <div>
          <h2 className="ps-view-title">文件夹</h2>
          <p className="ps-view-sub">按客户、平台或项目对配置分组。重命名或删除文件夹会移动其中的配置——不会删除任何东西。</p>
        </div>
        <div className="ps-newfold">
          <FolderPlus size={15} color={T.muted} />
          <input className="ps-in" placeholder="新文件夹名称" value={newName}
            onChange={e => setNewName(e.target.value)}
            onKeyDown={e => e.key === "Enter" && submitNew()} />
          <button className="ps-btn primary sm" onClick={submitNew}><Plus size={14} /> 添加</button>
        </div>
      </div>

      <div className="ps-fold-grid">
        {folders.length === 0 && (
          <div className="ps-empty" style={{ gridColumn: "1/-1", padding: 48 }}>
            <div className="ps-empty-ic"><FolderTree size={26} color={T.violet} /></div>
            <div style={{ color: T.muted, fontSize: 13 }}>还没有文件夹——在上方添加一个。</div>
          </div>
        )}
        {folders.map(f => {
          const s = stat(f);
          return (
            <div key={f} className="ps-fold-card">
              <div className="ps-fold-top">
                <div className="ps-fold-ic"><FolderTree size={16} color={T.violet} /></div>
                {editing === f ? (
                  <input autoFocus className="ps-in sm" value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") commitRename(); if (e.key === "Escape") { setEditing(null); setDraft(""); } }}
                    onBlur={commitRename} />
                ) : (
                  <button className="ps-fold-name" onClick={() => onOpen(f)} title="在配置中打开">{f}</button>
                )}
              </div>
              <div className="ps-fold-stats">
                <span><b>{s.total}</b> 个配置</span>
                {s.running > 0 && <span className="ps-fold-run"><Circle size={7} fill={T.mint} color={T.mint} /> {s.running} 运行中</span>}
                <span className="ps-fold-coh"><ShieldCheck size={12} /> {s.coherent}/{s.total}</span>
              </div>
              <div className="ps-fold-actions">
                <button className="ps-btn ghost sm" onClick={() => onOpen(f)}>打开 <ArrowRight size={13} /></button>
                <div style={{ flex: 1 }} />
                <button className="ps-iconbtn sm" title="重命名" onClick={() => { setEditing(f); setDraft(f); }}><Pencil size={13} /></button>
                {confirm === f ? (
                  <button className="ps-btn danger sm" onClick={() => { onDelete(f); setConfirm(null); }} onMouseLeave={() => setConfirm(null)}>确认？</button>
                ) : (
                  <button className="ps-iconbtn sm danger" title="删除文件夹" onClick={() => setConfirm(f)}><Trash2 size={13} /></button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ---- Settings ---------------------------------------------------- */
function SettingsView({ live, config, engines, defaultEngine, onChangeEngine, palette, toggleTheme, counts }) {
  return (
    <div className="ps-scroll">
      <div className="ps-view-head">
        <div>
          <h2 className="ps-view-title">设置</h2>
          <p className="ps-view-sub">新配置的默认值、外观，以及 Persona 存放数据的位置。</p>
        </div>
      </div>

      <div className="ps-set-grid">
        <div className="ps-set-card">
          <div className="ps-set-h"><Palette size={15} color={T.violet} /> 外观</div>
          <div className="ps-set-row">
            <div>
              <div className="ps-set-label">主题</div>
              <div className="ps-set-note">在整个控制台深浅色之间切换。</div>
            </div>
            <button className="ps-btn ghost" onClick={toggleTheme}>
              {palette === "light" ? <><Moon size={14} /> 深色</> : <><Sun size={14} /> 浅色</>}
            </button>
          </div>
        </div>

        <div className="ps-set-card">
          <div className="ps-set-h"><Blocks size={15} color={T.violet} /> 默认启动引擎</div>
          <div className="ps-set-note" style={{ marginBottom: 12 }}>每个新配置都从该引擎开始——你仍可按配置单独更改。</div>
          <div className="ps-seg wrap">
            {ENGINE_ORDER.map(en => (
              <button key={en} className={defaultEngine === en ? "on" : ""} onClick={() => onChangeEngine(en)}
                title={engines && engines[en] === false ? "未安装" : ""}>
                {ENGINE_META[en].label}{ENGINE_META[en].recommended ? " ★" : ""}
                {engines && engines[en] === false && <span className="ps-set-missing"> · 未安装</span>}
              </button>
            ))}
          </div>
        </div>

        <div className="ps-set-card">
          <div className="ps-set-h"><HardDrive size={15} color={T.violet} /> 存储</div>
          {live && config?.root ? (
            <>
              <div className="ps-set-label">数据位置</div>
              <pre className="ps-code" style={{ marginTop: 6 }}>{config.root}</pre>
              <div className="ps-set-note" style={{ marginTop: 8 }}>配置、会话、代理与设置都存放在这台机器的这里。备份此文件夹即可把所有内容迁移到另一台电脑。</div>
            </>
          ) : (
            <div className="ps-set-note">连接引擎（<code>persona serve</code>）以查看数据存储位置。演示模式下不会写入磁盘。</div>
          )}
          <div className="ps-set-counts">
            <span><b>{counts.profiles}</b> 个配置</span>
            <span><b>{counts.folders}</b> 个文件夹</span>
            <span><b>{counts.proxies}</b> 个代理</span>
          </div>
        </div>

        <div className="ps-set-card">
          <div className="ps-set-h"><Info size={15} color={T.violet} /> 关于</div>
          <div className="ps-set-row">
            <div className="ps-set-label">Persona Studio</div>
            <span className="ps-pill" style={{ background: T.violetDim, color: T.lilac }}>v{config?.version || "0.1.0"}</span>
          </div>
          <div className="ps-set-note" style={{ marginTop: 6 }}>开源、自托管的反检测浏览器与配置管理器。{live ? "引擎已连接。" : "正在以演示模式运行——启动 persona serve 以进入在线模式。"}</div>
        </div>
      </div>
    </div>
  );
}

function Placeholder({ view }) {
  const map = {
    team: [Users, "团队", "邀请成员、设置角色，并安全地共享配置。"],
  };
  const [Ic, title, desc] = map[view] || [Boxes, "即将上线", ""];
  return (
    <div className="ps-scroll">
      <div className="ps-empty" style={{ marginTop: 48 }}>
        <div className="ps-empty-ic"><Ic size={26} color={T.violet} /></div>
        <div style={{ fontSize: 16, fontWeight: 600, fontFamily: FONT.display }}>{title}</div>
        <div style={{ color: T.muted, fontSize: 13, maxWidth: 360, textAlign: "center", lineHeight: 1.6 }}>{desc}</div>
        <span className="ps-pill" style={{ background: T.violetDim, color: T.lilac }}>在路线图上</span>
      </div>
    </div>
  );
}

/* ---- form atoms -------------------------------------------------- */
const Field = ({ label, children }) => (<label className="ps-field"><span className="ps-flabel">{label}</span>{children}</label>);
const Row = ({ children }) => <div className="ps-row">{children}</div>;
const SectionLabel = ({ icon, text }) => (<div className="ps-seclabel">{icon}<span>{text}</span><div className="ps-secline" /></div>);
const SectionHead = ({ icon, text, note }) => (
  <div className="ps-sechead"><span className="ps-sechead-ic">{icon}</span><span className="ps-sechead-t">{text}</span>{note && <span className="ps-sechead-n">{note}</span>}</div>
);
const Pick = ({ label, opts, val, on }) => (
  <div className="ps-field"><span className="ps-flabel">{label}</span>
    <div className="ps-seg">{opts.map(o => <button key={o} className={val === o ? "on" : ""} onClick={() => on(o)}>{o}</button>)}</div>
  </div>
);

/* ---- styles ------------------------------------------------------ */
// A function (not a const string) so it re-reads the live palette T on every
// render — that's what makes the light/dark toggle repaint the whole stylesheet.
const makeCss = () => `
* { box-sizing: border-box; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-thumb { background: ${T.line}; border-radius: 6px; }
::-webkit-scrollbar-thumb:hover { background: #33334f; }
::-webkit-scrollbar-track { background: transparent; }
::selection { background: ${T.violet}44; }
a { color: inherit; }

@keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes slidein { from { transform: translateX(28px); opacity: .3; } to { transform: none; opacity: 1; } }
@keyframes pop { from { transform: scale(.96) translateY(6px); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes pulsering { 0% { box-shadow: 0 0 0 0 ${T.mint}55; } 70% { box-shadow: 0 0 0 6px ${T.mint}00; } 100% { box-shadow: 0 0 0 0 ${T.mint}00; } }
@keyframes haloshift { 0%,100% { transform: rotate(0deg); } 50% { transform: rotate(180deg); } }
.ps-rise { animation: rise .42s cubic-bezier(.2,.7,.3,1) both; }

.ps-shell { display: flex; min-height: 100vh; }

/* sidebar */
.ps-side { width: 244px; flex-shrink: 0; background: linear-gradient(180deg, ${T.bg2}, ${T.bg}); border-right: 1px solid ${T.line}; display: flex; flex-direction: column; padding: 18px 13px; position: sticky; top: 0; height: 100vh; }
.ps-brand { display: flex; align-items: center; gap: 12px; padding: 4px 6px 20px; }
.ps-logo { position: relative; width: 36px; height: 36px; border-radius: 11px; background: linear-gradient(135deg, ${T.surface2}, ${T.surface}); display: flex; align-items: center; justify-content: center; overflow: hidden; box-shadow: 0 4px 18px rgba(0,0,0,.5); }
.ps-logo-glow { position: absolute; inset: -40%; background: conic-gradient(from 0deg, ${T.mint}00, ${T.mint}88, ${T.mint}00 40%); animation: haloshift 6s linear infinite; opacity: .5; }
.ps-brand-name { font-family: ${FONT.display}; font-weight: 700; font-size: 16px; letter-spacing: -.2px; }
.ps-brand-sub { font-size: 10px; color: ${T.dim}; letter-spacing: 3px; text-transform: uppercase; margin-top: 1px; }
.ps-nav { display: flex; flex-direction: column; gap: 3px; }
.ps-navitem { display: flex; align-items: center; gap: 11px; padding: 9px 11px; border-radius: 9px; border: none; background: transparent; color: ${T.muted}; font-size: 13px; font-weight: 500; cursor: pointer; transition: .14s; text-align: left; position: relative; }
.ps-navitem:hover { background: ${T.surface}; color: ${T.text}; }
.ps-navitem.active { background: ${T.surface2}; color: ${T.text}; box-shadow: inset 2px 0 0 ${T.violet}; }
.ps-nav-tag { position: absolute; right: 10px; font-size: 9px; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; color: ${T.bg}; background: ${T.mint}; padding: 1px 5px; border-radius: 5px; }
.ps-folders { margin-top: 22px; flex: 1; overflow-y: auto; }
.ps-folders-h { display: flex; align-items: center; font-size: 10px; letter-spacing: 1.6px; text-transform: uppercase; color: ${T.dim}; padding: 0 8px 8px; }
.ps-folder { display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 9px; border-radius: 8px; border: none; background: transparent; color: ${T.muted}; font-size: 12.5px; cursor: pointer; transition: .14s; }
.ps-folder:hover { background: ${T.surface}; color: ${T.text}; }
.ps-folder.active { color: ${T.lilac}; background: ${T.violetDim}; }
.ps-count { font-size: 11px; color: ${T.dim}; font-family: ${FONT.mono}; }
.ps-side-foot { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: ${T.muted}; padding: 11px 10px; margin-top: 8px; border-top: 1px solid ${T.lineSoft}; }
.ps-foot-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; background: ${T.grey}; }
.ps-side-foot.live .ps-foot-dot { background: ${T.mint}; animation: pulsering 2.4s infinite; }
.ps-side-foot.demo .ps-foot-dot { background: ${T.amber}; }
.ps-foot-ver { margin-left: auto; font-family: ${FONT.mono}; font-size: 10.5px; color: ${T.dim}; }

/* main */
.ps-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.ps-stats { display: flex; align-items: center; gap: 26px; padding: 18px 26px; border-bottom: 1px solid ${T.line}; background: ${T.bg2}; flex-wrap: wrap; }
.ps-stat { display: flex; align-items: center; gap: 11px; }
.ps-stat-ic { width: 34px; height: 34px; border-radius: 10px; background: ${T.surface}; border: 1px solid ${T.line}; display: flex; align-items: center; justify-content: center; }
.ps-stat-ic.pulse { animation: pulsering 2.4s infinite; }
.ps-stat-val { font-size: 19px; font-weight: 700; font-family: ${FONT.display}; letter-spacing: -.3px; }
.ps-stat-label { font-size: 10.5px; color: ${T.dim}; text-transform: uppercase; letter-spacing: 1.2px; margin-top: 1px; }

.ps-btn { display: inline-flex; align-items: center; gap: 7px; border-radius: 10px; padding: 9px 15px; font-size: 13px; font-weight: 600; cursor: pointer; border: 1px solid transparent; transition: .14s; font-family: inherit; }
.ps-btn.sm { padding: 7px 11px; font-size: 12px; }
.ps-btn.primary { background: linear-gradient(135deg, ${T.violet}, ${T.violetDeep}); color: ${T.bg}; box-shadow: 0 3px 14px ${T.violet}33; }
.ps-btn.primary:hover { filter: brightness(1.08); transform: translateY(-1px); }
.ps-btn.primary:active { transform: none; }
.ps-btn.primary:disabled { opacity: .4; cursor: not-allowed; box-shadow: none; transform: none; }
.ps-btn.ghost { background: ${T.surface}; border-color: ${T.line}; color: ${T.text}; }
.ps-btn.ghost:hover { background: ${T.surface2}; border-color: #33334f; }

.ps-toolbar { display: flex; align-items: center; gap: 12px; padding: 16px 26px; }
.ps-search { display: flex; align-items: center; gap: 8px; background: ${T.surface}; border: 1px solid ${T.line}; border-radius: 10px; padding: 9px 12px; width: 320px; max-width: 42vw; transition: .14s; }
.ps-search:focus-within { border-color: ${T.violet}; box-shadow: 0 0 0 3px ${T.violet}22; }
.ps-search input { background: transparent; border: none; outline: none; color: ${T.text}; font-size: 13px; width: 100%; font-family: inherit; }
.ps-crumb { display: flex; align-items: center; gap: 6px; font-size: 12px; color: ${T.muted}; }
.ps-bulkbar { display: flex; align-items: center; gap: 8px; font-size: 12px; color: ${T.muted}; background: ${T.surface}; padding: 5px 8px 5px 12px; border-radius: 9px; border: 1px solid ${T.line}; }
.ps-bulkbar button { display: flex; align-items: center; gap: 5px; border: none; background: ${T.violetDim}; color: ${T.lilac}; padding: 5px 9px; border-radius: 7px; font-size: 12px; cursor: pointer; font-family: inherit; }
.ps-bulkbar button.danger { background: transparent; color: ${T.red}; }

.ps-scroll { flex: 1; overflow: auto; padding: 8px 26px 28px; }

/* table */
.ps-table { width: 100%; border-collapse: separate; border-spacing: 0; }
.ps-table th { text-align: left; font-size: 10.5px; letter-spacing: 1px; text-transform: uppercase; color: ${T.dim}; font-weight: 600; padding: 11px 13px; border-bottom: 1px solid ${T.line}; position: sticky; top: 0; background: ${T.bg}; z-index: 1; }
.ps-table th:last-child { text-align: right; }
.ps-table td { padding: 13px; border-bottom: 1px solid ${T.lineSoft}; vertical-align: middle; }
.ps-table tbody tr { transition: background .14s; }
.ps-table tbody tr:hover td { background: ${T.bg2}; }
.ps-table tr.sel td { background: ${T.violetDim}; }
.ps-name { display: flex; align-items: center; gap: 12px; }
.ps-pname { font-weight: 600; font-size: 13px; }
.ps-status { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.ps-status.running { background: ${T.mint}; animation: pulsering 2.4s infinite; }
.ps-status.stopped { background: ${T.grey}; }
.ps-tags { display: flex; gap: 4px; margin-top: 4px; flex-wrap: wrap; }
.ps-tag { font-size: 10px; color: ${T.muted}; background: ${T.surface}; border: 1px solid ${T.line}; padding: 1px 6px; border-radius: 5px; }
.ps-tag.clickable { cursor: pointer; transition: border-color .15s, color .15s; }
.ps-tag.clickable:hover { color: ${T.text}; border-color: ${T.violet}; }
.ps-tag.on { color: ${T.bg}; background: ${T.violet}; border-color: ${T.violet}; }
.ps-shared { display: inline-flex; align-items: center; gap: 3px; margin-left: 8px; font-size: 9px; font-weight: 700; letter-spacing: .4px; text-transform: uppercase; color: ${T.amber}; background: ${T.amberDim || "rgba(240,180,80,.14)"}; padding: 1px 6px; border-radius: 5px; vertical-align: middle; }
.ps-cdp-row td { padding: 0 !important; background: none; }
.ps-cdp { margin: 2px 0 14px; border: 1px solid ${T.line}; border-radius: 10px; background: ${T.surface}; padding: 14px; }
.ps-cdp-h { display: flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 600; color: ${T.muted}; margin-bottom: 10px; }
.ps-lang-tabs { display: flex; gap: 6px; margin-bottom: 10px; }
.ps-code-wrap { position: relative; }
.ps-code { font-family: ${FONT.mono}; font-size: 12px; line-height: 1.55; color: ${T.text}; background: ${T.bg}; border: 1px solid ${T.line}; border-radius: 8px; padding: 12px 14px; margin: 0; overflow-x: auto; white-space: pre; }
.ps-copy { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-family: ${FONT.mono}; color: ${T.lilac}; background: ${T.violetDim}; border: 1px solid ${T.line}; border-radius: 6px; padding: 3px 9px; cursor: pointer; transition: color .15s, border-color .15s; }
.ps-copy:hover { color: ${T.text}; border-color: ${T.violet}; }
.ps-copy.floaty { position: absolute; top: 8px; right: 8px; }
.ps-hcheck { display: inline-flex; align-items: center; gap: 8px; margin: 12px 0 2px; font-size: 12px; color: ${T.muted}; cursor: pointer; }

.ps-iconbtn { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; border-radius: 9px; border: 1px solid ${T.line}; background: ${T.surface}; color: ${T.muted}; cursor: pointer; transition: color .15s, border-color .15s; }
.ps-iconbtn:hover { color: ${T.text}; border-color: ${T.violet}; }

.ps-toaster { position: fixed; top: 18px; right: 18px; display: flex; flex-direction: column; gap: 10px; z-index: 1000; }
.ps-toast { display: flex; align-items: center; gap: 10px; min-width: 240px; max-width: 380px; padding: 11px 14px; border-radius: 10px; font-size: 13px; font-weight: 500; color: ${T.text}; background: ${T.surface2}; border: 1px solid ${T.line}; box-shadow: 0 10px 30px rgba(0,0,0,.35); cursor: pointer; animation: toastIn .22s ease; }
.ps-toast.success { border-left: 3px solid ${T.mint}; } .ps-toast.success svg { color: ${T.mint}; }
.ps-toast.error { border-left: 3px solid ${T.red}; } .ps-toast.error svg { color: ${T.red}; }
.ps-toast.info { border-left: 3px solid ${T.violet}; } .ps-toast.info svg { color: ${T.lilac}; }
@keyframes toastIn { from { opacity: 0; transform: translateX(20px); } to { opacity: 1; transform: none; } }

.ps-cmd-scrim { position: fixed; inset: 0; background: rgba(0,0,0,.5); backdrop-filter: blur(2px); display: flex; align-items: flex-start; justify-content: center; padding-top: 12vh; z-index: 1100; animation: cmdFade .12s ease; }
@keyframes cmdFade { from { opacity: 0; } to { opacity: 1; } }
.ps-cmd { width: min(560px, 92vw); background: ${T.bg2}; border: 1px solid ${T.line}; border-radius: 14px; box-shadow: 0 24px 70px rgba(0,0,0,.5); overflow: hidden; }
.ps-cmd-in { display: flex; align-items: center; gap: 10px; padding: 14px 16px; border-bottom: 1px solid ${T.line}; }
.ps-cmd-in input { flex: 1; background: none; border: none; outline: none; color: ${T.text}; font-size: 15px; font-family: ${FONT.body}; }
.ps-kbd { font-size: 10px; font-family: ${FONT.mono}; color: ${T.dim}; border: 1px solid ${T.line}; border-radius: 5px; padding: 2px 6px; }
.ps-cmd-list { max-height: 46vh; overflow-y: auto; padding: 6px; }
.ps-cmd-item { display: flex; align-items: center; gap: 11px; width: 100%; padding: 9px 12px; border: none; background: none; color: ${T.muted}; font-size: 13px; border-radius: 8px; cursor: pointer; text-align: left; }
.ps-cmd-item.on { background: ${T.surface2}; color: ${T.text}; }
.ps-cmd-item.on svg { color: ${T.violet}; }
.ps-cmd-group { font-size: 10px; text-transform: uppercase; letter-spacing: .5px; color: ${T.dim}; }
.ps-cmd-empty { padding: 24px; text-align: center; color: ${T.dim}; font-size: 13px; }
.ps-env { display: flex; align-items: center; gap: 8px; }
.ps-os { font-size: 11px; font-weight: 600; color: ${T.lilac}; background: ${T.violetDim}; padding: 2px 8px; border-radius: 6px; }
.ps-engine-chip { font-size: 11px; font-weight: 500; color: ${T.muted}; background: ${T.surface}; border: 1px solid ${T.line}; padding: 3px 9px; border-radius: 6px; }
.ps-mono { font-family: ${FONT.mono}; font-size: 11.5px; }
.ps-mono.dim, .dim { color: ${T.dim}; }
.ps-proxy { display: flex; align-items: center; gap: 6px; font-size: 12px; }
.ps-proxy.off { color: ${T.dim}; }
.ps-pill { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 20px; }
.ps-pill.ok { color: ${T.mint}; background: ${T.mint}1a; }
.ps-pill.warn { color: ${T.amber}; background: ${T.amber}1a; cursor: help; }
.ps-pill.sess { cursor: help; }
.ps-pill.sess.ok { color: ${T.mint}; background: ${T.mint}1a; }
.ps-pill.sess.empty { color: ${T.dim}; background: ${T.surface2}; }
.ps-pill.sess.stale { color: ${T.red}; background: ${T.red}1a; }
.ps-pill.sess.expiring { color: ${T.amber}; background: ${T.amber}1a; }
.ps-sess { margin: 10px 0; padding: 12px 14px; border: 1px solid ${T.line}; border-radius: 12px; background: ${T.surface}; display: grid; gap: 8px; }
.ps-sess-top { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ps-sess-warn { display: flex; gap: 8px; flex-wrap: wrap; }
.ps-sess-warn span { font-size: 11px; font-weight: 600; color: ${T.amber}; background: ${T.amber}1a; padding: 2px 8px; border-radius: 6px; }
.ps-sess-logins { font-size: 12px; color: ${T.muted}; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ps-timeline { display: grid; gap: 2px; margin: 6px 0 2px; }
.ps-tl-row { display: flex; align-items: center; gap: 9px; padding: 6px 2px; border-bottom: 1px solid ${T.line}; font-size: 12.5px; }
.ps-tl-row:last-child { border-bottom: none; }
.ps-tl-dot { width: 7px; height: 7px; border-radius: 50%; background: ${T.violet}; flex: none; }
.ps-tl-kind { font-weight: 600; color: ${T.text}; }
.ps-tl-detail { color: ${T.muted}; font-family: ui-monospace, monospace; font-size: 11.5px; }
.ps-tl-time { margin-left: auto; color: ${T.dim}; font-size: 11px; white-space: nowrap; }
.ps-actions { display: flex; gap: 5px; justify-content: flex-end; }
.ps-actions button { width: 31px; height: 31px; border-radius: 8px; border: 1px solid ${T.line}; background: ${T.surface}; color: ${T.muted}; display: flex; align-items: center; justify-content: center; cursor: pointer; transition: .14s; }
.ps-actions button:hover { color: ${T.text}; background: ${T.surface2}; transform: translateY(-1px); }
.ps-actions button.run:hover { color: ${T.mint}; border-color: ${T.mint}; }
.ps-actions button.stop { color: ${T.amber}; border-color: ${T.amber}66; }
.ps-actions button.del:hover { color: ${T.red}; border-color: ${T.red}; }
.ps-empty { display: flex; flex-direction: column; align-items: center; gap: 13px; padding: 64px; color: ${T.muted}; font-size: 13px; }
.ps-empty-ic { width: 52px; height: 52px; border-radius: 14px; background: ${T.violetDim}; display: flex; align-items: center; justify-content: center; }
input[type=checkbox] { accent-color: ${T.violet}; width: 15px; height: 15px; cursor: pointer; }

/* health view */
.ps-health-summary { display: flex; gap: 10px; align-items: center; margin: 4px 0 16px; flex-wrap: wrap; }
.ps-hchip { display: flex; flex-direction: column; gap: 2px; padding: 10px 15px; border-radius: 12px; background: ${T.surface}; border: 1px solid ${T.line}; min-width: 92px; }
.ps-hchip-val { font-family: ${FONT.display}; font-size: 19px; font-weight: 600; color: ${T.text}; }
.ps-hchip-label { font-size: 10.5px; letter-spacing: .5px; text-transform: uppercase; color: ${T.dim}; }
.ps-grade { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 6px; border: 1px solid; font-family: ${FONT.mono}; font-size: 12px; font-weight: 700; }
.ps-table tr.ps-attention td { box-shadow: inset 2px 0 0 ${T.amber}; }
.ps-linkish { background: none; border: none; color: ${T.text}; font-weight: 600; font-size: 13px; cursor: pointer; padding: 0; font-family: inherit; }
.ps-linkish:hover { color: ${T.violet}; text-decoration: underline; }
.ps-runtag { margin-left: 8px; font-size: 9px; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; color: ${T.mint}; background: ${T.mintDim}; padding: 1px 5px; border-radius: 5px; }

/* engines view */
.ps-eng-hero { padding: 30px 32px 26px; margin: 8px 0 22px; border-radius: 18px; background: radial-gradient(120% 140% at 0% 0%, ${T.violet}22, transparent 55%), linear-gradient(180deg, ${T.bg2}, ${T.surface}); border: 1px solid ${T.line}; position: relative; overflow: hidden; }
.ps-eng-hero-badge { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 600; color: ${T.lilac}; background: ${T.violetDim}; border: 1px solid ${T.violet}44; padding: 4px 10px; border-radius: 20px; margin-bottom: 16px; }
.ps-eng-title { font-family: ${FONT.display}; font-size: 30px; font-weight: 700; line-height: 1.12; letter-spacing: -.6px; margin: 0 0 12px; }
.ps-eng-title .grad { background: linear-gradient(100deg, ${T.violet}, ${T.mint}); -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; }
.ps-eng-lead { color: ${T.muted}; font-size: 14px; line-height: 1.65; max-width: 640px; margin: 0 0 18px; }
.ps-eng-flow { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.ps-flow-node { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 500; color: ${T.text}; background: ${T.surface}; border: 1px solid ${T.line}; padding: 8px 13px; border-radius: 10px; }
.ps-flow-node svg { color: ${T.violet}; }

.ps-sechead { display: flex; align-items: center; gap: 9px; margin: 8px 2px 14px; }
.ps-sechead-ic { color: ${T.violet}; display: flex; }
.ps-sechead-t { font-family: ${FONT.display}; font-size: 14px; font-weight: 600; }
.ps-sechead-n { font-size: 11.5px; color: ${T.dim}; }
.ps-eng-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 15px; margin-bottom: 30px; }
.ps-eng-card { background: ${T.surface}; border: 1px solid ${T.line}; border-radius: 15px; padding: 18px; display: flex; flex-direction: column; gap: 13px; transition: .16s; }
.ps-eng-card:hover { transform: translateY(-3px); border-color: #38385a; box-shadow: 0 10px 30px #00000055; }
.ps-eng-card.featured { border-color: ${T.violet}55; background: linear-gradient(180deg, ${T.violet}0e, ${T.surface}); }
.ps-eng-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.ps-eng-name { font-family: ${FONT.display}; font-size: 16px; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ps-rec { display: inline-flex; align-items: center; gap: 3px; font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .4px; color: ${T.violet}; background: ${T.violetDim}; padding: 2px 7px; border-radius: 12px; font-family: ${FONT.body}; }
.ps-rec svg { fill: ${T.violet}; }
.ps-eng-kind { font-size: 11.5px; color: ${T.dim}; margin-top: 3px; }
.ps-eng-status { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 600; white-space: nowrap; }
.ps-eng-status-dot { width: 7px; height: 7px; border-radius: 50%; }
.ps-strength { display: flex; align-items: center; gap: 9px; }
.ps-strength-label { font-size: 10px; text-transform: uppercase; letter-spacing: .8px; color: ${T.dim}; }
.ps-strength-bars { display: flex; gap: 4px; }
.ps-sb { width: 22px; height: 5px; border-radius: 3px; background: ${T.line}; transition: .2s; }
.ps-sb.on { background: linear-gradient(90deg, ${T.violet}, ${T.mint}); }
.ps-eng-desc { font-size: 12.5px; color: ${T.muted}; line-height: 1.6; margin: 0; flex: 1; }
.ps-eng-install { display: flex; align-items: center; gap: 8px; background: ${T.bg}; border: 1px solid ${T.line}; border-radius: 9px; padding: 8px 10px; }
.ps-eng-install code { font-family: ${FONT.mono}; font-size: 11px; color: ${T.lilac}; flex: 1; overflow-x: auto; white-space: nowrap; }
.ps-eng-install button { flex-shrink: 0; width: 28px; height: 28px; border-radius: 7px; border: 1px solid ${T.line}; background: ${T.surface}; color: ${T.muted}; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: .14s; }
.ps-eng-install button:hover { color: ${T.text}; border-color: ${T.violet}; }
.ps-eng-builtin { display: flex; align-items: center; gap: 7px; font-size: 12px; color: ${T.muted}; background: ${T.mintDim}55; border: 1px solid ${T.mint}33; border-radius: 9px; padding: 9px 11px; }
.ps-eng-docs { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 600; color: ${T.lilac}; text-decoration: none; }
.ps-eng-docs:hover { color: ${T.violet}; }
.ps-eng-note { display: flex; align-items: center; gap: 9px; font-size: 12.5px; color: ${T.muted}; background: ${T.surface}; border: 1px solid ${T.line}; border-radius: 12px; padding: 14px 16px; }
.ps-eng-note code { font-family: ${FONT.mono}; font-size: 11.5px; color: ${T.lilac}; background: ${T.bg}; padding: 2px 6px; border-radius: 5px; }

/* overlay + drawer */
.ps-overlay { position: fixed; inset: 0; background: #05060acc; backdrop-filter: blur(4px); display: flex; justify-content: flex-end; z-index: 50; animation: rise .18s ease; }
.ps-overlay.center { justify-content: center; align-items: center; }
.ps-drawer { width: 580px; max-width: 96vw; height: 100%; background: ${T.bg2}; border-left: 1px solid ${T.line}; display: flex; flex-direction: column; animation: slidein .24s cubic-bezier(.2,.7,.3,1); }
.ps-modal { width: 520px; max-width: 94vw; background: ${T.bg2}; border: 1px solid ${T.line}; border-radius: 16px; overflow: hidden; }
.ps-pop { animation: pop .2s cubic-bezier(.2,.7,.3,1); }
.ps-drawer-h { display: flex; align-items: flex-start; justify-content: space-between; padding: 22px; border-bottom: 1px solid ${T.line}; }
.ps-eyebrow { font-size: 11px; color: ${T.dim}; letter-spacing: 1.6px; text-transform: uppercase; }
.ps-drawer-title { font-family: ${FONT.display}; font-size: 18px; font-weight: 700; margin-top: 3px; letter-spacing: -.3px; }
.ps-x { width: 33px; height: 33px; border-radius: 9px; border: 1px solid ${T.line}; background: ${T.surface}; color: ${T.muted}; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: .14s; }
.ps-x:hover { color: ${T.text}; background: ${T.surface2}; }
.ps-coh { padding: 16px 22px; background: ${T.bg}; border-bottom: 1px solid ${T.line}; }
.ps-coh-top { display: flex; align-items: center; justify-content: space-between; }
.ps-coh-h { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; }
.ps-coh-score { font-family: ${FONT.mono}; font-weight: 600; font-size: 14px; }
.ps-coh-bar { height: 6px; border-radius: 4px; background: ${T.surface2}; margin: 11px 0 9px; overflow: hidden; }
.ps-coh-bar div { height: 100%; border-radius: 4px; transition: width .35s cubic-bezier(.2,.7,.3,1), background .35s; }
.ps-coh-iss { font-size: 11.5px; color: ${T.amber}; display: flex; flex-direction: column; gap: 2px; }
.ps-coh-ok { font-size: 11.5px; color: ${T.muted}; }
.ps-tabs { display: flex; gap: 4px; padding: 13px 22px 0; border-bottom: 1px solid ${T.line}; }
.ps-tab { text-transform: capitalize; background: transparent; border: none; color: ${T.muted}; font-size: 13px; font-weight: 600; padding: 9px 13px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; transition: .14s; font-family: inherit; }
.ps-tab:hover { color: ${T.text}; }
.ps-tab.active { color: ${T.lilac}; border-bottom-color: ${T.violet}; }
.ps-drawer-body { flex: 1; overflow-y: auto; padding: 20px 22px; }
.ps-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 15px; flex: 1; min-width: 0; }
.ps-flabel { font-size: 11px; color: ${T.muted}; font-weight: 600; display: flex; align-items: center; gap: 4px; }
.ps-in { background: ${T.bg}; border: 1px solid ${T.line}; border-radius: 9px; padding: 10px 12px; color: ${T.text}; font-size: 13px; outline: none; width: 100%; font-family: inherit; resize: vertical; transition: .14s; }
.ps-in:focus { border-color: ${T.violet}; box-shadow: 0 0 0 3px ${T.violet}22; }
.ps-in.mono { font-family: ${FONT.mono}; font-size: 11.5px; }
select.ps-in { cursor: pointer; }
.ps-row { display: flex; gap: 12px; }
.ps-seclabel { display: flex; align-items: center; gap: 9px; margin: 20px 0 13px; color: ${T.muted}; font-size: 11px; font-weight: 700; letter-spacing: .6px; text-transform: uppercase; }
.ps-seclabel svg { color: ${T.violet}; }
.ps-secline { flex: 1; height: 1px; background: ${T.lineSoft}; }
.ps-seg { display: flex; background: ${T.bg}; border: 1px solid ${T.line}; border-radius: 9px; padding: 2px; }
.ps-seg button { flex: 1; border: none; background: transparent; color: ${T.muted}; font-size: 11.5px; font-weight: 600; padding: 6px; border-radius: 7px; cursor: pointer; transition: .14s; font-family: inherit; }
.ps-seg button.on { background: ${T.violetDim}; color: ${T.lilac}; }
.ps-toggle { display: flex; align-items: center; gap: 9px; background: ${T.bg}; border: 1px solid ${T.line}; border-radius: 9px; padding: 8px 11px; cursor: pointer; }
.ps-toggle .knob { width: 32px; height: 18px; border-radius: 10px; background: ${T.line}; position: relative; transition: .18s; flex-shrink: 0; }
.ps-toggle .knob::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: ${T.muted}; transition: .18s; }
.ps-toggle.on .knob { background: ${T.violet}; }
.ps-toggle.on .knob::after { left: 16px; background: ${T.bg}; }
.ps-toggle em { font-style: normal; font-size: 12px; color: ${T.text}; }
.ps-toggle.sm { padding: 6px 10px; }
.ps-toggle.sm .knob { width: 26px; height: 15px; }
.ps-toggle.sm .knob::after { width: 11px; height: 11px; }
.ps-toggle.sm.on .knob::after { left: 13px; }
.ps-proxy-toggle { display: flex; align-items: center; justify-content: space-between; padding: 13px 15px; background: ${T.bg}; border: 1px solid ${T.line}; border-radius: 11px; margin-bottom: 16px; }
.ps-cookie-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; }
.ps-probe { margin-top: 12px; border: 1px solid ${T.lineSoft}; border-radius: 10px; background: ${T.bg}; overflow: hidden; }
.ps-probe-head { display: flex; align-items: baseline; gap: 10px; padding: 12px 14px; border-bottom: 1px solid ${T.lineSoft}; font-size: 12px; color: ${T.muted}; }
.ps-probe-score { font-family: ${FONT.display}; font-size: 20px; font-weight: 700; }
.ps-check { display: flex; align-items: flex-start; gap: 8px; padding: 7px 14px; font-size: 11.5px; color: ${T.red}; line-height: 1.5; }
.ps-check.ok { color: ${T.muted}; }
.ps-check svg { flex-shrink: 0; margin-top: 2px; }
.ps-check.ok svg { color: ${T.mint}; }
.ps-check em { font-style: normal; color: ${T.dim}; }
.ps-spin { animation: ps-rot 1s linear infinite; }
@keyframes ps-rot { to { transform: rotate(360deg); } }
.ps-btn.active { border-color: ${T.violet}; color: ${T.lilac}; background: ${T.violet}1a; }
.ps-filter-wrap { position: relative; }
.ps-filter-scrim { position: fixed; inset: 0; z-index: 20; }
.ps-filter-pop { position: absolute; right: 0; top: calc(100% + 8px); z-index: 21; width: 300px;
  background: ${T.surface}; border: 1px solid ${T.line}; border-radius: 12px;
  box-shadow: 0 16px 40px rgba(0,0,0,.45); padding: 14px; animation: ps-pop .12s ease; }
.ps-filter-head { display: flex; align-items: center; justify-content: space-between;
  font-size: 12px; font-weight: 700; color: ${T.text}; margin-bottom: 10px; }
.ps-filter-clear { background: none; border: none; color: ${T.lilac}; font-size: 11px;
  cursor: pointer; font-family: inherit; }
.ps-filter-clear:hover { text-decoration: underline; }
.ps-filter-row { margin-bottom: 12px; }
.ps-filter-label { display: block; font-size: 10.5px; text-transform: uppercase;
  letter-spacing: .06em; color: ${T.muted}; margin-bottom: 6px; }
.ps-filter-opts { display: flex; flex-wrap: wrap; gap: 6px; }
.ps-chip { background: ${T.bg}; border: 1px solid ${T.line}; border-radius: 8px;
  padding: 5px 10px; font-size: 12px; color: ${T.muted}; cursor: pointer;
  font-family: inherit; transition: .12s; }
.ps-chip:hover { border-color: #33334f; color: ${T.text}; }
.ps-chip.on { background: ${T.violet}; border-color: ${T.violet}; color: ${T.bg}; }
.ps-chiprow { display: flex; flex-wrap: wrap; gap: 7px; }
.ps-chip-btn { display: inline-flex; align-items: center; gap: 5px; background: ${T.bg};
  border: 1px solid ${T.line}; border-radius: 8px; padding: 6px 11px; font-size: 12px;
  color: ${T.muted}; cursor: pointer; font-family: inherit; transition: .12s; }
.ps-chip-btn:hover { border-color: #33334f; color: ${T.text}; }
.ps-chip-btn.on { background: ${T.violetDim}; border-color: ${T.violet}; color: ${T.lilac}; }
.ps-pager { display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 16px 0 4px; flex-wrap: wrap; }
.ps-pager-info { font-size: 12px; color: ${T.muted}; margin: 0 6px; }
.ps-pager-info b { color: ${T.text}; font-weight: 600; }
@keyframes ps-pop { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
.ps-cookie-actions .ps-btn.disabled { opacity: .5; cursor: progress; }
.ps-hint code { font-family: ${FONT.mono}; font-size: 11px; color: ${T.text}; }
.ps-hint { display: flex; align-items: flex-start; gap: 8px; font-size: 11.5px; color: ${T.muted}; margin-top: 12px; line-height: 1.55; background: ${T.bg}; border: 1px solid ${T.lineSoft}; padding: 11px 13px; border-radius: 10px; }
.ps-hint svg { flex-shrink: 0; margin-top: 1px; color: ${T.violet}; }
.ps-drawer-foot { display: flex; justify-content: flex-end; gap: 10px; padding: 17px 22px; border-top: 1px solid ${T.line}; }

/* ---- shared view header (Folders, Settings) ---- */
.ps-view-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; flex-wrap: wrap; margin: 6px 0 20px; }
.ps-view-title { font-family: ${FONT.display}; font-size: 22px; font-weight: 700; margin: 0; letter-spacing: -.3px; }
.ps-view-sub { color: ${T.muted}; font-size: 12.5px; line-height: 1.55; margin: 5px 0 0; max-width: 520px; }
.ps-in.sm { padding: 7px 10px; font-size: 12.5px; }
.ps-btn.danger { background: ${T.red}1e; border-color: ${T.red}66; color: ${T.red}; }
.ps-btn.danger:hover { background: ${T.red}2e; }
.ps-iconbtn.sm { width: 30px; height: 30px; border-radius: 8px; }
.ps-iconbtn.sm.danger:hover { color: ${T.red}; border-color: ${T.red}; }
.ps-seg.wrap { flex-wrap: wrap; }
.ps-seg.wrap button { flex: 0 0 auto; padding: 7px 12px; }

/* ---- Folders manager ---- */
.ps-newfold { display: flex; align-items: center; gap: 8px; background: ${T.surface}; border: 1px solid ${T.line}; border-radius: 11px; padding: 6px 8px 6px 12px; }
.ps-newfold input { border: none; background: transparent; min-width: 180px; }
.ps-newfold input:focus { outline: none; }
.ps-fold-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 14px; }
.ps-fold-card { background: ${T.surface}; border: 1px solid ${T.line}; border-radius: 14px; padding: 15px 16px; display: flex; flex-direction: column; gap: 11px; transition: border-color .15s, transform .15s; }
.ps-fold-card:hover { border-color: ${T.violet}66; transform: translateY(-2px); }
.ps-fold-top { display: flex; align-items: center; gap: 10px; }
.ps-fold-ic { width: 32px; height: 32px; border-radius: 9px; background: ${T.violetDim}; display: flex; align-items: center; justify-content: center; flex: none; }
.ps-fold-name { background: none; border: none; color: ${T.text}; font-family: ${FONT.display}; font-size: 15px; font-weight: 650; cursor: pointer; padding: 0; text-align: left; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ps-fold-name:hover { color: ${T.lilac}; }
.ps-fold-stats { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 11.5px; color: ${T.muted}; }
.ps-fold-stats b { color: ${T.text}; font-weight: 700; }
.ps-fold-run, .ps-fold-coh { display: inline-flex; align-items: center; gap: 4px; }
.ps-fold-coh svg { color: ${T.mint}; }
.ps-fold-actions { display: flex; align-items: center; gap: 6px; border-top: 1px solid ${T.lineSoft}; padding-top: 11px; }

/* ---- Settings ---- */
.ps-set-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px; align-items: start; }
.ps-set-card { background: ${T.surface}; border: 1px solid ${T.line}; border-radius: 14px; padding: 18px 18px 16px; }
.ps-set-h { display: flex; align-items: center; gap: 8px; font-family: ${FONT.display}; font-size: 14px; font-weight: 650; margin-bottom: 14px; }
.ps-set-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.ps-set-label { font-size: 13px; font-weight: 600; color: ${T.text}; }
.ps-set-note { font-size: 11.5px; color: ${T.muted}; line-height: 1.55; }
.ps-set-note code { font-family: ${FONT.mono}; font-size: 11px; color: ${T.text}; }
.ps-set-missing { font-size: 10px; color: ${T.amber}; font-weight: 600; }
.ps-set-counts { display: flex; gap: 16px; flex-wrap: wrap; margin-top: 14px; padding-top: 13px; border-top: 1px solid ${T.lineSoft}; font-size: 12px; color: ${T.muted}; }
.ps-set-counts b { color: ${T.text}; font-weight: 700; }
.ps-folders-manage { background: none; border: none; color: ${T.violet}; font-size: 10.5px; font-weight: 600; cursor: pointer; font-family: inherit; padding: 0; }
.ps-folders-manage:hover { color: ${T.lilac}; text-decoration: underline; }

@media (max-width: 860px) {
  .ps-side { position: fixed; z-index: 40; transform: translateX(-100%); }
  .ps-search { max-width: 40vw; }
  .ps-row { flex-direction: column; gap: 0; }
  .ps-eng-title { font-size: 24px; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; }
}
`;
