# Windows PowerShell 5.1 / PowerShell 7, Python 3.10+ (standard library only).
# Defaults to restoring missing directories. -CheckOnly never fetches or writes.
[CmdletBinding()]
param([switch]$CheckOnly, [string]$Python)

$ErrorActionPreference = 'Stop'
$project = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$cache = Join-Path $project '.cache'
$mode = if ($CheckOnly) { 'check' } else { 'restore' }
if (-not $Python) {
    foreach ($candidate in @('.cache/prism-venv/Scripts/python.exe', '.venv/Scripts/python.exe')) {
        $path = Join-Path $project $candidate
        if (Test-Path -LiteralPath $path -PathType Leaf) { $Python = $path; break }
    }
    if (-not $Python) {
        # Do not invoke the Windows Store installer alias on a clean machine.
        $Python = Get-Command -Name python, python3 -CommandType Application -All -ErrorAction SilentlyContinue |
            Where-Object { $_.Source -notmatch '[\\/]WindowsApps[\\/]' } |
            Select-Object -ExpandProperty Source -First 1
    }
    if (-not $Python) { throw 'Install Python 3.10+ or specify -Python path/to/python.exe.' }
}

# ASCII source also works over Windows PowerShell's legacy pipeline encoding.
# Keep all archive handling and digest calculations in the standard library.
$program = @'
import concurrent.futures
import hashlib
import http.client
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
import time
import urllib.request
from urllib.parse import urlsplit
import zipfile

# Directory, public GitHub repository, immutable commit, normalized LF SHA-256.
PINS = {
    "Game-Ad-Creative-Automation": (
        "xiaobao0818/Game-Ad-Creative-Automation", "1a03ecb892464fc4f9b9c49b267abbc0b672852c", {
            "LICENSE": "d9ecce66def44a93e11ca8ac0c101974b7fe8d8034d34812677f9612d150c185",
            "server/src/agents/video-generator.ts": "2e88493941eebd010e1bdd03ae6c3831a7e6aad57bcd605e849866fe52766f61",
        }),
    "mpt-code": (
        "harry0703/MoneyPrinterTurbo", "f7045ec6bbfebfcc670db2033c3ba238d96e1f58", {
            "LICENSE": "87dd19b6a0779e14a91c1b06423ef251df37e89666160c031130a26bae68c229",
            "app/services/video.py": "44a04098fb3aad83db97a8a44380179df493d5999b9c7d764c275bed555a631e",
        }),
    "MatrixMedia": (
        "hanliang97/MatrixMedia", "8bac64538b2f58e2ceec2a137864844eb199cb0f", {
            "LICENSE": "8177f97513213526df2cf6184d8ff986c675afb514d4e68a404010521b880643",
            "package.json": "27e4d58fbbbe0f56dd43c1c4a2dd5ddb2e549bf4d7c997b2bd7eb10dd3ce43a0",
            "src/main/cli/parsePublishArgs.js": "f90f2ad4b4e90acc9c1e9d7117c349096e5e5e7af1bdbae4de5b704b3f030776",
            "src/main/services/upLoad/uploadTimeouts.js": "cfab9d467e04237b65658bbd8c8f754f9478ff6654be301f057fdd0b48fed5ac",
            "src/shared/accountIdentity.js": "0bfac1ce2b0722ebc59825799ebaf6c775bd54ec635e663b92fbc6a2805c801a",
            "src/shared/accountIdentityCore.cjs": "c9772cf142f21d20f8514072e584eb34abab953551dc0b4c2ebc1d2023300543",
            "src/shared/accountPartition.js": "a7fd58d87c27e5e330ded174588213a9c68379b57a8d1ad5f73c6b67575932ef",
            "src/shared/accountPublishSettings.js": "47292c87cefafd05e2fdde988fbd71aa9adea9c79c50000872fcc283fd25be29",
            "src/shared/creativeStatement.js": "c0f38566d178fbc2d5029bacd377f07e5348b3602476b179034142a77f3ca10a",
            "src/shared/productLinkInput.js": "c5b5702a0a06b2c096ac3f8bb5300daa0d11bedb4683818526cc1d711f491411",
            "src/shared/publishPlatforms.js": "2a67ba8971eb7d258eae38c72356a6ab0f78390f9330413763b56b34bfccb0b5",
            "src/shared/publishedVideoLink.js": "2ceee91a844fde7bf6f2065b8c63f2c71cd2bf4a44dc62eddb36d21da90a2061",
            "src/shared/videoLink.js": "98d55130be0f75aa5a3514be31411d5ba8a7bd07fc9229001d7cf665bf9404fe",
            "src/shared/videoMetadata.js": "da3a306e771f0e0f91bdd43f8c38349be585c6d69bd47edfb92b59f28e3bdc60",
            "src/shared/videoSchedule.js": "954675aee7c099bc41ce07b7b5979ef689af389035e9f9ee68dbbd9d8858d6eb",
        }),
    "ad_open_sdk_go": (
        "oceanengine/ad_open_sdk_go", "c344b34a9bce5f65dea9490e0e273ddfc4d8a4c8", {
            "LICENSE": "43070e2d4e532684de521b885f385d0841030efa2b1a20bafb76133a5e1379c1",
            "go.mod": "0326e1ceab10b3d28324a3453bc4dbbe0f42bd3897e42213e74e8489f9e76b32",
            "go.sum": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            "client.go": "4a5422ef958676a91b3e787ef6d2c87bd135dd7e4acd5055f53bfffc4cce2ed9",
        }),
}
# Each SDK directory digest covers every .go filename and its normalized
# content digest, in sorted filename order. Excludes docs and examples.
GO_SOURCES = {
    "api": (1211, "55d961812c0e2cb510ca99f6c54813ae43b7b5532c88d59790be3faa9a7c030e"),
    "config": (1, "082e8c4388ac7de5fe48fc618d220cbe0c575f863fad0e7976c19367776e77c7"),
    "middleware": (3, "ee2f9dc56bfbbb89bc0dc99c6a37eb568e39f767314ee0a90cd4eba59a2cbb85"),
    "models": (10451, "deae1cbed0eb5fb0a5bf28429884173a64438899c5c807763a68ccf2c4e3c528"),
}
SDK = "ad_open_sdk_go"
MAX_FILE = 8 << 20


