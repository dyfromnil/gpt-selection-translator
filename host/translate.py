#!/usr/bin/python3 -I
"""Chrome native messaging host. One request per port. No web server or history."""
from concurrent.futures import ThreadPoolExecutor, wait
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import time

ORIGIN = 'chrome-extension://iapnphgjddmloaljlkjnhodmobponcka/'
ROOT = Path(__file__).resolve().parent
WINDOWS = os.name == 'nt'
MAX_CHARS = 6000
MAX_FRAME = 80 * 1024
TIMEOUT = 90
CANDIDATES = (
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
    '/opt/homebrew/bin/codex', '/usr/local/bin/codex',
)
LOGIN_ERROR = '请先在本机用 ChatGPT 账号登录 Codex，再重试。'
INVALID = '请重新选择要翻译的英文。'
FAILED = '暂时没有收到译文，请稍后再试。'
BAD_RUNTIME = '本机程序路径无效或已变更，请重新运行安装程序。'
DISABLED_FEATURES = (
    'shell_tool', 'shell_snapshot', 'apps', 'plugins', 'hooks', 'browser_use',
    'computer_use', 'view_image', 'image_generation', 'js_repl', 'goals',
)


class UserError(Exception):
    """Only controlled messages can be shown on a web page."""


class Disconnected(Exception):
    pass


def read_exact(stream, size):
    buf = bytearray()
    while len(buf) < size:
        data = stream.read(size - len(buf))
        if not data:
            raise Disconnected
        buf.extend(data)
    return buf


def read_message(stream):
    size, = struct.unpack('=I', read_exact(stream, 4))
    if not 0 < size <= MAX_FRAME:
        raise UserError(INVALID)
    try:
        request = json.loads(read_exact(stream, size).decode('utf-8'))
    except (ValueError, RecursionError):
        raise UserError(INVALID) from None
    if not isinstance(request, dict):
        raise UserError(INVALID)
    return request


def encode_message(data):
    body = json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return struct.pack('=I', len(body)) + body


def validate(request):
    if request == {'type': 'status'}:
        return None
    if request.get('type') != 'translate' or set(request) != {'type', 'text'}:
        raise UserError(INVALID)
    value = request['text']
    if not isinstance(value, str) or not value.strip() or '\0' in value:
        raise UserError(INVALID)
    try:
        if len(value.encode('utf-16-le')) > MAX_CHARS * 2:
            raise UserError('一次最多翻译 6,000 个字符，请缩短选区。')
    except UnicodeError:
        raise UserError(INVALID) from None
    return value.strip()


def executable(path, name):
    if not isinstance(path, str) or '\0' in path or not Path(path).is_absolute():
        return False
    if os.pathsep in os.path.dirname(path):
        return False
    if WINDOWS and Path(path).name.lower() != name + '.exe':
        return False  # Never run a batch shim, even if it appears first on PATH.
    return os.path.isfile(path) and os.access(path, os.X_OK)


def runtime():
    """Honor the installer's pinned executables, or discover them for a source checkout."""
    try:
        config = json.loads((ROOT / 'runtime.json').read_text(encoding='utf-8'))
    except FileNotFoundError:
        return None
    except (OSError, ValueError, RecursionError):
        raise UserError(BAD_RUNTIME) from None
    if not isinstance(config, dict):
        raise UserError(BAD_RUNTIME)
    codex = config.get('codex')
    node = config.get('node', '')
    if not executable(codex, 'codex') or (node != '' and not executable(node, 'node')):
        raise UserError(BAD_RUNTIME)
    return codex, node


def codex_path():
    configured = runtime()
    if configured:
        return configured[0]
    found = shutil.which('codex.exe' if WINDOWS else 'codex')
    for path in (found,) + CANDIDATES:
        if executable(path, 'codex'):
            return path
    raise UserError('没有找到本机 Codex，请安装 Codex CLI 并重新运行安装程序。')


def environment(path=None):
    # Drop inherited API keys, provider URLs, proxy hooks and shell customizations.
    env = {'HOME': str(Path.home()), 'LANG': 'en_US.UTF-8'}
    configured = runtime()
    if configured:
        path, node = configured
    else:
        if path is None:
            found = shutil.which('codex.exe' if WINDOWS else 'codex')
            path = found if executable(found, 'codex') else None
        node = None if WINDOWS else shutil.which('node')
        if not executable(node, 'node'):
            node = None
    dirs = [os.path.dirname(p) for p in (node, path) if p]
    if WINDOWS:
        for name in ('SYSTEMROOT', 'WINDIR', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
                     'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'PROGRAMDATA', 'PROGRAMFILES'):
            if name in os.environ:
                env[name] = os.environ[name]
        root = env.get('SYSTEMROOT', r'C:\Windows')
        dirs.extend((os.path.join(root, 'System32'), root))
    else:
        dirs.extend(('/usr/bin', '/bin', '/usr/sbin', '/sbin', '/opt/homebrew/bin', '/usr/local/bin'))
    env['PATH'] = os.pathsep.join(dict.fromkeys(dirs))
    return env


def command(path):
    args = [path, 'exec', '--ephemeral', '--ignore-user-config',
            '--no-subagents', '--no-read-memories', '--skip-git-repo-check',
            '--sandbox', 'read-only', '--web-search', 'disabled', '--effort', 'low',
            '-c', 'project_doc_max_bytes=0', '-c', 'approval_policy="never"',
            '-c', 'forced_login_method="chatgpt"',
            '-c', 'model_instructions_file=' + json.dumps(str(ROOT / 'instructions.txt'), ensure_ascii=False),
            '--output-schema', str(ROOT / 'result.schema.json'), '--color', 'never']
    for feature in DISABLED_FEATURES:
        args.extend(['--disable', feature])
    return args + ['-']


def stop_child(process):
    if process.poll() is not None:
        return
    if WINDOWS:
        process.kill()
        process.wait()
        return
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=0.4)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        process.wait()
    except ProcessLookupError:
        pass


