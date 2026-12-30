"""Workspace-scoped exchange for local publishing workers, without Redis."""
import asyncio
import logging
import os
import sqlite3
import time
from contextlib import closing, contextmanager
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from threading import Lock
from uuid import uuid4

from Cryptodome.Cipher import PKCS1_OAEP
from Cryptodome.Hash import SHA256
from Cryptodome.PublicKey import RSA


_key_lock = Lock()


@lru_cache(maxsize=1)
def _worker_key(pid):
    # Never persist the private key or send it to the API process.
    return RSA.generate(2048)


def _cipher(key, request_id):
    return PKCS1_OAEP.new(key, hashAlgo=SHA256, label=request_id.encode("ascii"))


class StudioVerificationManager:
    ttl = 1800
    local_only = True

    def __init__(self):
        root = Path(os.environ["PRISM_RUNTIME_DATA_DIR"]).resolve()
        folder = Path(os.environ["PRISM_DATA_DIR"]).resolve()
        workspace = os.environ["PRISM_WORKSPACE"]
        if (not workspace.startswith("ws-") or not workspace[3:].isdigit()
                or folder != root / "workspaces" / workspace):
            raise ValueError("本地验证工作区配置无效")
        self.path = folder / "db" / "publish-verifications.sqlite3"

    @contextmanager
    def _transaction(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.path, timeout=3)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA secure_delete = ON")
            db.execute("PRAGMA temp_store = MEMORY")
            db.execute("BEGIN IMMEDIATE")
            db.execute("""CREATE TABLE IF NOT EXISTS requests (
                id TEXT PRIMARY KEY, platform INTEGER, task_id TEXT, code_length INTEGER,
                timestamp TEXT, expires_at REAL, public_key BLOB, reply BLOB,
                can_resend INTEGER DEFAULT 0, resend INTEGER DEFAULT 0, cooldown REAL DEFAULT 0
            )""")
            db.execute("DELETE FROM requests WHERE expires_at <= ?", (time.time(),))
            yield db

    def request_verification(self, account_id, platform, message="", code_length=6, *,
                             task_id=None, account=None, image_pending=False, timeout=None):
        # Legacy callers may supply a cookie path, account ID or platform DOM text.
        # A local request is always identified by a fresh, opaque reference.
        if not 4 <= code_length <= 8:
            raise ValueError("验证码位数无效")
        with _key_lock:
            public = _worker_key(os.getpid()).public_key().export_key(format="DER")
        event = dict(id=str(uuid4()), platform=platform, task_id=task_id,
                     code_length=code_length, timestamp=datetime.now().isoformat(),
                     expires_at=time.time() + (self.ttl if timeout is None else min(timeout, self.ttl)))
        with self._transaction() as db:
            db.execute("""INSERT INTO requests
                (id, platform, task_id, code_length, timestamp, expires_at, public_key)
                VALUES (:id, :platform, :task_id, :code_length, :timestamp, :expires_at, :public_key)""",
                       {**event, "public_key": public})
        return event

    def update_event(self, event):
        with self._transaction() as db:
            return bool(db.execute("""UPDATE requests SET can_resend=?
                WHERE id=? AND timestamp=? AND reply IS NULL""",
                (bool(event.get("can_resend")), event["id"], event["timestamp"])).rowcount)

    def get_pending_events(self):
        if not self.path.exists():
            return []
        with self._transaction() as db:
            rows = db.execute("""SELECT id, platform, task_id, code_length, timestamp,
                expires_at, can_resend, cooldown FROM requests
                WHERE reply IS NULL ORDER BY timestamp""").fetchall()
        return [dict(row, can_resend=bool(row["can_resend"]), can_cancel=True,
                     account="发布请求 " + row["id"][:8]) for row in rows]

    def submit_code(self, account_id, code):
        if not isinstance(code, str) or not code.isascii() or not code.isdigit():
            return False
        with self._transaction() as db:
            row = db.execute("""SELECT public_key FROM requests
                WHERE id=? AND code_length=? AND reply IS NULL""", (account_id, len(code))).fetchone()
            if not row:
                return False
            sealed = _cipher(RSA.import_key(row["public_key"]), account_id).encrypt(code.encode("ascii"))
            return bool(db.execute("""UPDATE requests SET reply=?, resend=0
                WHERE id=? AND reply IS NULL AND expires_at>?""", (sealed, account_id, time.time())).rowcount)

    def request_resend(self, account_id):
        with self._transaction() as db:
            row = db.execute("""SELECT cooldown FROM requests
                WHERE id=? AND can_resend=1 AND reply IS NULL""", (account_id,)).fetchone()
            if not row:
                return False
            if row["cooldown"] > time.time():
                raise ValueError("请等待60秒后重新获取验证码")
            db.execute("UPDATE requests SET resend=1, cooldown=? WHERE id=?", (time.time() + 60, account_id))
            return True

    def _take(self, request_id):
        with self._transaction() as db:
            row = db.execute("SELECT reply, resend, code_length, expires_at FROM requests WHERE id=?",
                             (request_id,)).fetchone()
            if row and row["reply"] is not None:
                db.execute("DELETE FROM requests WHERE id=?", (request_id,))
            elif row and row["resend"]:
                db.execute("UPDATE requests SET resend=0 WHERE id=?", (request_id,))
            return row

    async def wait_for_code(self, account_id, timeout=120, on_resend=None):
        deadline = time.monotonic() + timeout
        try:
            while time.monotonic() < deadline:
                row = await asyncio.to_thread(self._take, account_id)
                if row is None or row["expires_at"] <= time.time() or time.monotonic() >= deadline:
                    return None
                if row["reply"] is not None:
                    try:
                        code = _cipher(_worker_key(os.getpid()), account_id).decrypt(row["reply"])
                    except ValueError:
                        return None
                    return code.decode("ascii") if code.isdigit() and len(code) == row["code_length"] else None
                if row["resend"] and on_resend:
                    try:
                        await on_resend()
                    except Exception:
                        logging.getLogger(__name__).warning("Verification resend unavailable")
                await asyncio.sleep(min(0.5, max(0, deadline - time.monotonic())))
        finally:
            await asyncio.to_thread(self.cleanup_queue, account_id)

    def cancel(self, account_id):
        with self._transaction() as db:
            return bool(db.execute("DELETE FROM requests WHERE id=? AND reply IS NULL", (account_id,)).rowcount)

    def cleanup_queue(self, account_id):
        with self._transaction() as db:
            db.execute("DELETE FROM requests WHERE id=?", (account_id,))