def regular(path, folder=False):
    info = path.lstat()
    linked = stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400
    expected = stat.S_ISDIR if folder else stat.S_ISREG
    if linked or not expected(info.st_mode):
        raise ValueError(f"unsafe link or wrong file type: {path}")
    return info


def digest(path):
    if regular(path).st_size > MAX_FILE:
        raise ValueError(f"oversized file: {path}")
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).digest()


def verify(base, name):
    regular(base, folder=True)
    _, commit, files = PINS[name]
    count = len(files)
    for relative, checksum in files.items():
        path = base / relative
        parent = base
        for part in Path(relative).parts[:-1]:
            parent /= part
            regular(parent, folder=True)
        if digest(path).hex() != checksum:
            raise ValueError(f"SHA-256 mismatch: vendor/{name}/{relative}")

    if name == SDK:
        build_suffixes = {".go", ".s", ".syso", ".c", ".h", ".cpp", ".cc"}
        if {p.name for p in base.iterdir() if p.suffix.lower() in build_suffixes} != {"client.go"}:
            raise ValueError("unexpected Go source in SDK root")
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as workers:
            for folder, (size, checksum) in GO_SOURCES.items():
                directory = base / folder
                regular(directory, folder=True)
                names = sorted(p.name for p in directory.iterdir())
                if len(names) != size:
                    raise ValueError(f"expected {size} files in {name}/{folder}, got {len(names)}")
                h = hashlib.sha256()
                for filename, sha in zip(names, workers.map(digest, (directory / f for f in names))):
                    h.update(filename.encode("utf-8") + b"\0" + sha)
                if h.hexdigest() != checksum:
                    raise ValueError(f"SDK source mismatch: {name}/{folder}")
                count += size
    print(f"Verified {name} @ {commit} ({count} required files)", flush=True)


def proxy_for(host):
    setting = os.getenv("HTTPS_PROXY") or os.getenv("https_proxy")
    bypass = os.getenv("NO_PROXY") or os.getenv("no_proxy")
    if bypass and urllib.request.proxy_bypass_environment(host, {"no": bypass}):
        return None
    if not setting and sys.platform == "win32":
        setting = urllib.request.getproxies_registry().get("https")
        if setting and urllib.request.proxy_bypass_registry(host):
            return None
    if not setting:
        return None
    try:
        proxy = urlsplit(setting if "://" in setting else "http://" + setting)
        if (not proxy.hostname or proxy.scheme not in ("http", "https") or "@" in proxy.netloc
                or proxy.query or proxy.fragment or proxy.path not in ("", "/")):
            raise ValueError
        return proxy.scheme, proxy.hostname, proxy.port or (443 if proxy.scheme == "https" else 80)
    except ValueError:
        raise ValueError("Use a valid HTTP(S) proxy without credentials.") from None


def request_file(host, url, destination, limit):
    headers = {"User-Agent": "GameOps-vendor-restore"}
    if host == "api.github.com":
        headers["Accept"] = "application/vnd.github.raw+json"
    proxy = proxy_for(host)
    if proxy and proxy[0] == "https":
        return tls_proxy_file(host, url, destination, limit, proxy, headers)
    conn = http.client.HTTPSConnection(*proxy[1:], timeout=30) if proxy else http.client.HTTPSConnection(host, timeout=30)
    if proxy:
        # The tunnel carries TLS verified against the original GitHub hostname.
        conn.set_tunnel(host, 443)
    try:
        conn.request("GET", url, headers=headers)
        response = conn.getresponse()
        if response.status != 200:
            raise OSError(f"GitHub HTTP {response.status}")
        total = 0
        with destination.open("wb") as out:
            while block := response.read(131072):
                total += len(block)
                if total > limit:
                    raise ValueError("download exceeds size limit")
                out.write(block)
        if response.length:
            raise OSError("incomplete download")
    finally:
        conn.close()


