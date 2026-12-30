from __future__ import annotations

import os
from functools import lru_cache
from typing import Optional, Any

from fastapi_app.core.config import settings


@lru_cache(maxsize=1)
def get_redis() -> Optional[Any]:
    """获取 Redis 客户端实例"""
    local = os.getenv("PRISM_LOCAL_STUDIO") == "1"
    if local and os.getenv("PRISM_STUDIO_QUEUE") != "1":
        return None  # Isolated tests and offline previews never connect to a desktop Redis.
    # 默认 Redis URL
    default_url = "redis://localhost:6379/0"

    # 获取配置的 URL，如果为空则使用默认值
    url = getattr(settings, 'REDIS_URL', None)
    if not url or not isinstance(url, str):
        url = default_url

    url = url.strip()
    if not url:
        url = default_url

    # 确保 URL 格式正确
    if not url.startswith(('redis://', 'rediss://', 'unix://')):
        url = f"redis://{url}"

    try:
        import redis  # type: ignore
    except ImportError:
        return None

    try:
        # The bundled Windows Redis uses RESP2 and does not implement HELLO.
        if local:
            from urllib.parse import urlsplit
            target = urlsplit(url)
            from fastapi_app.services.studio_queue import PORT
            if target.hostname != "127.0.0.1" or target.port != PORT or not target.password:
                return None
            return redis.Redis.from_url(url, decode_responses=True, protocol=2, socket_connect_timeout=1,
                                        socket_timeout=3, retry_on_timeout=False)
        return redis.Redis.from_url(url, decode_responses=True, protocol=2)
    except Exception as e:
        # 如果连接失败，记录错误但不抛出异常
        import logging
        logging.warning(f"Failed to connect to Redis at {url}: {e}")
        return None
