"""Local Chrome workspaces. No automation, profile import or browser integration."""

import ctypes
from ctypes import wintypes
from contextlib import closing, contextmanager
from pathlib import Path
from threading import local, RLock
import os
import re
import sqlite3
import subprocess
import uuid

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field


class Environment(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=80)
    folder: str = Field(default="", max_length=80)
    notes: str = Field(default="", max_length=400)


_launch = local()


def approved_launch(args):
    expected = getattr(_launch, "expected", None)
    return expected is not None and args[:2] == expected


def _retain_children():
    """Assign only this API process and its future children to a Windows job.

    Its non-inheritable handle closes when Prism stops this service. No global
    Chrome process lookup or unrelated browser termination is needed.
    """
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, wintypes.INT, ctypes.c_void_p, wintypes.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]

    class Basic(ctypes.Structure):
        _fields_ = [
            ("ProcessTime", ctypes.c_longlong), ("JobTime", ctypes.c_longlong),
            ("LimitFlags", wintypes.DWORD), ("Min", ctypes.c_size_t), ("Max", ctypes.c_size_t),
            ("ProcessLimit", wintypes.DWORD), ("Affinity", ctypes.c_size_t),
            ("Priority", wintypes.DWORD), ("Scheduling", wintypes.DWORD),
        ]

    class Limits(ctypes.Structure):
        _fields_ = [
            ("Basic", Basic), ("Counters", ctypes.c_ulonglong * 6),
            ("Memory", ctypes.c_size_t * 4),
        ]

    info = Limits()
    info.Basic.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    if (not kernel.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info))
            or not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess())):
        error = ctypes.get_last_error()
        kernel.CloseHandle(job)
        raise ctypes.WinError(error)
    return job


def _close_windows(process):
    user = ctypes.WinDLL("user32", use_last_error=True)
    callback = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user.IsWindowVisible.argtypes = [wintypes.HWND]

    @callback
    def visit(hwnd, _):
        pid = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value == process.pid and process.poll() is None and user.IsWindowVisible(hwnd):
            user.PostMessageW(hwnd, 0x0010, 0, 0)  # WM_CLOSE allows normal Chrome persistence.
        return True

    user.EnumWindows(visit, 0)


class LocalEnvironments:
    def __init__(self, root, store, browser):
        self.store = store.resolve()
        self.root = root.resolve()
        self.browser = Path(browser).resolve() if browser else None
        self.processes = {}
        self.lock = RLock()
        self.job = None
        with self._db() as db:
            db.execute("CREATE TABLE IF NOT EXISTS environments "
                       "(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, folder TEXT, notes TEXT)")

    @contextmanager
    def _db(self):
        path = (self.store / "environments.db").resolve()
        if path.parent != self.store:
            raise HTTPException(503, "无法使用本机环境目录。")
        with closing(sqlite3.connect(path, timeout=3)) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    def move_folder(self, old, new):
        if old and isinstance(old, str) and isinstance(new, str):
            with self._db() as db:
                db.execute("UPDATE environments SET folder=? WHERE folder=?", (new.strip(), old.strip()))

    def _active(self, key):
        proc = self.processes.get(key)
        if proc is not None and proc.poll() is not None:
            self.processes.pop(key, None)
            return None
        return proc

    def _ensure_available(self, key):
        if not re.fullmatch("[a-f0-9]{32}", key):
            raise HTTPException(404, "没有找到此环境。")
        with self._db() as db:
            if not db.execute("SELECT 1 FROM environments WHERE id=?", (key,)).fetchone():
                raise HTTPException(404, "没有找到此环境。")

    def _open(self, key):
        if self._active(key) is not None:
            return
        root = self.root / "data/prism/runtime/components/browsers/local/versions"
        exe = self.browser
        if (not exe or not exe.is_relative_to(root) or not exe.is_file()
                or not re.fullmatch(r"\d+\.\d+\.\d+\.\d+/Application/chrome\.exe", exe.relative_to(root).as_posix())):
            raise HTTPException(503, "未找到项目内 Chrome，请重新启动 Prism。")
        directory = self.store / "chrome" / key
        if directory.resolve() != directory:
            raise HTTPException(409, "环境目录无效，请检查本机目录。")
        directory.mkdir(exist_ok=True, parents=True)
        if self.job is None:
            self.job = _retain_children()
        flags = [
            str(exe), "--user-data-dir=" + str(directory), "--no-first-run",
            "--no-default-browser-check", "--disable-sync", "--disable-background-networking",
            "--disable-component-update", "--disable-background-mode", "--disable-default-apps",
            "--new-window", "about:blank",
        ]
        # No user-supplied executable, flags, startup URL or profile path.
        _launch.expected = (str(exe), subprocess.list2cmdline(flags))
        try:
            self.processes[key] = subprocess.Popen(
                flags, executable=str(exe), cwd=directory, shell=False, close_fds=True,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        finally:
            _launch.expected = None
        try:
            self.processes[key].wait(timeout=0.75)
        except subprocess.TimeoutExpired:
            return
        self.processes.pop(key, None)
        raise HTTPException(409, "Chrome 未启动，请确认环境未被其他窗口占用。")

    def mount(self, app):
        @app.get("/local/profiles")
        def list_profiles():
            with self.lock, self._db() as db:
                return [dict(row, status="running" if self._active(row["id"]) else "stopped", tags=[])
                        for row in db.execute("SELECT id,name,folder,notes FROM environments ORDER BY rowid DESC")]

        def save(item, key=None):
            try:
                with self._db() as db:
                    if key is None:
                        key = uuid.uuid4().hex
                        db.execute("INSERT INTO environments VALUES (?,?,?,?)",
                                   (key, item.name, item.folder, item.notes))
                    elif not db.execute("UPDATE environments SET name=?,folder=?,notes=? WHERE id=?",
                                        (item.name, item.folder, item.notes, key)).rowcount:
                        raise HTTPException(404, "没有找到此环境。")
                return {"id": key}
            except sqlite3.IntegrityError:
                raise HTTPException(409, "该环境名称已存在。") from None

        @app.post("/local/profiles")
        def create(item: Environment):
            return save(item)

        @app.put("/local/profiles/{key}")
        def update(key: str, item: Environment):
            return save(item, key)

        @app.post("/local/profiles/{key}/start")
        def start(key: str):
            with self.lock:
                self._ensure_available(key)
                try:
                    self._open(key)
                except OSError:
                    raise HTTPException(503, "本机 Chrome 未能启动，请检查环境目录后重试。") from None
                return {"status": "running"}

        @app.post("/local/profiles/{key}/stop")
        def stop(key: str):
            with self.lock:
                self._ensure_available(key)
                proc = self._active(key)
                if proc is not None:
                    _close_windows(proc)
                    try:
                        proc.wait(timeout=4)
                    except subprocess.TimeoutExpired:
                        raise HTTPException(409, "请在该环境的 Chrome 窗口确认关闭，再刷新列表。") from None
                    self.processes.pop(key, None)
                return {"status": "stopped"}
