"""Execute the pinned MoneyPrinterTurbo concat path, without starting model providers."""
import ast
import hashlib
import json
import logging
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
from typing import List

ROOT = Path(__file__).resolve().parents[1]
# Normalized LF sha256 of video.py at f7045ec6bbfebfcc670db2033c3ba238d96e1f58.
SOURCE_HASH = "44a04098fb3aad83db97a8a44380179df493d5999b9c7d764c275bed555a631e"
FUNCTIONS = {
    "_escape_ffmpeg_concat_path", "_format_ffmpeg_concat_path",
    "_describe_concat_output_progress", "_run_concat_with_heartbeat",
    "_get_configured_video_codec", "_get_effective_video_codec",
    "concat_video_clips_with_ffmpeg", "delete_files",
}
CONSTANTS = {
    "_DEFAULT_VIDEO_CODEC", "_SUPPORTED_VIDEO_CODECS", "_BT709_VIDEO_FILTER",
    "_FFMPEG_CONCAT_HEARTBEAT_SECONDS", "_DEFAULT_FFMPEG_CONCAT_TIMEOUT_SECONDS",
}


def load_concat(ffmpeg):
    # Load only the standard-library path of upstream video.py. No application
    # startup, config.toml, MoviePy, downloads, network, or model imports.
    for repo in ("MoneyPrinterTurbo", "mpt-code"):
        path = ROOT / "vendor" / repo / "app/services/video.py"
        if path.is_file():
            source = path.read_text(encoding="utf-8")
            if hashlib.sha256(source.encode()).hexdigest() == SOURCE_HASH:
                break
    else:
        raise RuntimeError("找不到已验证的 MoneyPrinterTurbo 源码，请检查 vendor 版本，见 docs/mix.md")

    tree = ast.parse(source, filename=str(path))
    tree.body = [
        node for node in tree.body
        if (isinstance(node, ast.FunctionDef) and node.name in FUNCTIONS)
        or (isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
            and node.targets[0].id in CONSTANTS)
    ]
    scope = {
        **globals(),
        "config": SimpleNamespace(app={"video_codec": "libx264", "ffmpeg_concat_timeout_seconds": 540}),
        "utils": SimpleNamespace(get_ffmpeg_binary=lambda: ffmpeg),
        "logger": logging.getLogger("MoneyPrinterTurbo"),
        "logging_utils": SimpleNamespace(bind_log_scope=lambda callback: callback),
    }
    exec(compile(tree, str(path), "exec"), scope)
    return scope["concat_video_clips_with_ffmpeg"], path.relative_to(ROOT).as_posix()


def main():
    ffmpeg, output, *clips = sys.argv[1:]
    if not clips:
        raise ValueError("至少需要一段录屏")
    concat, source = load_concat(ffmpeg)
    codec = concat(clip_files=clips, output_file=output, threads=2, output_dir=os.path.dirname(output))
    print(json.dumps({
        "engine": "MoneyPrinterTurbo", "mode": "local-python",
        "method": concat.__name__, "source": source, "sourceSha256": SOURCE_HASH,
        "codec": codec,
    }))


if __name__ == "__main__":
    main()
