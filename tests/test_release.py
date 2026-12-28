"""Offline release checks. No actual installation files or real dist/ are touched."""
import hashlib
import io
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT / "tools"))
import release


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in release.SHARED + release.SOURCE_ONLY:
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            if name == "extension/manifest.json":
                manifest = json.loads((PROJECT / name).read_bytes())
                manifest["version"] = "2.4.0"
                path.write_bytes(json.dumps(manifest).encode("utf-8"))
            elif name.endswith(".png") or name in ("tools/release.py", "tests/test_release.py"):
                path.write_bytes((PROJECT / name).read_bytes())
            else:
                path.write_bytes(b"# public\n")

    def test_reproducible_allowlist(self):
        (self.root / "tests/test_extra.py").write_bytes(b"")
        (self.root / "tests/private.py").write_bytes(b"")
        (self.root / "extension/debug.log").write_bytes(b"")
        (self.root / ".local-backup").mkdir()
        (self.root / ".local-backup/test_backup.py").write_bytes(b"private")
        (self.root / ".env").write_bytes(b"private")
        with patch.object(Path, "rglob", side_effect=AssertionError("recursive scan")):
            first = release.artifacts(self.root)
        os.utime(self.root / "README.md", (1700000000, 1700000000))
        self.assertEqual(first, release.artifacts(self.root))
        base = "GPT-Translate-2.4.0"
        self.assertEqual(set(first), {base + ".zip", base + "-source.zip", "SHA256SUMS.txt"})
        for suffix in ("", "-source"):
            folder = base + suffix
            name = folder + ".zip"
            digest = hashlib.sha256(first[name]).hexdigest()
            self.assertIn(f"{digest}  {name}\n".encode(), first["SHA256SUMS.txt"])
            with zipfile.ZipFile(io.BytesIO(first[name])) as zf:
                members = set(release.SHARED)
                if suffix:
                    members.update(release.SOURCE_ONLY)
                    members.add("tests/test_extra.py")
                self.assertEqual(zf.namelist(), sorted(folder + "/" + f for f in members))
                self.assertFalse(zf.comment)
                for info in zf.infolist():
                    rel = info.filename.split("/", 1)[1]
                    self.assertFalse(info.extra or info.comment)
                    self.assertEqual(info.date_time, (1980, 1, 1, 0, 0, 0))
                    self.assertEqual(zf.read(info), (self.root / rel).read_bytes())
                    self.assertTrue(stat.S_ISREG(info.external_attr >> 16))
                    self.assertEqual(bool(info.external_attr >> 16 & 0o111), rel in release.EXECUTABLES)

    def test_verify_is_read_only_and_catches_drift(self):
        dist = self.root / "dist"
        with self.assertRaises(release.ReleaseError):
            release.release(self.root, verify=True)
        self.assertFalse(dist.exists())
        names = release.release(self.root)
        with patch.object(Path, "write_bytes", side_effect=AssertionError("verify wrote to disk")):
            self.assertEqual(release.release(self.root, verify=True), names)
        for name in names:
            path = dist / name
            original = path.read_bytes()
            path.write_bytes(original + b"x")
            with self.assertRaises(release.ReleaseError):
                release.release(self.root, verify=True)
            self.assertEqual(path.read_bytes(), original + b"x")
            path.write_bytes(original)
        (self.root / "tests/test_install.py").write_bytes(b"# changed\n")
        with self.assertRaises(release.ReleaseError):
            release.release(self.root, verify=True)

    def test_credentials_and_identifying_information(self):
        readme = self.root / "README.md"
        readme.write_text("~/.codex %LOCALAPPDATA% " + release.HOST + ".json", encoding="utf-8")
        release.artifacts(self.root)
        # Assemble fixtures so even the distributed tests contain no credential-shaped values.
        values = [
            "sk-" + "X" * 28, "ghp_" + "x" * 36, "Bearer " + "a" * 22,
            "-----BEGIN " + "PRIVATE KEY-----", "api_key=" + "x" * 18,
            "access_token" + '": "arbitraryvalue"', "person@" + "example.invalid",
            "/Users/" + "example", "/home/" + "example", "C:\\Users\\" + "example",
            "com." + "example.host.json",
        ]
        for value in values:
            with self.subTest(kind=values.index(value)):
                readme.write_text(value, encoding="utf-8")
                with self.assertRaises(release.ReleaseError) as caught:
                    release.release(self.root)
                self.assertNotIn(value, str(caught.exception))
                self.assertFalse((self.root / "dist").exists())

    def test_missing_invalid_or_unsafe_inputs(self):
        readme = self.root / "README.md"
        readme.unlink()
        with self.assertRaises(release.ReleaseError):
            release.artifacts(self.root)
        readme.write_bytes(b"")
        manifest = self.root / "extension/manifest.json"
        original = manifest.read_bytes()
        manifest.write_bytes(b'{"version":"../bad"}')
        with self.assertRaises(release.ReleaseError):
            release.artifacts(self.root)
        manifest.write_bytes(original)
        icon = self.root / "extension/icons/icon16.png"
        icon.write_bytes(icon.read_bytes() + b"metadata")
        with self.assertRaises(release.ReleaseError):
            release.artifacts(self.root)

    def test_symlinks_rejected_before_read(self):
        target = self.root / "tests/test_extra.py"
        try:
            target.symlink_to(self.root / "README.md")
        except OSError:
            self.skipTest("Symbolic links unavailable")
        with self.assertRaises(release.ReleaseError):
            release.artifacts(self.root)
        target.unlink()
        (self.root / "dist").symlink_to(self.root / "tests", target_is_directory=True)
        with self.assertRaises(release.ReleaseError):
            release.release(self.root)


if __name__ == "__main__":
    unittest.main()
