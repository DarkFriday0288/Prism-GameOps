"""SQLite plan drafts. Saving a draft never schedules a publish job."""
from contextlib import closing, contextmanager
from datetime import datetime, timedelta
import json
from pathlib import Path
import random
import sqlite3

from fastapi_app.core.config import settings
from fastapi_app.db.campaign_schema import ensure_draft_tables


class DraftError(Exception):
    def __init__(self, status, detail):
        self.status = status
        super().__init__(detail)


def _decode(row):
    data = dict(row)
    for key in ("platforms", "account_ids_scope", "material_ids_scope", "time_strategy"):
        if key in data:
            expected = dict if key == "time_strategy" else list
            data[key] = json.loads(data[key]) if data[key] else expected()
            if not isinstance(data[key], expected):
                raise ValueError("invalid draft")
    return data


def _require(conn, plan_id=None, package_id=None, *, editable=False):
    if package_id is not None:
        row = conn.execute("SELECT * FROM task_packages WHERE package_id=?", (package_id,)).fetchone()
    else:
        row = conn.execute("SELECT * FROM plans WHERE plan_id=?", (plan_id,)).fetchone()
    if row is None:
        raise DraftError(404, "计划或任务包不存在，请刷新列表")
    if editable:
        if row["status"] != "draft" or (package_id is not None and row["generated_task_count"]):
            raise DraftError(409, "仅可修改尚未生成任务的草稿")
        if package_id is not None:
            _require(conn, row["plan_id"], editable=True)
    return _decode(row)


def _insert_id(cursor):
    if cursor.rowcount != 1 or not cursor.lastrowid or cursor.lastrowid < 1:
        raise DraftError(409, "草稿写入未完成，已回滚")
    return cursor.lastrowid


