"""One private Codex app-server per native messaging host, over stdio only."""
from contextlib import suppress
import itertools
import json
import os
import queue
import re
import subprocess
import tempfile
import threading
import time


class ResidentError(Exception):
    """Only controlled messages are safe to relay to an extension."""


OFFLINE = '本机 Codex 连接已中断，请重试。'
INCOMPATIBLE = '当前 Codex 无法提供隔离翻译，请更新 Codex CLI 后重试。'
FAILED = '暂时没有收到译文，请稍后再试。'
TIMEOUT = '等待 Codex 超时，请检查网络或缩短选区后重试。'
CANCELLED = '已取消翻译。'
TURN_SECONDS = 90
CLEANUP_SECONDS = 2
MAX_LINE = 4 * 1024 * 1024
EVENTS = {'item/completed', 'turn/completed', 'error', 'model/rerouted', 'thread/closed'}
TARGET_INSTRUCTIONS = {
    None: '本次任务自动判断目标语言。',
    'en': '本次任务指定译成英文，target 填 en。',
    'zh': '本次任务指定译成简体中文，target 填 zh。',
}


def _failure(error):
    # Server diagnostics can include prompts, local paths or account information.
    message = str(error.get('message', '') if isinstance(error, dict) else '').lower()
    if re.search(r'rate.limit|usage.limit|quota|credits|\b429\b', message):
        return 'Codex 暂时没有可用额度，请稍后重试或查看账号用量。'
    if re.search(r'unauthorized|authentication|not logged|log in again|\b401\b', message):
        return '请先在本机用 ChatGPT 账号登录 Codex，再重试。'
    if re.search(r'connection|network|timed out|dns|unreachable|stream disconnected', message):
        return '暂时连不上 Codex，请检查网络后重试。'
    if 'model' in message:
        return '当前模型不可用，请在扩展弹窗刷新模型列表并重新选择。'
    return FAILED


def command(path, directory, disabled):
    args = [path, 'app-server', '--stdio', '--forced-login-method', 'chatgpt',
            '--log-dir', directory]
    for feature in (*disabled, 'memories', 'multi_agent', 'multi_agent_v2'):
        args.extend(['--disable', feature])
    for option in (
        'thread_unload_delay_secs=1', 'project_doc_max_bytes=0', 'approval_policy="never"',
        'sandbox_mode="read-only"', 'web_search="disabled"', 'model_provider="openai"',
        'memories.use_memories=false', 'memories.generate_memories=false',
        'history.persistence="none"', 'otel.exporter="none"', 'otel.metrics_exporter="none"',
        'otel.trace_exporter="none"',
    ):
        args.extend(['-c', option])
    return args