def tls_proxy_file(host, url, destination, limit, proxy, headers):
    # The stdlib supports HTTP CONNECT only. Windows curl supports TLS-in-TLS.
    import subprocess
    address = f"[{proxy[1]}]" if ":" in proxy[1] else proxy[1]
    curl = Path(os.environ["SystemRoot"]) / "System32/curl.exe"
    args = [str(curl), "--disable", "--silent", "--fail", "--proto", "=https",
            "--proxy", f"https://{address}:{proxy[2]}", "--connect-timeout", "20",
            "--max-time", "180", "--max-filesize", str(limit), "--output", str(destination),
            "--write-out", "%{http_code}"]
    for key, value in headers.items():
        args.extend(["--header", f"{key}: {value}"])
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR", "TEMP", "TMP", "HOME") if k in os.environ}
    proc = subprocess.run([*args, f"https://{host}{url}"], env=env, capture_output=True,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), timeout=190)
    if proc.returncode or proc.stdout != b"200":
        raise OSError("HTTPS proxy request failed")


def download(host, url, destination, limit):
    if host == "raw.githubusercontent.com":
        _, owner, repo, commit, filename = url.split("/", 4)
        alternate = ("api.github.com", f"/repos/{owner}/{repo}/contents/{filename}?ref={commit}")
    else:
        alternate = host, url
    for attempt in range(3):
        try:
            source = alternate if attempt == 1 else (host, url)
            request_file(*source, destination, limit)
            return
        except (OSError, http.client.HTTPException):
            if attempt == 2:
                raise OSError(f"GitHub download failed for {url}; check TLS and proxy settings") from None
            time.sleep(1 << attempt)


def unpack_sdk(archive, base, prefix):
    # Never extract an arbitrary archive path. Only root files and the four
    # single-level Go packages are used by the two local build targets.
    with zipfile.ZipFile(archive) as source:
        total = 0
        for entry in source.infolist():
            if not entry.filename.startswith(prefix):
                continue
            relative = entry.filename[len(prefix):]
            if relative not in PINS[SDK][2] and not re.fullmatch(
                    r"(?:api|config|middleware|models)/[A-Za-z0-9_][A-Za-z0-9_.-]*\.go", relative):
                continue
            total += entry.file_size
            if entry.file_size > MAX_FILE or total > 64 << 20:
                raise ValueError("invalid SDK archive size")
            path = base / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as target:
                target.write(source.read(entry))


def fetch(base, name):
    repository, commit, files = PINS[name]
    print(f"Fetching {repository} @ {commit}", flush=True)
    if name == SDK:
        archive = base.parent / "sdk.zip"
        download("codeload.github.com", f"/{repository}/zip/{commit}", archive, 128 << 20)
        unpack_sdk(archive, base, f"{SDK}-{commit}/")
    else:
        # Skip desktop apps, bundled media, model providers and app credentials.
        def raw(relative):
            path = base / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            download("raw.githubusercontent.com", f"/{repository}/{commit}/{relative}", path, MAX_FILE)
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            list(pool.map(raw, files))


def run(project, check):
    vendor, cache = project / "vendor", project / ".cache"
    if os.path.lexists(vendor):
        regular(vendor, folder=True)
    missing = []
    for name in PINS:
        if os.path.lexists(vendor / name):
            verify(vendor / name, name)
        else:
            missing.append(name)
    if not missing:
        return
    if check:
        raise ValueError("missing vendor directories: " + ", ".join(missing))
    cache.mkdir(exist_ok=True)
    regular(cache, folder=True)
    vendor.mkdir(exist_ok=True)
    regular(vendor, folder=True)
    with tempfile.TemporaryDirectory(prefix="vendor-", dir=cache) as stage:
        for name in missing:
            base = Path(stage) / name
            base.mkdir()
            fetch(base, name)
            verify(base, name)
            regular(vendor, folder=True)
            target = vendor / name
            if os.path.lexists(target):
                raise FileExistsError(f"refusing to replace {target}")
            base.rename(target)


if __name__ == "__main__":
    try:
        if sys.version_info < (3, 10):
            raise ValueError("Python 3.10 or newer is required")
        root = Path(sys.argv[1]).resolve(strict=True)
        if os.name == "nt":
            if root.drive.startswith("\\\\"):
                raise ValueError("use a local project drive")
            root = Path("\\\\?\\" + str(root))  # long generated Go filenames
        run(root, sys.argv[2] == "check")
    except Exception as exc:
        print(f"Vendor verification failed: {exc}", file=sys.stderr)
        print("Keep existing directories intact. Inspect mismatches before restoring.", file=sys.stderr)
        sys.exit(1)
'@

$saved = @{}
try {
    foreach ($name in @('TMP', 'TEMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA')) {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name)
        [Environment]::SetEnvironmentVariable($name, $cache)
    }
    $program | & $Python -I -B -X utf8 - $project $mode
    if ($LASTEXITCODE -ne 0) { throw 'Vendor check failed.' }
} finally {
    foreach ($name in $saved.Keys) {
        [Environment]::SetEnvironmentVariable($name, $saved[$name])
    }
}