def _insert_package(conn, plan, data):
    if plan["platforms"] and data["platform"] not in plan["platforms"]:
        raise DraftError(422, "任务包平台与计划不一致")
    return _insert_id(conn.execute("""
        INSERT INTO task_packages (plan_id, name, platform, account_ids_scope,
            material_ids_scope, dispatch_mode, time_strategy, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (plan["plan_id"], data["name"], data["platform"], json.dumps(data["account_ids"]),
          json.dumps(data["material_ids"]), data["dispatch_mode"], json.dumps(data["time_strategy"] or {}),
          data["created_by"])))


def _packages(conn, plan_id=None):
    if plan_id is None:
        rows = conn.execute("SELECT * FROM task_packages ORDER BY package_id DESC")
    else:
        rows = conn.execute("SELECT * FROM task_packages WHERE plan_id=? ORDER BY package_id", (plan_id,))
    return [_decode(row) for row in rows]


class CampaignManager:
    def __init__(self, db_path=None):
        self._db_path = db_path

    @property
    def db_path(self):
        return Path(self._db_path or settings.DATABASE_PATH)

    @contextmanager
    def _db(self, write=False):
        try:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            with closing(sqlite3.connect(self.db_path, timeout=3)) as conn, conn:
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA foreign_keys=ON")
                # Existing installations may predate these tables.
                ensure_draft_tables(conn.cursor())
                conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield conn
        except sqlite3.IntegrityError:
            raise DraftError(409, "草稿与现有数据冲突，已回滚") from None
        except (sqlite3.Error, OSError):
            raise DraftError(503, "工作区草稿库暂时不可用，请稍后重试") from None
        except (TypeError, ValueError, OverflowError):
            raise DraftError(422, "草稿格式或时间设置无效，请检查任务包") from None

    def create_plan(self, data):
        packages = data.get("packages") or []
        platforms = data["platforms"]
        if data["goal_type"] == "matrix_publish" and (
            not platforms or sorted(item["platform"] for item in packages) != sorted(set(platforms))
        ):
            raise DraftError(422, "请选择平台，并为每个平台提供一个包含账号和素材的任务包")
        with self._db(write=True) as conn:
            plan_id = _insert_id(conn.execute("""
                INSERT INTO plans (name, platforms, start_date, end_date, goal_type, remark, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (data["name"], json.dumps(platforms), data["start_date"], data["end_date"],
                  data["goal_type"], data["remark"], data["created_by"])))
            plan = _require(conn, plan_id)
            package_ids = [_insert_package(conn, plan, package) for package in packages]
            return {"success": True, "plan_id": plan_id, "package_ids": package_ids}

    def get_all_plans(self):
        with self._db() as conn:
            return [_decode(row) for row in conn.execute("""
                         SELECT p.*, COUNT(t.package_id) AS package_count FROM plans p
                         LEFT JOIN task_packages t ON t.plan_id=p.plan_id
                         GROUP BY p.plan_id ORDER BY p.plan_id DESC
                     """)]

    def get_plan(self, plan_id):
        with self._db() as conn:
            plan = _require(conn, plan_id)
            plan["packages"] = _packages(conn, plan_id)
            return plan

    def create_task_package(self, data):
        with self._db(write=True) as conn:
            plan = _require(conn, data["plan_id"], editable=True)
            package_id = _insert_package(conn, plan, data)
            return {"success": True, "package_id": package_id}

    def get_packages_by_plan(self, plan_id=None):
        with self._db() as conn:
            if plan_id is not None:
                _require(conn, plan_id)
            return _packages(conn, plan_id)

    def get_task_package(self, package_id):
        with self._db() as conn:
            return _require(conn, package_id=package_id)

    def _update(self, object_id, data, *, package=False):
        table, key = ("task_packages", "package_id") if package else ("plans", "plan_id")
        fields = ({"name", "account_ids", "material_ids", "dispatch_mode", "time_strategy"}
                  if package else {"name", "platforms", "start_date", "end_date", "remark", "goal_type"})
        if not data or not data.keys() <= fields or None in data.values():
            raise DraftError(422, "请填写有效的草稿内容，不能更改发布状态")
        values = {}
        for field, value in data.items():
            column = field + "_scope" if field in {"account_ids", "material_ids"} else field
            values[column] = json.dumps(value) if isinstance(value, (list, dict)) else value
        with self._db(write=True) as conn:
            if package:
                _require(conn, package_id=object_id, editable=True)
            else:
                _require(conn, object_id, editable=True)
                if "platforms" in data and any(p["platform"] not in data["platforms"] for p in _packages(conn, object_id)):
                    raise DraftError(409, "计划平台必须包含已有任务包的平台")
            updates = ", ".join(f"{field}=?" for field in values)
            cursor = conn.execute(f"UPDATE {table} SET {updates}, updated_at=CURRENT_TIMESTAMP WHERE {key}=?",
                                  (*values.values(), object_id))
            if cursor.rowcount != 1:
                raise DraftError(409, "草稿未更新，请刷新重试")
            return {"success": True, key: object_id}

    def update_plan(self, plan_id, data):
        return self._update(plan_id, data)

    def update_task_package(self, package_id, data):
        return self._update(package_id, data, package=True)

    def delete_plan(self, plan_id):
        with self._db(write=True) as conn:
            _require(conn, plan_id, editable=True)
            if any(p["status"] != "draft" or p["generated_task_count"] for p in _packages(conn, plan_id)):
                raise DraftError(409, "计划含已生成的任务，不能删除")
            conn.execute("DELETE FROM task_packages WHERE plan_id=?", (plan_id,))
            if conn.execute("DELETE FROM plans WHERE plan_id=?", (plan_id,)).rowcount != 1:
                raise DraftError(409, "未删除计划，请刷新重试")
            return {"success": True, "plan_id": plan_id}

    def delete_task_package(self, package_id):
        with self._db(write=True) as conn:
            _require(conn, package_id=package_id, editable=True)
            if conn.execute("DELETE FROM task_packages WHERE package_id=?", (package_id,)).rowcount != 1:
                raise DraftError(409, "未删除任务包，请刷新重试")
            return {"success": True, "package_id": package_id}

    def generate_tasks_from_package(self, package_id):
        """Legacy non-studio API only. Draft creation never invokes this."""
        with self._db(write=True) as conn:
            package = _require(conn, package_id=package_id, editable=True)
            accounts, materials = package["account_ids_scope"], package["material_ids_scope"]
            if not accounts or not materials:
                raise DraftError(422, "任务包缺少账号或素材")
            tasks = self._generate_tasks(package["plan_id"], package_id, package["platform"],
                                         accounts, materials, package["dispatch_mode"], package["time_strategy"])
            if not tasks:
                raise DraftError(422, "当前时间和分配设置未生成任何任务")
            for task in tasks:
                _insert_id(conn.execute("""
                    INSERT INTO publish_tasks (plan_id, package_id, platform, account_id, material_id,
                        title, schedule_time, publish_mode, status)
                    VALUES (?, ?, ?, ?, ?, '', ?, ?, 'pending')
                """, (task["plan_id"], package_id, task["platform"], task["account_id"], task["material_id"],
                      task["schedule_time"], task["publish_mode"])))
            if conn.execute("UPDATE task_packages SET generated_task_count=?, status='generated' WHERE package_id=?",
                            (len(tasks), package_id)).rowcount != 1:
                raise DraftError(409, "任务包未更新，已回滚")
            return {"success": True, "task_count": len(tasks), "tasks": tasks}

    def _generate_tasks(self, plan_id, package_id, platform, account_ids, material_ids, dispatch_mode, time_strategy):
        """生成任务列表（核心逻辑）"""
        tasks = []
        
        mode = time_strategy.get('mode', 'once')
        
        # 解析时间点列表，支持单个 time_point 或 time_points 列表
        time_points = time_strategy.get('time_points', [])
        if not time_points and 'time_point' in time_strategy:
            time_points = [time_strategy['time_point']]
        if not time_points:
            time_points = ['10:00'] # 默认时间
            
        if mode == 'once':
            # 单日集中发布
            date = time_strategy.get('date', datetime.now().strftime('%Y-%m-%d'))
            
            # 扩展账号列表以匹配时间点数量（如果需要）
            # 这里简化逻辑：每个账号在每个时间点都可能发布，或者根据分配模式
            
            task_candidates = []
            for time_point in time_points:
                for account_id in account_ids:
                    task_candidates.append({
                        'account_id': account_id,
                        'schedule_time': f"{date} {time_point}"
                    })
            
            # 根据分配模式分配素材
            if dispatch_mode == 'random':
                for candidate in task_candidates:
                    material_id = random.choice(material_ids) if material_ids else None
                    tasks.append({
                        'plan_id': plan_id,
                        'package_id': package_id,
                        'platform': platform,
                        'account_id': candidate['account_id'],
                        'material_id': material_id,
                        'schedule_time': candidate['schedule_time'],
                        'publish_mode': 'auto'
                    })
            elif dispatch_mode in ('fixed', 'round_robin'):
                for i, candidate in enumerate(task_candidates):
                    material_id = material_ids[i % len(material_ids)] if material_ids else None
                    tasks.append({
                        'plan_id': plan_id,
                        'package_id': package_id,
                        'platform': platform,
                        'account_id': candidate['account_id'],
                        'material_id': material_id,
                        'schedule_time': candidate['schedule_time'],
                        'publish_mode': 'auto'
                    })
        
        elif mode == 'date_range':
            # 日期范围发布
            start_date = datetime.strptime(time_strategy.get('start_date'), '%Y-%m-%d')
            end_date = datetime.strptime(time_strategy.get('end_date'), '%Y-%m-%d')
            per_day = time_strategy.get('per_account_per_day', 1)
            
            if not isinstance(per_day, int) or not 1 <= per_day <= 100:
                raise DraftError(422, '每日发布次数无效')
            current_date = start_date
            material_index = 0
            
            while current_date <= end_date and material_index < len(material_ids):
                for account_id in account_ids:
                    # 每天生成 per_day 个任务
                    for i in range(per_day):
                        # 循环使用时间点
                        time_point = time_points[i % len(time_points)]
                        
                        if material_index < len(material_ids):
                            tasks.append({
                                'plan_id': plan_id,
                                'package_id': package_id,
                                'platform': platform,
                                'account_id': account_id,
                                'material_id': material_ids[material_index],
                                'schedule_time': f"{current_date.strftime('%Y-%m-%d')} {time_point}",
                                'publish_mode': 'auto'
                            })
                            material_index += 1
                current_date += timedelta(days=1)
        
        return tasks
    
    # ========== PublishTask 查询 ==========
    
    def get_tasks_by_package(self, package_id):
        """获取任务包下的所有任务"""
        try:
            with sqlite3.connect(self.db_path) as conn:
                conn.row_factory = sqlite3.Row
                cursor = conn.cursor()
                
                cursor.execute("""
                    SELECT * FROM publish_tasks 
                    WHERE package_id = ? 
                    ORDER BY schedule_time
                """, (package_id,))
                rows = cursor.fetchall()
                
                return [dict(row) for row in rows]
        except Exception as e:
            print(f"Error getting tasks: {e}")
            return []
    
    def get_all_tasks(self, filters=None):
        """获取所有任务（支持筛选）"""
        try:
            with sqlite3.connect(self.db_path) as conn:
                conn.row_factory = sqlite3.Row
                cursor = conn.cursor()
                
                query = "SELECT * FROM publish_tasks WHERE 1=1"
                params = []
                
                if filters:
                    if 'plan_id' in filters:
                        query += " AND plan_id = ?"
                        params.append(filters['plan_id'])
                    if 'status' in filters:
                        query += " AND status = ?"
                        params.append(filters['status'])
                    if 'platform' in filters:
                        query += " AND platform = ?"
                        params.append(filters['platform'])
                
                query += " ORDER BY created_at DESC LIMIT 200"
                
                cursor.execute(query, params)
                rows = cursor.fetchall()
                
                return [dict(row) for row in rows]
        except Exception as e:
            print(f"Error getting tasks: {e}")
            return []

campaign_manager = CampaignManager()