class Resident:
    def __init__(self, path, env, root, disabled):
        self._instructions = (root / 'instructions.txt').read_text(encoding='utf-8').strip()
        self._schema = json.loads((root / 'result.schema.json').read_text(encoding='utf-8'))
        self._lock = threading.Lock()
        self._closed = threading.Event()
        self._counter = itertools.count(1)
        self._pending = {}  # RPC id -> one reply
        self._events = {}   # temporary thread id -> only events needed by its turn
        self._out = queue.Queue(maxsize=32)
        self._work = tempfile.TemporaryDirectory(prefix='gpt-translate-')
        options = {'creationflags': subprocess.CREATE_NO_WINDOW} if os.name == 'nt' else {}
        try:
            self._process = subprocess.Popen(
                command(path, self._work.name, disabled), env=env, cwd=self._work.name,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                **options)
        except OSError:
            self._work.cleanup()
            raise ResidentError('无法启动本机 Codex，请检查安装路径。') from None
        self.pid = self._process.pid
        self._reader = threading.Thread(target=self._read, daemon=True)
        self._writer = threading.Thread(target=self._write, daemon=True)
        self._reader.start()
        self._writer.start()
        try:
            self._rpc('initialize', {
                'clientInfo': {'name': 'gpt_selection_translator', 'version': '1.0'},
                'capabilities': {'experimentalApi': True, 'explicitGatewayOauth': True},
            }, time.monotonic() + 12)
            self._send({'method': 'initialized', 'params': {}})
        except ResidentError:
            self.close()
            raise ResidentError(INCOMPATIBLE) from None

    def alive(self):
        return not self._closed.is_set() and self._process.poll() is None

    def close(self):
        self._closed.set()
        with suppress(queue.Full):
            self._out.put_nowait(None)
        try:
            self._process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self._process.kill()
            self._process.wait()
        self._writer.join(timeout=1)
        self._reader.join(timeout=1)
        with suppress(OSError):
            self._work.cleanup()

    def _send(self, message):
        if not self.alive():
            raise ResidentError(OFFLINE)
        try:
            self._out.put_nowait(json.dumps(message, ensure_ascii=False).encode('utf-8') + b'\n')
        except queue.Full:
            self._closed.set()
            raise ResidentError(OFFLINE) from None

    def _write(self):
        # A stalled CLI must not block cancellation, deadlines or native host shutdown.
        try:
            with self._process.stdin as stream:
                while not self._closed.is_set():
                    try:
                        packet = self._out.get(timeout=0.5)
                    except queue.Empty:
                        continue
                    if packet is None:
                        break
                    stream.write(packet)
                    stream.flush()
                    del packet
        except OSError:
            pass
        finally:
            self._closed.set()

    def _read(self):
        try:
            with self._process.stdout as stream:
                while not self._closed.is_set():
                    line = stream.readline(MAX_LINE + 1)
                    if not line or len(line) > MAX_LINE:
                        break
                    self._dispatch(json.loads(line))
                    del line
        except (OSError, TypeError, ValueError, RecursionError, ResidentError, queue.Full):
            pass
        finally:
            self._closed.set()

    def _dispatch(self, message):
        if not isinstance(message, dict):
            raise ValueError()
        method = message.get('method')
        if 'id' in message and method:
            # No client-side tools, approvals or OAuth callbacks.
            self._send({'id': message['id'], 'error': {'code': -32601, 'message': 'Unsupported'}})
            return
        with self._lock:
            if 'id' in message:
                recipient = self._pending.get(message['id'])
            elif method in EVENTS and isinstance(message.get('params'), dict):
                recipient = self._events.get(message['params'].get('threadId'))
            else:
                return
            if recipient is not None:
                recipient.put_nowait(message)

    def _wait(self, inbox, deadline, cancel=None):
        while self.alive():
            if cancel is not None and cancel.is_set():
                raise ResidentError(CANCELLED)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ResidentError(TIMEOUT)
            try:
                return inbox.get(timeout=min(remaining, 0.1))
            except queue.Empty:
                pass
        raise ResidentError(OFFLINE)

    def _rpc(self, method, params, deadline):
        inbox = queue.Queue(maxsize=1)
        with self._lock:
            number = next(self._counter)
            self._pending[number] = inbox
        try:
            self._send({'id': number, 'method': method, 'params': params})
            try:
                response = self._wait(inbox, deadline)
            except ResidentError:
                # Late cleanup replies can be dropped by id. Do not tear down
                # unrelated turns if a single interrupt or unsubscribe stalls.
                if method not in ('turn/interrupt', 'thread/unsubscribe'):
                    self._closed.set()
                raise
            if 'error' in response:
                raise ResidentError(_failure(response['error']))
            if not isinstance(response.get('result'), dict):
                raise ResidentError(INCOMPATIBLE)
            return response['result']
        finally:
            with self._lock:
                self._pending.pop(number, None)

    def catalog(self):
        models = []
        params = {'includeHidden': False, 'modelProvider': 'openai', 'limit': 100}
        deadline = time.monotonic() + 15
        seen = set()
        while len(seen) < 32:
            page = self._rpc('model/list', params, deadline)
            if not isinstance(page.get('data'), list):
                raise ResidentError(INCOMPATIBLE)
            models.extend(m for m in page['data'] if isinstance(m, dict) and not m.get('hidden'))
            cursor = page.get('nextCursor')
            if not cursor:
                return models
            if not isinstance(cursor, str) or cursor in seen:
                break
            seen.add(cursor)
            params['cursor'] = cursor
        raise ResidentError('未能读取完整的 Codex 模型列表，请重试。')

    def translate(self, text, model, effort, cancel, target=None):
        if cancel.is_set():
            raise ResidentError(CANCELLED)
        # Only trusted constants enter instructions. Selection text stays in turn/start.
        instructions = self._instructions + '\n' + TARGET_INSTRUCTIONS[target]
        schema = self._schema
        if target is not None:
            # Constrain explicit directions without changing other in-flight requests.
            props = schema['properties']
            language = dict(props['target'], enum=[target])
            schema = dict(schema, properties=dict(props, target=language))
        deadline = time.monotonic() + TURN_SECONDS
        info = self._rpc('thread/start', {
            'ephemeral': True, 'isolatedDynamicTools': True, 'dynamicTools': [],
            'approvalPolicy': 'never', 'sandbox': 'read-only', 'environments': [],
            'model': model, 'modelProvider': 'openai', 'allowProviderModelFallback': False,
            'cwd': self._work.name, 'baseInstructions': instructions,
            'developerInstructions': '', 'serviceTier': 'default',
            'config': {'model_reasoning_effort': effort, 'web_search': 'disabled',
                       'project_doc_max_bytes': 0},
        }, min(deadline, time.monotonic() + 12))
        thread = info.get('thread')
        tid = thread.get('id') if isinstance(thread, dict) else None
        if not isinstance(tid, str) or not tid:
            raise ResidentError(INCOMPATIBLE)
        inbox = queue.Queue(maxsize=32)
        with self._lock:
            if tid in self._events:
                raise ResidentError(INCOMPATIBLE)
            self._events[tid] = inbox
        try:
            # Fail closed BEFORE giving the server any selected webpage text.
            sandbox = info.get('sandbox')
            if not (info.get('isolatedDynamicTools') is True and thread.get('ephemeral') is True
                    and not thread.get('turns') and info.get('modelProvider') == 'openai'
                    and info.get('model') == model and info.get('approvalPolicy') == 'never'
                    and isinstance(sandbox, dict) and sandbox.get('type') == 'readOnly'
                    and not sandbox.get('networkAccess') and info.get('reasoningEffort') == effort
                    and info.get('serviceTier') in (None, 'default', 'standard')):
                raise ResidentError(INCOMPATIBLE)
            if cancel.is_set():
                raise ResidentError(CANCELLED)
            result = self._rpc('turn/start', {
                'threadId': tid, 'effort': effort, 'approvalPolicy': 'never',
                'input': [{'type': 'text', 'text': json.dumps({'text': text}, ensure_ascii=False),
                           'text_elements': []}],
                'outputSchema': schema,
            }, min(deadline, time.monotonic() + 12))
            turn = result.get('turn')
            turn_id = turn.get('id') if isinstance(turn, dict) else None
            if not isinstance(turn_id, str) or not turn_id:
                raise ResidentError(INCOMPATIBLE)
            try:
                return self._answer(inbox, turn_id, cancel, deadline)
            except ResidentError:
                with suppress(ResidentError):
                    self._rpc('turn/interrupt', {'threadId': tid, 'turnId': turn_id},
                              time.monotonic() + CLEANUP_SECONDS)
                raise
        finally:
            with self._lock:
                self._events.pop(tid, None)
            with suppress(ResidentError):
                self._rpc('thread/unsubscribe', {'threadId': tid}, time.monotonic() + CLEANUP_SECONDS)

    def _answer(self, inbox, turn_id, cancel, deadline):
        answer = None
        while True:
            event = self._wait(inbox, deadline, cancel)
            method, params = event['method'], event['params']
            if method == 'thread/closed':
                raise ResidentError(OFFLINE)
            if method == 'turn/completed':
                turn = params.get('turn')
                if not isinstance(turn, dict) or turn.get('id') != turn_id:
                    raise ResidentError(FAILED)
                if turn.get('status') != 'completed' or not answer:
                    raise ResidentError(_failure(turn.get('error')))
                return answer
            if params.get('turnId') != turn_id:
                raise ResidentError(FAILED)
            if method == 'model/rerouted':
                raise ResidentError('所选模型不可用，请在扩展弹窗重新选择。')
            if method == 'error' and not params.get('willRetry'):
                raise ResidentError(_failure(params.get('error')))
            if method == 'item/completed':
                item = params.get('item')
                if not isinstance(item, dict):
                    raise ResidentError(FAILED)
                if item.get('type') == 'agentMessage':
                    answer = item.get('text')
                    if not isinstance(answer, str):
                        raise ResidentError(FAILED)
                elif item.get('type') not in ('userMessage', 'reasoning', 'contextCompaction'):
                    raise ResidentError(INCOMPATIBLE)
