#!/usr/bin/python3 -I
"""Chrome native messaging host. One Codex process per Chrome port."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import threading
import shutil
import signal
import struct
import subprocess
import sys
import tempfile

ORIGIN = 'chrome-extension://iapnphgjddmloaljlkjnhodmobponcka/'
ROOT = Path(__file__).resolve().parent
# The installer launches Python with -I. Only add this trusted module directory.
sys.path.insert(0, str(ROOT))
from resident import Resident, ResidentError

WINDOWS = os.name == 'nt'
MAX_CHARS = 6000
MAX_FRAME = 80 * 1024
MEMORY_LIMIT = 512 * 1024 * 1024
MAX_TRANSLATIONS = 3
MODEL_GONE = '所选模型已不可用，请打开扩展弹窗重新选择。'
CANCELLED = '已取消翻译。'
REQUEST_ID = re.compile(r'[a-zA-Z0-9-]{8,64}')
CANDIDATES = (
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
    '/opt/homebrew/bin/codex', '/usr/local/bin/codex',
)
LOGIN_ERROR = '请先在本机用 ChatGPT 账号登录 Codex，再重试。'
INVALID = '请输入或选中中文、英文或中英混合的文字。'
# Match the selection filter in extension/content.js, including supplementary Han.
HAN = re.compile(r'[〇\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002fa1f\U00030000-\U0003347f]')
LATIN = re.compile(r'[A-Za-zＡ-Ｚａ-ｚ]')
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
    if request in ({'type': 'status'}, {'type': 'models'}):
        return None
    if (request.get('type') != 'translate' or 'text' not in request or
            set(request) - {'type', 'text', 'model', 'target', 'manual'}):
        raise UserError(INVALID)
    if 'manual' in request and request['manual'] is not True:
        raise UserError(INVALID)
    if 'model' in request and not valid_id(request['model']):
        raise UserError(INVALID)
    if 'target' in request and request['target'] not in ('en', 'zh'):
        raise UserError(INVALID)
    value = request['text']
    if not isinstance(value, str) or not value.strip() or '\0' in value:
        raise UserError(INVALID)
    try:
        if len(value.encode('utf-16-le')) > MAX_CHARS * 2:
            raise UserError('一次最多翻译 6,000 个字符，请缩短原文。')
    except UnicodeError:
        raise UserError(INVALID) from None
    return value.strip()


def target_for(text, requested=None, *, manual=False):
    """Only toolbar input and mixed selections allow an explicit target."""
    han, latin = HAN.search(text), LATIN.search(text)
    if not (han or latin):
        raise UserError(INVALID)
    if (han and latin) or (manual and requested is not None):
        return requested  # None leaves the mixed-language decision to Codex.
    if requested is not None:
        raise UserError(INVALID)
    return 'en' if han else 'zh'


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


def parse_result(out, expected=None):
    try:
        parsed = json.loads(out)
        if not isinstance(parsed, dict) or set(parsed) != {'target', 'translation', 'note'}:
            raise ValueError()
        if not all(isinstance(s, str) for s in parsed.values()):
            raise ValueError()
        target = parsed['target']
        if target not in ('zh', 'en') or (expected is not None and target != expected):
            raise ValueError()
        translation = parsed['translation'].strip()
        note = parsed['note'].strip()
        if not translation or len(translation) > 24000 or len(note) > 2000:
            raise ValueError()
        (translation + note).encode('utf-8')
        return {'ok': True, 'target': target, 'translation': translation, 'note': note}
    except (ValueError, RecursionError):
        raise UserError(FAILED) from None


def valid_id(model):
    return isinstance(model, str) and bool(re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,199}', model))


def model_choices(catalog):
    """Keep Codex's order and labels. Only visible catalog entries can be selected."""
    choices = {}
    default = None
    for row in catalog:
        if not isinstance(row, dict) or row.get('hidden'):
            continue
        model = row.get('model') or row.get('id')
        if not valid_id(model) or model in choices:
            continue
        label = row.get('displayName')
        if not isinstance(label, str) or not label.strip():
            label = model
        levels = [item.get('reasoningEffort') for item in row.get('supportedReasoningEfforts') or []
                  if isinstance(item, dict)]
        effort = 'low' if 'low' in levels else (row.get('defaultReasoningEffort') or 'low')
        choices[model] = (label, effort)
        if row.get('isDefault'):
            default = model
    if not choices:
        raise UserError('未获取到可用的 Codex 模型，请检查登录和网络后重试。')
    if 'gpt-6.1-terra' in choices:
        default = 'gpt-6.1-terra'
    return choices, default or next(iter(choices))


def check_login(path):
    with tempfile.TemporaryDirectory(prefix='gpt-translate-') as work:
        flags = subprocess.CREATE_NO_WINDOW if WINDOWS else 0
        result = subprocess.run([path, 'login', 'status'], cwd=work, env=environment(path),
                                stdin=subprocess.DEVNULL, capture_output=True, timeout=5,
                                creationflags=flags)
    if result.returncode or b'logged in using chatgpt' not in (result.stdout + result.stderr).lower():
        raise UserError(LOGIN_ERROR)


