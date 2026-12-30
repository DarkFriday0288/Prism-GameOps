"""Prepare the local Chinese chat model without using any global model cache."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import file_digest
from pathlib import Path
import time
import requests

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".cache/llm"
MODEL = CACHE / "Qwen3-4B-Q4_K_M.gguf"
URL = f"https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF/resolve/master/{MODEL.name}"
SIZE = 2497280256
SHA = "7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5"
STEP = 32 * 1024 * 1024


def download(start):
    end = min(start + STEP, SIZE)
    part = CACHE / f"{MODEL.name}.{start}"
    for i in range(24):
        offset = start + (part.stat().st_size if part.is_file() else 0)
        if offset == end:
            return part
        try:
            with requests.Session() as session:
                session.trust_env = False
                with session.get(URL, headers={"Range": f"bytes={offset}-{end-1}", "Accept-Encoding": "identity"},
                                 stream=True, timeout=(15, 50)) as response:
                    if (response.status_code != 206 or response.headers.get("Content-Range") != f"bytes {offset}-{end-1}/{SIZE}"
                            or any(not r.url.startswith("https://") for r in [*response.history, response])):
                        raise ValueError("Model server did not return the requested segment")
                    with part.open("ab") as out:
                        for chunk in response.iter_content(128 * 1024):
                            if offset + len(chunk) > end:
                                raise ValueError("Invalid segment size")
                            out.write(chunk)
                            offset += len(chunk)
            if offset == end:
                return part
        except (requests.RequestException, ValueError):
            time.sleep(min(i + 1, 6))
    raise RuntimeError(f"Model segment {start} failed. Re-run to resume.")


def verify(path):
    with path.open("rb") as f:
        if file_digest(f, "sha256").hexdigest() != SHA:
            raise ValueError("Qwen model checksum mismatch")


def main():
    if not CACHE.resolve().is_relative_to(ROOT):
        raise ValueError("Cache must be in the project")
    CACHE.mkdir(parents=True, exist_ok=True)
    if MODEL.exists():
        verify(MODEL)
        return
    temp = MODEL.with_suffix(".gguf.part")
    with temp.open("ab") as f:
        start = f.tell()
    if start > SIZE:
        raise ValueError("Unexpected local model size")
    with ThreadPoolExecutor(max_workers=7) as pool:
        for part in pool.map(download, range(start, SIZE, STEP)):
            with temp.open("ab") as f:
                f.write(part.read_bytes())
                print(f"Qwen3 4B: {100 * f.tell() / SIZE:.1f}%", flush=True)
            part.unlink()
    verify(temp)
    temp.rename(MODEL)
    print("Qwen3 4B verified")


if __name__ == "__main__":
    main()
