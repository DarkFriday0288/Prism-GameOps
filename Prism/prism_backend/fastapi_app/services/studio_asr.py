"""Local video transcription using a separate, short-lived Qwen3-ASR runtime."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import subprocess
import tempfile
import wave

from fastapi import HTTPException

from fastapi_app.services.tool_catalog import prism_tool
from utils.subprocesses import hidden_process_kwargs

ROOT = Path(__file__).resolve().parents[4]
CACHE = ROOT / ".cache/asr"
FFMPEG = ROOT / "node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe"
WORKER = Path(__file__).with_name("studio_asr_worker.py")
def _model_dir():
    configured = os.getenv("PRISM_ASR_MODEL")
    if not configured and (CACHE / "model.txt").is_file():
        configured = (CACHE / "model.txt").read_text(encoding="utf-8-sig").strip()
    return (ROOT / (configured or ".cache/models/Qwen3-ASR-1.7B")).resolve()


MODEL = _model_dir()
LANGUAGES = {"auto": "", "zh": "Chinese", "en": "English", "yue": "Cantonese",
             "ja": "Japanese", "ko": "Korean", "fr": "French", "de": "German", "es": "Spanish"}
MAX_SECONDS = 600


def _environment(python):
    env = {key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT",
           "SYSTEMDRIVE", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE") if key in os.environ}
    for key, relative in {
        "HOME": "home", "USERPROFILE": "home", "TEMP": "tmp", "TMP": "tmp", "TMPDIR": "tmp",
        "APPDATA": "home/AppData/Roaming", "LOCALAPPDATA": "home/AppData/Local", "HF_HOME": "hf",
        "TORCH_HOME": "torch", "NUMBA_CACHE_DIR": "numba", "CUDA_CACHE_PATH": "cuda",
        "XDG_CACHE_HOME": "cache", "MPLCONFIGDIR": "mpl", "TORCHINDUCTOR_CACHE_DIR": "inductor",
        "TRITON_CACHE_DIR": "triton",
    }.items():
        path = CACHE / relative
        path.mkdir(parents=True, exist_ok=True)
        env[key] = str(path)
    env.update(PRISM_ASR_MODEL=str(MODEL),
               PATH=os.pathsep.join([str(python.parent), str(Path(env.get("SYSTEMROOT", "")) / "System32")]),
               HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
               HF_HUB_DISABLE_PROGRESS_BARS="1", TOKENIZERS_PARALLELISM="false",
               PYTHONIOENCODING="utf-8", PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1")
    return env


def _recognize(source, language):
    try:
        python = Path(os.getenv("PRISM_ASR_PYTHON") or (CACHE / "python.txt").read_text(encoding="utf-8-sig").strip())
        if (not python.is_absolute() or not python.is_file() or not FFMPEG.is_file()
                or not (MODEL / "model.safetensors.index.json").is_file()
                or not (CACHE / "lib/qwen_asr/core/transformers_backend").is_dir()):
            raise FileNotFoundError
    except OSError:
        raise HTTPException(503, "本机 Qwen3-ASR 环境未就绪，请检查模型和独立 Python 环境。") from None

    # The API and Prism CLI may run in different processes. On Windows the
    # system also removes this lock if the parent exits unexpectedly.
    temporary = getattr(os, "O_TEMPORARY", 0)
    lock = CACHE / "running.lock"
    try:
        fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL | temporary, 0o600)
    except (FileExistsError, PermissionError):
        raise HTTPException(409, "另一段视频正在转录，请稍后再试。") from None
    try:
        env = _environment(python)
        options = dict(cwd=CACHE, env=env, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       stdout=subprocess.PIPE, **hidden_process_kwargs())
        with tempfile.TemporaryDirectory(dir=env["TEMP"]) as directory:
            audio = Path(directory) / "speech.wav"
            decoded = subprocess.run([
                str(FFMPEG), "-nostdin", "-v", "error", "-protocol_whitelist", "file",
                "-format_whitelist", "mov,matroska,webm,avi,mpeg,mpegts,flv,asf",
                "-i", str(source), "-map", "0:a:0", "-vn", "-t", str(MAX_SECONDS + 1),
                "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", str(audio),
            ], timeout=15, **options)
            if decoded.returncode:
                raise HTTPException(422, "无法读取音轨，请选择带有声音的视频。")
            with wave.open(str(audio), "rb") as stream:
                duration = stream.getnframes() / stream.getframerate()
            if duration > MAX_SECONDS:
                raise HTTPException(422, "单次本地转录支持 10 分钟以内的音轨，请先分段。")
            output = subprocess.run([str(python), "-I", "-B", "-X", "utf8", str(WORKER),
                                     str(audio), LANGUAGES[language]], timeout=95, **options)
            result = json.loads(output.stdout.decode("utf-8")) if not output.returncode else {}
            if result.get("error") == "memory":
                raise HTTPException(503, "显存不足，请关闭其他占用显存的应用后重试。")
            if result.get("error") == "empty":
                raise HTTPException(422, "没有识别到人声，请选择有清晰对白的视频。")
            if not result.get("transcript"):
                raise HTTPException(503, "本机语音模型未能完成识别，请检查模型环境。")
            spoken = result.get("language")
            code = next((k for k, v in LANGUAGES.items() if v == spoken), spoken or language)
            return {"transcript": result["transcript"], "duration": duration, "language": code}
    except subprocess.TimeoutExpired:
        raise HTTPException(504, "本地转录超时，已停止识别，请缩短视频后重试。") from None
    except (OSError, ValueError, wave.Error):
        raise HTTPException(503, "无法启动本地转录，请检查运行环境和视频格式。") from None
    finally:
        os.close(fd)
        if not temporary:
            lock.unlink(missing_ok=True)


async def transcribe(db, file_id, language):
    if os.getenv("PRISM_LOCAL_STUDIO") != "1":
        raise HTTPException(404, "本地语音识别未启用。")
    language = (language or "auto").strip().lower()
    if language not in LANGUAGES:
        raise HTTPException(400, "不支持该语言代码，请改用自动识别。")
    row = db.execute("SELECT file_path FROM file_records WHERE id = ?", (file_id,)).fetchone()
    if not row or not row[0]:
        raise HTTPException(404, "找不到此视频素材。")
    from fastapi_app.api.v1.files.services import FileService
    directory = FileService().video_dir.resolve()
    raw = Path(row[0])
    if raw.anchor.startswith("\\\\") or not directory.is_relative_to(ROOT):
        raise HTTPException(403, "仅支持本地视频素材库中的文件。")
    source = (directory / raw).resolve()
    if not source.is_relative_to(directory) or not source.is_file():
        raise HTTPException(404, "素材库中找不到此视频。")
    return {"file_id": file_id, **await asyncio.to_thread(_recognize, source, language)}


@prism_tool(category="files", description="使用本地 Qwen3-ASR 将指定视频素材转为文字，不上传音视频，不改写原稿。",
            parameters={"type": "object", "required": ["file_id"], "additionalProperties": False,
                        "properties": {"file_id": {"type": "integer", "minimum": 1},
                                       "language": {"type": "string", "default": "auto",
                                                    "enum": ["auto", "zh", "en", "yue", "ja", "ko", "fr", "de", "es"]}}})
async def studio_transcribe_video(file_id: int, language: str = "auto") -> dict:
    """Example arguments: {"file_id": 1, "language": "auto"}. Returns transcript, language and duration."""
    if os.getenv("PRISM_LOCAL_STUDIO") != "1":
        return {"error": "本地语音识别未启用。"}
    from fastapi_app.db.session import main_db_pool
    try:
        with main_db_pool.get_connection() as db:
            return {"success": True, "data": await transcribe(db, file_id, language)}
    except HTTPException as exc:
        return {"error": exc.detail}
