"""Verify the fixed project copy and CLI flags against an empty test profile."""
import asyncio
import json
from pathlib import Path
import sys

project = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(project / "Prism" / "prism_backend"))
from platforms.twitter import xurl_client as xurl


async def check():
    if not xurl._studio() or not xurl.xurl_available():
        raise RuntimeError("Project-local X client not found or digest mismatch")
    xurl._ROOT = project / ".cache" / "xurl-check"
    # Read only static command help, never request authentication or a post.
    probes = [
        (["--version"], "1.3.4"),
        (["auth", "apps", "add", "--help"], "--client-id"),
        (["auth", "oauth2", "--help"], "--app"),
        (["whoami", "--help"], "--username"),
        (["media", "upload", "--help"], "--category"),
        (["media", "status", "--help"], "--wait"),
        (["post", "--help"], "--media-id"),
    ]
    for args, expected in probes:
        output = await xurl._run(args, timeout=6)
        if expected not in output.get("_raw", ""):
            raise RuntimeError("Unexpected X client interface")
    return dict(version="1.3.4", cliChecks=len(probes), verified=True, oauth=False, posts=0)


result = json.dumps(asyncio.run(check()))
(project / "data" / "prism-xurl-check.json").write_text(result, encoding="utf-8")
print(result)
