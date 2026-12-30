#!/usr/bin/env python3
"""Per-user installation and removal for desktop Google Chrome. No network downloads."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import sys
import tempfile

SRC = Path(__file__).resolve().parent.parent
NAME = 'com.gpttranslate.nativehost'
WIN = sys.platform == 'win32'
REG_KEY = r'Software\Google\Chrome\NativeMessagingHosts' + '\\' + NAME
LAUNCHER = 'host/launch.cmd' if WIN else 'host/launch'
FILES = (
    'host/instructions.txt', 'host/result.schema.json', 'host/translate.py', 'host/resident.py',
    'extension/background.js', 'extension/content.js', 'extension/manifest.json',
    'extension/popup.css', 'extension/popup.html', 'extension/popup.js',
) + tuple('extension/icons/icon%d.png' % s for s in (16, 32, 48, 128))
GENERATED = ('host/runtime.json', LAUNCHER)
RECEIPT = '.install.json'


def layout(platform, home, env):
    def base(key, default):
        value = Path(env.get(key) or default)
        return value if value.is_absolute() else default

    if platform == 'darwin':
        data = home / 'Library/Application Support'
        chrome = data / 'Google/Chrome'
    elif platform.startswith('linux'):
        data = base('XDG_DATA_HOME', home / '.local/share')
        chrome = base('CHROME_CONFIG_HOME', base('XDG_CONFIG_HOME', home / '.config')) / 'google-chrome'
    elif platform == 'win32':
        dest = base('LOCALAPPDATA', home / 'AppData/Local') / 'GPT-Translate'
        return dest, dest / (NAME + '.json')
    else:
        raise SystemExit('仅支持桌面版 macOS、Linux 和 Windows。')
    return data / 'GPT-Translate', chrome / 'NativeMessagingHosts' / (NAME + '.json')


DEST, REGISTRATION = layout(sys.platform, Path.home(), os.environ)


def data_json(data):
    return (json.dumps(data, indent=2, ensure_ascii=False) + '\n').encode('utf-8')


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def registration():
    key = load(SRC / 'extension/manifest.json')['key']
    fingerprint = digest(base64.b64decode(key, validate=True))[:32]
    identifier = ''.join(chr(97 + int(char, 16)) for char in fingerprint)
    origin = 'chrome-extension://%s/' % identifier
    if origin not in (SRC / 'host/translate.py').read_text(encoding='utf-8'):
        raise SystemExit('扩展 ID 与助手不一致。')
    return {'name': NAME, 'description': 'GPT Translate · Codex',
            'path': str(DEST / LAUNCHER), 'type': 'stdio', 'allowed_origins': [origin]}


def atomic_write(path, data, mode):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
    try:
        if not WIN:
            os.chmod(tmp.name, mode)
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def registry_path():
    if not WIN:
        return None
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, REG_KEY) as key:
            value, kind = winreg.QueryValueEx(key, '')
            if kind != winreg.REG_SZ or not value:
                raise SystemExit('同名注册表项格式异常，已停止。')
            return Path(value)
    except FileNotFoundError:
        return None


def register_windows(remove=False):
    if not WIN:
        return
    import winreg
    current = registry_path()
    if current and current != REGISTRATION:
        raise SystemExit('已有同名 Chrome 注册表项，保留原值。')
    if remove:
        if current:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, REG_KEY, 0,
                                winreg.KEY_READ | winreg.KEY_SET_VALUE) as key:
                winreg.DeleteValue(key, '')
                empty = winreg.QueryInfoKey(key)[:2] == (0, 0)
            if empty:
                winreg.DeleteKey(winreg.HKEY_CURRENT_USER, REG_KEY)
    else:
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, REG_KEY) as key:
            winreg.SetValueEx(key, '', 0, winreg.REG_SZ, str(REGISTRATION))


def guard():
    paths = [DEST, REGISTRATION, REGISTRATION.parent, DEST / 'host', DEST / 'extension',
             DEST / 'extension/icons', DEST / RECEIPT]
    paths.extend(DEST / rel for rel in FILES + GENERATED)
    if any(p.is_symlink() or getattr(p, 'is_junction', lambda: False)() for p in paths):
        raise SystemExit('安装位置包含符号链接或目录联接，已停止。')
    if REGISTRATION.exists() and load(REGISTRATION) != registration():
        raise SystemExit('同名注册文件属于其他安装，未修改。')
    if registry_path() not in (None, REGISTRATION):
        raise SystemExit('同名注册表项属于其他安装，未修改。')
    if DEST.exists() and any(DEST.iterdir()):
        manifest = DEST / 'extension/manifest.json'
        if not (DEST / RECEIPT).is_file() and not (
                manifest.is_file() and (DEST / 'host/translate.py').is_file()
                and load(manifest).get('key') == load(SRC / 'extension/manifest.json')['key']):
            raise SystemExit('安装目录存在其他文件，未修改。')


def locate_codex(explicit=None):
    if explicit:
        choices = [Path(explicit).expanduser()]
    else:
        found = shutil.which('codex.exe' if WIN else 'codex')
        choices = [Path(found)] if found else []
        if WIN:
            npm = shutil.which('codex.cmd')
            if npm:
                pkg = Path(npm).parent / 'node_modules/@openai/codex'
                choices += sorted(pkg.glob('node_modules/@openai/codex-win32-*/vendor/*/codex/codex.exe'))
                choices += sorted(pkg.glob('vendor/*/codex/codex.exe'))
        else:
            choices.extend(Path(p) for p in [
                '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
                '/Applications/ChatGPT.app/Contents/Resources/codex',
                '/Applications/Codex.app/Contents/Resources/codex',
                '/opt/homebrew/bin/codex', '/usr/local/bin/codex',
                str(Path.home() / '.local/bin/codex'),
            ])
    for path in choices:
        if (not WIN or path.name.lower() == 'codex.exe') and path.is_file() and os.access(path, os.X_OK):
            return str(path.absolute())
    raise SystemExit('未找到 Codex CLI。请安装并登录，或用 --codex 指定可执行文件的绝对路径。')


def launcher(python, script, windows):
    if any(c in python + script for c in '\r\n\0'):
        raise SystemExit('不支持路径中的换行符。')
    if windows:
        if '"' in python + script:
            raise SystemExit('Windows 路径包含不支持的字符。')
        # Chrome passes the extension origin as the first argument. Never pass page text in argv.
        exe = python.replace('%', '%%')
        return ('@echo off\r\nsetlocal DisableDelayedExpansion\r\nchcp 65001 >nul\r\n'
                f'"{exe}" -I -B "%~dp0translate.py" "%~1"\r\n').encode('utf-8')
    return ('#!/bin/sh\nexec ' + shlex.quote(python) + ' -I -B ' +
            shlex.quote(script) + ' "$@"\n').encode('utf-8')


def install(codex=None):
    guard()
    reg = registration()
    binary = locate_codex(codex)
    node = ''
    if not WIN:
        with open(binary, 'rb') as stream:
            header = stream.readline(256)
        if header.startswith(b'#!') and b'node' in header:
            node = shutil.which('node')
            if not node:
                raise SystemExit('此 Codex CLI 需要 Node.js，请安装后再试。')
            node = str(Path(node).absolute())
    runtime = {'codex': binary, 'node': node}
    files = {rel: (SRC / rel).read_bytes() for rel in FILES}
    files['host/runtime.json'] = data_json(runtime)
    files[LAUNCHER] = launcher(sys.executable, str(DEST / 'host/translate.py'), WIN)
    receipt = {'version': load(SRC / 'extension/manifest.json')['version'],
               'files': {name: digest(data) for name, data in files.items()}}
    files[RECEIPT] = data_json(receipt)
    # Keep the previous installation usable if writing or registering fails.
    updates = [(DEST / name, data, 0o700 if name == LAUNCHER else 0o600)
               for name, data in files.items()]
    updates.append((REGISTRATION, data_json(reg), 0o600))
    previous = []
    try:
        for path, data, mode in updates:
            if path.exists():
                old = (path.read_bytes(), path.stat().st_mode & 0o777)
            else:
                old = None
            atomic_write(path, data, mode)
            previous.append((path, old))
        register_windows()
    except (SystemExit, Exception):
        for path, old in reversed(previous):
            if old is None:
                path.unlink(missing_ok=True)
            else:
                atomic_write(path, *old)
        raise
    print('已安装当前用户的本机助手。请在 Chrome 加载或重新加载以下扩展目录：')
    print(DEST / 'extension')


def remove():
    guard()
    receipt = DEST / RECEIPT
    if not receipt.exists():
        if not REGISTRATION.exists() and not registry_path():
            print('当前用户未安装此版本。')
            return
        raise SystemExit('找不到安装清单，未移除文件。')
    checksums = load(receipt)['files']
    register_windows(remove=True)
    REGISTRATION.unlink(missing_ok=True)
    # Only touch known files whose content still matches our installation.
    for rel in FILES + GENERATED:
        path = DEST / rel
        if path.is_file() and digest(path.read_bytes()) == checksums.get(rel):
            path.unlink()
    receipt.unlink()
    for path in [DEST / 'extension/icons', DEST / 'extension', DEST / 'host', DEST]:
        try:
            path.rmdir()
        except OSError:
            pass
    print('已注销本机助手，保留有改动的文件。请在 Chrome 移除扩展。')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='GPT 划词翻译 · Google Chrome')
    options = parser.add_mutually_exclusive_group()
    options.add_argument('--codex', metavar='PATH', help='手动指定 Codex CLI 路径')
    options.add_argument('--remove', action='store_true', help='移除本用户安装')
    options.add_argument('--path', action='store_true', help='仅打印 Chrome 要加载的目录')
    args = parser.parse_args()
    if args.remove:
        remove()
    elif args.path:
        print(DEST / 'extension')
    else:
        install(args.codex)
