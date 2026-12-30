"""Draft tables shared by the legacy initializer and workspace SQLite storage."""
import sqlite3


def ensure_draft_tables(cursor: sqlite3.Cursor) -> None:
    # 1. Plan（投放计划）表
    cursor.execute('''
    CREATE TABLE IF NOT EXISTS plans (
        plan_id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        platforms TEXT,  -- JSON数组，如 ["douyin", "kuaishou"]
        start_date TEXT,
        end_date TEXT,
        goal_type TEXT,  -- exposure/fans/conversion/other
        remark TEXT,
        status TEXT DEFAULT 'draft',  -- draft/running/finished/archived
        created_by TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
    ''')

    # 2. TaskPackage（任务包/波次）表
    cursor.execute('''
    CREATE TABLE IF NOT EXISTS task_packages (
        package_id INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        platform TEXT NOT NULL,  -- douyin/kuaishou/redbook
        account_ids_scope TEXT,  -- JSON数组，账号ID列表
        material_ids_scope TEXT,  -- JSON数组，素材ID列表
        dispatch_mode TEXT DEFAULT 'random',  -- random/fixed/round_robin
        time_strategy TEXT,  -- JSON对象，时间策略配置
        generated_task_count INTEGER DEFAULT 0,
        status TEXT DEFAULT 'draft',  -- draft/scheduled/generated/locked
        created_by TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (plan_id) REFERENCES plans(plan_id)
    )
    ''')
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_task_packages_plan_id ON task_packages(plan_id)")
