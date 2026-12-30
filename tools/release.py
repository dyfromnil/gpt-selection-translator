#!/usr/bin/env python3
"""Build both public ZIPs from an explicit allowlist, or verify them without writing."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import stat
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
HOST = "com.gpttranslate.nativehost"
SHARED = (
    "README.md", "LICENSE", "PRIVACY.md", "AGENTS.md", ".gitignore", ".gitattributes",
    "CHANGELOG.md", "tests/page/index.html",
    "extension/manifest.json", "extension/background.js", "extension/content.js",
    "extension/popup.html", "extension/popup.css", "extension/popup.js",
    "extension/icons/icon16.png", "extension/icons/icon32.png",
    "extension/icons/icon48.png", "extension/icons/icon128.png",
    "host/translate.py", "host/resident.py", "host/instructions.txt", "host/result.schema.json",
    "tools/install.py", "tools/doctor.py", "tests/live.py",
    "安装或修复.command", "install.cmd", "install.sh",
)
SOURCE_ONLY = (
    "tools/make-icons.swift", "tools/release.py",
    "tests/background.test.mjs", "tests/content.test.mjs", "tests/popup.test.mjs",
    "tests/test_host.py", "tests/test_install.py", "tests/test_release.py", "tests/test_resident.py",
)
TEST_NAME = re.compile(r"(?:test_[a-z0-9_]+\.py|[a-z0-9_-]+\.test\.(?:mjs|js))")
EXECUTABLES = {"安装或修复.command", "install.sh", "host/translate.py", "tools/release.py",
               "tools/install.py", "tools/doctor.py"}
STAMP = (1980, 1, 1, 0, 0, 0)

# Match actual values, not descriptions of login methods or the public Chrome key.
SENSITIVE_VALUE = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"
    r"|\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[\w]{16,})"
    r"|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"
    r"|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}"
    r"|(?i:\bbearer\s+[a-z0-9_./+~-]{12,})"
    r"""|(?i:\b(?:[a-z]+_)?(?:api[_-]?key|secret|password|(?:refresh_|access_|id_)?token|cookie)["']?\s*[:=]\s*["']?[a-z0-9_./+~-]{8,})"""
)
USER_PATH = re.compile(r"(?i)(?:/(?:Users|home)/|[A-Z]:[/\\]+Users[/\\]+)[\w.-]+")
REVERSE_DNS = re.compile(r"(?i)(?<![\w.])com\.[a-z0-9_-]+\.[a-z0-9_-]+")
EMAIL = re.compile(r"(?i)\b[a-z0-9_.+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}\b")


class ReleaseError(ValueError):
    pass


def check_icon(name, data):
    """Allow pixel data and only the color/size EXIF template emitted by make-icons."""
    size = int(Path(name).stem[4:]).to_bytes(4, "big")
    exif = (bytes.fromhex("4d4d002a00000008000187690004000000010000001a000000000003"
                          "a00100030000000100010000a002000400000001")
            + size + bytes.fromhex("a003000400000001") + size + bytes(4))
    pos = 8
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        while pos + 12 <= len(data):
            length = int.from_bytes(data[pos:pos + 4], "big")
            tag = data[pos + 4:pos + 8]
            chunk = data[pos + 8:pos + 8 + length]
            pos += 12 + length
            if tag == b"IEND" and not length and pos == len(data):
                return
            if tag == b"eXIf" and chunk == exif:
                continue
            if tag not in (b"IHDR", b"sRGB", b"IDAT", b"gAMA", b"cHRM", b"pHYs"):
                break
    raise ReleaseError(f"{name} 含未审核的图片元数据或结构无效")


def check_text(name, data):
    try:
        text = data.decode("utf-8")
    except UnicodeError:
        raise ReleaseError(f"{name} 不是 UTF-8 文本") from None
    for number, line in enumerate(text.splitlines(), 1):
        # Diagnostics intentionally omit the matching content.
        if SENSITIVE_VALUE.search(line) or EMAIL.search(line) or USER_PATH.search(line) or "\0" in line:
            raise ReleaseError(f"{name}:{number} 可能包含凭据或个人信息")
        if any(value != HOST for value in REVERSE_DNS.findall(line)):
            raise ReleaseError(f"{name}:{number} 含未经批准的本机助手标识")


def safe_path(root, name):
    path = root
    for part in name.split("/"):
        path = path / part
        if part in ("", ".", "..") or path.is_symlink():
            raise ReleaseError(f"{name} 路径不安全")
    return path


def snapshot(root):
    tests = safe_path(root, "tests")
    names = set(SHARED + SOURCE_ONLY)
    if tests.is_dir():
        # Never walk the repository, forgotten backups or nested test directories.
        names.update("tests/" + p.name for p in tests.iterdir() if TEST_NAME.fullmatch(p.name))
    files = {}
    for name in sorted(names):
        path = safe_path(root, name)
        if not path.is_file():
            raise ReleaseError(f"缺少发布文件 {name}")
        data = path.read_bytes()
        if name.endswith(".png"):
            check_icon(name, data)
        else:
            check_text(name, data)
        files[name] = data
    version = json.loads(files["extension/manifest.json"]).get("version")
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]{1,5}(?:\.[0-9]{1,5}){0,3}", version):
        raise ReleaseError("manifest.json 版本号无效")
    return version, files


def archive(folder, files, names):
    # ZIP_STORED avoids zlib-version variability. ZipInfo never imports filesystem metadata.
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
        for name in sorted(names):
            entry = zipfile.ZipInfo(folder + "/" + name, STAMP)
            entry.create_system = 3
            mode = 0o755 if name in EXECUTABLES else 0o644
            entry.external_attr = (stat.S_IFREG | mode) << 16
            zf.writestr(entry, files[name])
    return buf.getvalue()


def artifacts(root):
    version, files = snapshot(root)
    package = f"GPT-Translate-{version}"
    source = package + "-source"
    outputs = {package + ".zip": archive(package, files, SHARED),
               source + ".zip": archive(source, files, files)}
    outputs["SHA256SUMS.txt"] = "".join(
        f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in outputs.items()
    ).encode("ascii")
    return outputs


def release(root, verify=False):
    outputs = artifacts(root)
    dist = safe_path(root, "dist")
    if not verify:
        dist.mkdir(exist_ok=True)
    for name, data in outputs.items():
        target = safe_path(dist, name)
        if verify:
            if not target.is_file() or target.read_bytes() != data:
                raise ReleaseError(f"dist/{name} 缺失或与当前源码不一致")
        else:
            with tempfile.TemporaryDirectory(dir=dist) as tmp:
                staged = Path(tmp) / name
                staged.write_bytes(data)
                staged.replace(target)
    return list(outputs)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true",
                        help="只读重建并逐字节核对两份归档和 SHA256SUMS.txt")
    args = parser.parse_args()
    try:
        names = release(ROOT, args.verify)
    except (OSError, ValueError) as error:
        sys.exit(f"发布检查失败　{error}")
    for name in names:
        print("已核验" if args.verify else "已生成", "dist/" + name)


if __name__ == "__main__":
    main()