def port_closed(port):
    # The browser sends exactly one frame. Any additional input or EOF ends this job.
    if not WINDOWS:
        return bool(select.select([port], [], [], 0)[0])
    # Windows select() only accepts sockets. Peek into Chrome's anonymous pipe.
    import ctypes
    import msvcrt
    from ctypes import wintypes
    handle = wintypes.HANDLE(msvcrt.get_osfhandle(port))
    available = wintypes.DWORD()
    ok = ctypes.windll.kernel32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(available), None)
    return not ok or bool(available.value)


def run(args, cwd, timeout, payload=b'', port=None):
    if port is not None and port_closed(port):
        raise Disconnected
    options = ({'creationflags': subprocess.CREATE_NO_WINDOW} if WINDOWS
               else {'start_new_session': True})
    with subprocess.Popen(args, cwd=cwd, env=environment(args[0]), stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, **options) as process, \
            ThreadPoolExecutor(max_workers=1) as worker:
        deadline = time.monotonic() + timeout
        try:
            # Windows can block on writing a long selection. Keep the cancellation
            # loop independent of all three child pipes and communicate only once.
            io = worker.submit(process.communicate, payload)
            while not io.done():
                if port is not None and port_closed(port):
                    raise Disconnected
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise UserError('等待 Codex 超时，请检查网络或缩短选区后重试。')
                wait([io], timeout=min(0.2, remaining))
            out, err = io.result()
            return process.returncode, out.decode('utf-8', 'replace'), err.decode('utf-8', 'replace')
        finally:
            stop_child(process)


def failure_message(diagnostics):
    # Never expose CLI diagnostics, local paths or auth details to the page.
    msg = diagnostics.lower()
    if re.search(r'rate.limit|usage.limit|quota|credits|\b429\b', msg):
        return 'Codex 暂时没有可用额度，请稍后重试或查看账号用量。'
    if re.search(r'unauthorized|authentication|not logged|log in again|\b401\b', msg):
        return LOGIN_ERROR
    if re.search(r'connection|network|timed out|dns|unreachable|stream disconnected', msg):
        return '暂时连不上 Codex，请检查网络后重试。'
    if re.search(r'unknown feature|unexpected argument|invalid value|error loading config|'
                 r'unrecognized (?:option|argument)|unknown (?:option|flag|argument)', msg):
        return '当前 Codex 版本或设置不兼容，请更新 Codex CLI 并重新运行安装程序。'
    return FAILED


def parse_result(out):
    try:
        parsed = json.loads(out)
        if not isinstance(parsed, dict) or set(parsed) != {'translation', 'note'}:
            raise ValueError()
        if not all(isinstance(s, str) for s in parsed.values()):
            raise ValueError()
        translation = parsed['translation'].strip()
        note = parsed['note'].strip()
        if not translation or len(translation) > 24000 or len(note) > 2000:
            raise ValueError()
        (translation + note).encode('utf-8')
        return {'ok': True, 'translation': translation, 'note': note}
    except (ValueError, RecursionError):
        raise UserError(FAILED) from None


def handle(request, port=None):
    text = validate(request)
    path = codex_path()
    with tempfile.TemporaryDirectory(prefix='gpt-translate-') as work:
        code, out, err = run([path, 'login', 'status'], work, 5, port=port)
        if code or 'logged in using chatgpt' not in (out + err).lower():
            raise UserError(LOGIN_ERROR)
        if text is None:
            return {'ok': True}
        # The selection is JSON data on stdin. Never splice it into argv or shell code.
        payload = json.dumps({'text': text}, ensure_ascii=False).encode('utf-8')
        code, out, err = run(command(path), work, TIMEOUT, payload, port)
        if code:
            raise UserError(failure_message(err))
        return parse_result(out)


def disconnect(*_):
    raise Disconnected


def main():
    if len(sys.argv) < 2 or sys.argv[1] != ORIGIN:
        return 1
    if WINDOWS:
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    signal.signal(signal.SIGTERM, disconnect)
    if hasattr(signal, 'SIGHUP'):
        signal.signal(signal.SIGHUP, disconnect)
    try:
        try:
            request = read_message(sys.stdin.buffer)
            result = handle(request, sys.stdin.fileno())
        except UserError as exc:
            result = {'ok': False, 'error': str(exc)}
        except (OSError, subprocess.SubprocessError):
            result = {'ok': False, 'error': '本机无法启动 Codex，请检查安装后重试。'}
        sys.stdout.buffer.write(encode_message(result))
        sys.stdout.buffer.flush()
    except (Disconnected, BrokenPipeError):
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main())
