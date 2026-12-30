"""Offline exercise for restore-vendor.ps1. Run after the four sources exist.

Uses the real pinned local sources. HTTP is blocked and replaced by a local
fixture. The synthetic ZIP uses one source per SDK package for quick extraction
tests; the production manifest is checked in full first.
"""
import hashlib
import http.client
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch
import urllib.request
from zipfile import ZipFile

PROJECT = Path(__file__).resolve().parents[1]
SOURCE = Path("\\\\?\\" + str(PROJECT)) if os.name == "nt" else PROJECT
CACHE = PROJECT / ".cache"
SCRIPT = PROJECT / "tools" / "restore-vendor.ps1"


def load_program():
    text = SCRIPT.read_text(encoding="ascii")
    program = text.split("$program = @'\n", 1)[1].split("\n'@", 1)[0]
    module = {"__name__": "offline_vendor_test"}
    exec(compile(program, str(SCRIPT), "exec"), module)
    return module


class VendorRestore(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.blocker = patch.object(http.client, "HTTPSConnection", side_effect=AssertionError("network disabled"))
        cls.blocker.start()
        cls.addClassCleanup(cls.blocker.stop)
        CACHE.mkdir(exist_ok=True)
        vendor = load_program()
        vendor["regular"](CACHE, folder=True)
        vendor["run"](SOURCE, True)

    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="vendor-offline-", dir=CACHE)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.vendor = self.root / "vendor"
        self.mod = load_program()
        self.mod["print"] = lambda *args, **kwargs: None  # only local fixture reads below
        self.run_restore = self.mod["run"]
        self.pins = self.mod["PINS"]
        self.sdk = self.mod["SDK"]
        self.files = {}
        for name, (repo, commit, files) in self.pins.items():
            self.assertRegex(commit, r"^[0-9a-f]{40}$")
            for filename in files:
                path = SOURCE / "vendor" / name / filename
                self.files[f"/{repo}/{commit}/{filename}"] = path
        self.sdk_samples = {}
        for folder in self.mod["GO_SOURCES"]:
            source = min((SOURCE / "vendor" / self.sdk / folder).glob("*.go"), key=lambda p: (len(p.name), p.name))
            self.sdk_samples[f"{folder}/{source.name}"] = source
            sha = hashlib.sha256(source.read_bytes().replace(b"\r\n", b"\n")).digest()
            digest = hashlib.sha256(source.name.encode() + b"\0" + sha).hexdigest()
            self.mod["GO_SOURCES"][folder] = 1, digest
        self.mod["download"] = self.fake_download
        self.requests = []

    def fake_download(self, host, path, destination, limit):
        self.assertTrue(destination.is_relative_to(self.root / ".cache"))
        self.requests.append(path)
        if host == "raw.githubusercontent.com":
            # Simulate autocrlf even on a machine checked out with Unix LF.
            data = self.files[path].read_bytes().replace(b"\r\n", b"\n")
            destination.write_bytes(data.replace(b"\n", b"\r\n"))
            return
        self.assertEqual(host, "codeload.github.com")
        repo, commit, files = self.pins[self.sdk]
        self.assertEqual(path, f"/{repo}/zip/{commit}")
        prefix = f"{self.sdk}-{commit}/"
        with ZipFile(destination, "w") as z:
            for filename in files:
                z.writestr(prefix + filename, self.files[f"/{repo}/{commit}/{filename}"].read_bytes())
            for filename, source in self.sdk_samples.items():
                z.writestr(prefix + filename, source.read_bytes())
            z.writestr(prefix + "models/../../escaped.go", b"skipped")
            z.writestr(prefix + "examples/unused.go", b"skipped")

    def test_restore_verify_and_preserve(self):
        with self.assertRaisesRegex(ValueError, "missing vendor"):
            self.run_restore(self.root, True)
        self.assertFalse(self.requests)
        self.assertFalse(self.vendor.exists())
        self.run_restore(self.root, False)
        self.assertEqual(len(self.requests), 20)
        self.assertEqual(set(self.pins), {p.name for p in self.vendor.iterdir()})
        self.assertFalse(list(self.root.rglob("escaped.go")))
        self.assertFalse(list(self.root.rglob("unused.go")))
        self.assertFalse(list((self.root / ".cache").iterdir()))
        self.requests.clear()
        matrix = self.vendor / "MatrixMedia"
        self.check_matrix_imports(matrix)
        marker = matrix / "local.txt"
        marker.write_bytes(b"keep")
        self.run_restore(self.root, True)
        self.run_restore(self.root, False)
        self.assertEqual(marker.read_bytes(), b"keep")
        self.assertFalse(self.requests)
        dependency = matrix / "src/shared/accountIdentityCore.cjs"
        dependency.write_bytes(b"edited locally")
        for check in (True, False):
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                self.run_restore(self.root, check)
        self.assertEqual(dependency.read_bytes(), b"edited locally")
        self.assertFalse(self.requests)

    def check_matrix_imports(self, matrix):
        # The five direct imports also exercise the transitive JS/CJS files.
        js = """
            import {parseMultiPublishRequest} from './src/main/cli/parsePublishArgs.js';
            import {buildAccountPartitionOf} from './src/shared/accountIdentity.js';
            import {isDefaultPublishToDraftEnabled} from './src/shared/accountPublishSettings.js';
            import {resolvedLink} from './src/shared/publishedVideoLink.js';
            import {CLI_PUBLISH_TIMEOUT_MS} from './src/main/services/upLoad/uploadTimeouts.js';
            const result = parseMultiPublishRequest({
              platform:'dy', title:'offline', phone:'test-account', file:'fixture.mp4'
            });
            if (!result.ok || !CLI_PUBLISH_TIMEOUT_MS ||
                [buildAccountPartitionOf,isDefaultPublishToDraftEnabled,resolvedLink]
                  .some(f => typeof f !== 'function')) throw Error('incomplete parser');
        """
        env = {k: os.environ[k] for k in ("PATH", "SYSTEMROOT", "WINDIR") if k in os.environ}
        env.update({k: str(self.root) for k in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMP", "TEMP", "TMPDIR")})
        env["NODE_DISABLE_COMPILE_CACHE"] = "1"
        subprocess.run(["node", "--no-warnings", "--input-type=module", "-e", js],
                       check=True, cwd=matrix, env=env, timeout=20)

    def test_existing_incomplete_directory_stops_before_download(self):
        target = self.vendor / "mpt-code"
        target.mkdir(parents=True)
        with self.assertRaises(FileNotFoundError):
            self.run_restore(self.root, False)
        self.assertFalse(self.requests)
        self.assertEqual(list(self.vendor.iterdir()), [target])

    def test_corrupt_download_does_not_publish_directory(self):
        def broken(host, path, destination, limit):
            destination.write_bytes(b"unexpected contents")

        self.mod["download"] = broken
        with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
            self.run_restore(self.root, False)
        self.assertFalse(list(self.vendor.iterdir()))
        self.assertFalse(list((self.root / ".cache").iterdir()))

    def test_bad_sdk_digest_or_file_count_is_rejected(self):
        self.run_restore(self.root, False)
        folder = self.vendor / self.sdk / "models"
        next(folder.glob("*.go")).write_bytes(b"package different")
        with self.assertRaisesRegex(ValueError, "SDK source mismatch"):
            self.run_restore(self.root, True)
        (folder / "extra.go").write_bytes(b"package extra")
        with self.assertRaisesRegex(ValueError, "expected 1 files"):
            self.run_restore(self.root, True)

    def test_proxy_hosts_and_privacy(self):
        github = "raw.githubusercontent.com"
        proxy = self.mod["proxy_for"]
        with patch("os.getenv", side_effect={"HTTPS_PROXY": "http://127.0.0.1:12345"}.get):
            self.assertEqual(proxy(github), ("http", "127.0.0.1", 12345))
        with patch("os.getenv", side_effect={"HTTPS_PROXY": "https://proxy.invalid"}.get):
            self.assertEqual(proxy(github), ("https", "proxy.invalid", 443))
        with patch("os.getenv", side_effect={"HTTPS_PROXY": "localhost:12345", "NO_PROXY": "githubusercontent.com"}.get):
            self.assertIsNone(proxy(github))
        with patch("os.getenv", side_effect={"HTTPS_PROXY": "http://sample:do-not-echo@proxy.invalid"}.get):
            with self.assertRaises(ValueError) as problem:
                proxy(github)
            self.assertNotIn("do-not-echo", str(problem.exception))
        with (patch("os.getenv", return_value=None), patch("sys.platform", "win32"),
              patch.object(urllib.request, "getproxies_registry", return_value={"https": "http://127.0.0.1:12345"}, create=True),
              patch.object(urllib.request, "proxy_bypass_registry", return_value=False, create=True)):
            self.assertEqual(proxy(github), ("http", "127.0.0.1", 12345))

    def test_connect_and_github_fallback(self):
        program = load_program()
        program["proxy_for"] = lambda host: ("http", "127.0.0.1", 12345)
        connection = Mock()
        response = connection.getresponse.return_value
        response.status = 200
        response.length = 0
        response.read.side_effect = [b"fixture", b""]
        destination = self.root / "download"
        with patch.object(http.client, "HTTPSConnection", return_value=connection):
            program["request_file"]("raw.githubusercontent.com", "/test", destination, 512)
            connection.set_tunnel.assert_called_once_with("raw.githubusercontent.com", 443)
            self.assertNotIn("Authorization", connection.request.call_args.kwargs["headers"])
            self.assertEqual(destination.read_bytes(), b"fixture")
        request = Mock(side_effect=[ConnectionResetError(), None])
        program["request_file"] = request
        repo, commit, _ = self.pins["mpt-code"]
        with patch("time.sleep", return_value=None):
            program["download"]("raw.githubusercontent.com", f"/{repo}/{commit}/LICENSE", destination, 512)
        self.assertEqual(request.call_count, 2)
        self.assertEqual(request.call_args.args[:2], ("api.github.com", f"/repos/{repo}/contents/LICENSE?ref={commit}"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