def memory_bytes(pid):
    """Sample server RSS at idle. A missing counter must not break translations."""
    if WINDOWS:
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [('cb', wintypes.DWORD), ('faults', wintypes.DWORD),
                        ('peak', ctypes.c_size_t), ('working', ctypes.c_size_t),
                        ('other', ctypes.c_size_t * 6)]
        kernel = ctypes.windll.kernel32
        kernel.OpenProcess.restype = wintypes.HANDLE
        handle = kernel.OpenProcess(0x1000 | 0x0010, False, pid)
        if not handle:
            return 0
        try:
            value = Counters()
            value.cb = ctypes.sizeof(value)
            if ctypes.windll.psapi.GetProcessMemoryInfo(
                    wintypes.HANDLE(handle), ctypes.byref(value), value.cb):
                return value.working
        finally:
            kernel.CloseHandle(wintypes.HANDLE(handle))
        return 0
    if sys.platform.startswith('linux'):
        pages = Path('/proc', str(pid), 'statm').read_text().split()
        return int(pages[1]) * os.sysconf('SC_PAGE_SIZE')
    out = subprocess.check_output(['/bin/ps', '-p', str(pid), '-o', 'rss='],
                                  stderr=subprocess.DEVNULL, timeout=3)
    return int(out) * 1024


class Service:
    def __init__(self):
        self.lock = threading.Lock()
        self.client = None
        self.busy = 0
        self.closed = threading.Event()

    def _discard(self):
        if self.client is not None:
            old, self.client = self.client, None
            old.close()

    def check_memory(self):
        with self.lock:
            if self.client and not self.busy:
                try:
                    if not self.client.alive() or memory_bytes(self.client.pid) > MEMORY_LIMIT:
                        self._discard()
                except (ValueError, OSError, IndexError, subprocess.SubprocessError):
                    pass

    def monitor(self):
        while not self.closed.wait(60):
            self.check_memory()

    def close(self):
        self.closed.set()
        with self.lock:
            self._discard()

    def handle(self, request, cancel):
        text = validate(request)
        target = None
        if text is not None:
            target = target_for(text, request.get('target'), manual=request.get('manual', False))
        path = codex_path()
        check_login(path)
        if request['type'] == 'status':
            return {'ok': True}
        with self.lock:
            if cancel.is_set() or self.closed.is_set():
                raise UserError(CANCELLED)
            if self.client is None or not self.client.alive():
                self._discard()
                self.client = Resident(path, environment(path), ROOT, DISABLED_FEATURES)
            client = self.client
            self.busy += 1
        try:
            choices, default = model_choices(client.catalog())
            if request['type'] == 'models':
                return {'ok': True, 'defaultModel': default,
                        'models': [{'id': key, 'displayName': val[0]} for key, val in choices.items()]}
            model = request.get('model', default)
            if model not in choices:
                raise UserError(MODEL_GONE)
            if cancel.is_set():
                raise UserError(CANCELLED)
            output = client.translate(text, model, choices[model][1], cancel, target)
            result = parse_result(output, target)
            return dict(result, model=model)
        finally:
            with self.lock:
                self.busy -= 1


class Port:
    """One reader, serialized writes, bounded workers. Cancellations never queue behind work."""
    def __init__(self, output):
        self.output = output
        self.writer = threading.Lock()
        self.state = threading.Lock()
        self.jobs = {}
        self.service = Service()
        self.pool = ThreadPoolExecutor(max_workers=MAX_TRANSLATIONS + 1)

    def reply(self, key, data):
        if key is not None:
            data['id'] = key
        with self.writer:
            self.output.write(encode_message(data))
            self.output.flush()

    def work(self, key, packet, cancel):
        try:
            result = self.service.handle(packet, cancel)
        except (UserError, ResidentError) as error:
            result = {'ok': False, 'error': str(error)}
        except subprocess.TimeoutExpired:
            result = {'ok': False, 'error': '等待 Codex 超时，请重试。'}
        except Exception:
            # Never copy process diagnostics, selection text or local paths into errors.
            result = {'ok': False, 'error': FAILED}
        finally:
            with self.state:
                self.jobs.pop(key, None)
        if not cancel.is_set() and not self.service.closed.is_set():
            self.reply(key, result)

    def dispatch(self, packet):
        # Version 1.1 uses one untagged request per port until Chrome reloads the extension.
        legacy = 'id' not in packet and (packet == {'type': 'status'} or
                                         (packet.get('type') == 'translate' and
                                          set(packet) == {'type', 'text'}))
        key = packet.pop('id', None)
        if not legacy and (not isinstance(key, str) or not REQUEST_ID.fullmatch(key)):
            self.reply(None, {'ok': False, 'error': INVALID})
            return
        with self.state:
            if packet == {'type': 'cancel'}:
                if key in self.jobs:
                    self.jobs[key][0].set()
                return
            translation = packet.get('type') == 'translate'
            if key in self.jobs:
                return  # A duplicate must not complete somebody else's pending request.
            count = sum(job[1] == translation for job in self.jobs.values())
            if count < (MAX_TRANSLATIONS if translation else 1):
                cancel = threading.Event()
                self.jobs[key] = (cancel, translation)
                self.pool.submit(self.work, key, packet, cancel)
                return
        self.reply(key, {'ok': False, 'error': '请求较多，请稍后重试。'})

    def serve(self, stream):
        threading.Thread(target=self.service.monitor, daemon=True).start()
        try:
            while True:
                # Do not retain the last selection while blocked waiting for a frame.
                self.dispatch(read_message(stream))
        except UserError as exc:
            self.reply(None, {'ok': False, 'error': str(exc)})
        finally:
            with self.state:
                for cancel, _ in self.jobs.values():
                    cancel.set()
            self.service.close()
            self.pool.shutdown(wait=True)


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
        Port(sys.stdout.buffer).serve(sys.stdin.buffer)
    except (Disconnected, BrokenPipeError):
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main())
