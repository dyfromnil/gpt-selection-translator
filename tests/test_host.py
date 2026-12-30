import io
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE / 'host'))
sys.path.insert(0, str(BASE / 'tools'))
import translate as host
import install


class Protocol(unittest.TestCase):
    def test_frame(self):
        packet = {'type': 'translate', 'text': 'Hello 朋友 👋'}
        self.assertEqual(host.read_message(io.BytesIO(host.encode_message(packet))), packet)

    def test_invalid_frames(self):
        for packet in (struct.pack('=I', 1) + b'!', struct.pack('=I', 0),
                       struct.pack('=I', 90000), host.encode_message([])):
            with self.assertRaises(host.UserError):
                host.read_message(io.BytesIO(packet))
        with self.assertRaises(host.Disconnected):
            host.read_message(io.BytesIO(b'\x01\x00'))

    def test_validation(self):
        for packet in ({'type': 'status', 'extra': True}, {'type': 'test'},
                       {'type':'translate','text':'   '},{'type':'translate','text': 7},
                       {'type':'translate','text':'test','cmd':'foo'},
                       {'type':'translate','text':'🌟'*3001}, {'type':'translate','text':'\ud800'}):
            with self.assertRaises(host.UserError):
                host.validate(packet)
        self.assertEqual(host.validate({'type':'translate','text':'x'*6000}), 'x'*6000)

    def test_origin(self):
        self.assertEqual(install.registration()['allowed_origins'], [host.ORIGIN])
        result = subprocess.run([sys.executable, '-I', str(BASE / 'host/translate.py'),
                                 'chrome-extension://wrong/'],
                                input=host.encode_message({'type': 'invalid'}), capture_output=True,
                                timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')

    def test_binary_stdio(self):
        # A 26-byte frame starts with Ctrl-Z on Windows, a text-mode EOF marker.
        packet = host.encode_message({'x': 'a' * 18})
        self.assertEqual(len(packet) - 4, 26)
        result = subprocess.run([sys.executable, '-I', str(BASE / 'host/translate.py'),
                                 host.ORIGIN, '--parent-window=0'],
                                input=packet, capture_output=True, check=True, timeout=10)
        self.assertEqual(result.stdout, host.encode_message({'ok': False, 'error': host.INVALID}))

    def test_direction(self):
        for text in ('你好', '週五見！', '2026 年', '𠮷', '〇', '\u3400', '\U00030000'):
            self.assertEqual(host.target_for(text), 'en')
        for text in ('Hello', 'Ｈｅｌｌｏ！', 'A ☕'):
            self.assertEqual(host.target_for(text), 'zh')
        for text in ('Fix the 错误', '请打开 GitHub Desktop。', '𠮷Ａ'):
            self.assertIsNone(host.target_for(text))
            for language in ('en', 'zh'):
                self.assertEqual(host.target_for(text, language), language)
        for value in ('auto', 'en\n', None, [], False, {}, 'ru'):
            with self.assertRaises(host.UserError):
                host.validate({'type': 'translate', 'text': 'Hi 朋友', 'target': value})
        for text, override in [('123', None), ('✨！？', None), ('测试', 'zh'), ('test', 'en')]:
            with self.assertRaises(host.UserError):
                host.target_for(text, override)

    def test_toolbar_flag_is_strict(self):
        packet = {'type': 'translate', 'text': 'Hello'}
        for value in (False, None, 0, 1, 'true', [], {}):
            with self.assertRaises(host.UserError):
                host.validate(dict(packet, manual=value))
        for invalid in ({'type': 'status'}, {'type': 'models'}, {'type': 'cancel'},
                        dict(packet, target='auto'), dict(packet, extra=True)):
            with self.assertRaises(host.UserError):
                host.validate(dict(invalid, manual=True))

    def test_reply(self):
        for out in ('', '{}', '[]', '{"target":"zh","translation":"","note":"foo"}', 'not json',
                    '{"translation":"Hi","note":""}', '{"target":"en","translation":"Hi","note":false}',
                    '{"target":"auto","translation":"Hi","note":""}'):
            with self.assertRaises(host.UserError):
                host.parse_result(out)
        out = '{"target":"en","translation":"Hello!","note":""}'
        self.assertEqual(host.parse_result(out)['target'], 'en')
        with self.assertRaises(host.UserError):
            host.parse_result(out, 'zh')

    def test_credentials(self):
        for key in ('OPENAI_API_KEY', 'CODEX_API_KEY'):
            self.assertNotIn(key, host.environment())
        api = subprocess.CompletedProcess([], 0, b'', b'Logged in using API key')
        with patch.object(host, 'codex_path', return_value='/local/codex'), \
                patch.object(host.subprocess, 'run', return_value=api), \
                patch.object(host, 'Resident') as start:
            with self.assertRaisesRegex(host.UserError, 'ChatGPT'):
                host.Service().handle({'type':'translate','text':'hello'}, threading.Event())
            start.assert_not_called()

    def test_model_validation(self):
        for invalid in [None, [], 'bad model', '--flag', 'name\n', 'x'*201]:
            with self.assertRaises(host.UserError):
                host.validate({'type':'translate','text':'hello','model':invalid})
        for bogus in [{'type':'models','path':'elsewhere'}, {'type':'translate','text':'x','tools':[]}]:
            with self.assertRaises(host.UserError):
                host.validate(bogus)
        choices, default = host.model_choices([
            {'model':'a','displayName':'A'}, {'model':'b','isDefault':True},
            {'model':'a','displayName':'duplicate'}, {'model':'d','hidden':True}])
        self.assertEqual(list(choices), ['a','b'])
        self.assertEqual(default, 'b')
        self.assertEqual(choices['a'], ('A','low'))
        with self.assertRaises(host.UserError):
            host.model_choices([{'model':'a','hidden':True}])


class HostService(unittest.TestCase):
    def setUp(self):
        for mocked in (patch.object(host,'codex_path',return_value='/cli/codex'),
                       patch.object(host,'check_login'),patch.object(host,'environment',return_value={})):
            mocked.start()
            self.addCleanup(mocked.stop)
        stub = patch.object(host,'Resident')
        self.factory = stub.start()
        self.addCleanup(stub.stop)
        self.client = self.factory.return_value
        self.client.alive.return_value = True
        self.client.catalog.return_value = [
            {'model':'example','isDefault':True,'displayName':'Official Name',
             'supportedReasoningEfforts':[{'reasoningEffort':'medium'}],
             'defaultReasoningEffort':'medium'},
            {'model':'gpt-6.1-terra','displayName':'Second'}]
        self.client.translate.return_value = '{"target":"zh","translation":"测试","note":""}'
        self.service = host.Service()
        self.addCleanup(self.service.close)
        self.cancel = threading.Event()

    def test_reuse_across_models_and_reject_stale(self):
        self.assertTrue(self.service.handle({'type':'status'},self.cancel)['ok'])
        self.factory.assert_not_called()
        menu = self.service.handle({'type':'models'},self.cancel)
        self.assertEqual(menu['models'][0],{'id':'example','displayName':'Official Name'})
        self.assertEqual(menu['defaultModel'],'gpt-6.1-terra')
        packet = {'type':'translate','text':'example'}
        self.service.handle(packet,self.cancel)
        self.client.translate.assert_called_once_with('example','gpt-6.1-terra','low',self.cancel,'zh')
        self.service.handle(dict(packet,model='example'),self.cancel)
        self.client.translate.assert_called_with('example','example','medium',self.cancel,'zh')
        self.client.catalog.return_value = self.client.catalog.return_value[1:]
        with self.assertRaisesRegex(host.UserError,'重新选择'):
            self.service.handle(dict(packet,model='example'),self.cancel)
        self.assertEqual(self.client.translate.call_count,2)
        self.assertEqual(self.factory.call_count,1)

    def test_both_directions_and_mixed_text_use_one_turn_each(self):
        for text, override, expected, actual in [
            ('你好。', None, 'en', 'en'),
            ('Hello.', None, 'zh', 'zh'),
            ('请给 Alex 打电话。', None, None, 'en'),
            ('Please call 小张.', None, None, 'zh'),
            ('Please call 小张.', 'en', 'en', 'en'),
            ('请给 Alex 打电话。', 'zh', 'zh', 'zh'),
        ]:
            packet = {'type': 'translate', 'text': text, 'model': 'example'}
            if override:
                packet['target'] = override
            self.client.translate.reset_mock()
            self.client.translate.return_value = json.dumps({
                'target': actual, 'translation': 'Test' if actual == 'en' else '测试', 'note': ''})
            answer = self.service.handle(packet, self.cancel)
            self.client.translate.assert_called_once_with(text, 'example', 'medium', self.cancel, expected)
            self.assertEqual(answer['target'], actual)
        self.factory.assert_called_once()

    def test_toolbar_directions_do_not_change_selection_rules(self):
        for text, automatic in [('你好', 'en'), ('週五見', 'en'), ('Hello', 'zh'),
                                ('请联系 Alex', None)]:
            for target in (None, 'en', 'zh'):
                request = {'type': 'translate', 'text': text, 'manual': True}
                if target:
                    request['target'] = target
                expected = target or automatic
                self.client.translate.reset_mock()
                self.client.translate.return_value = json.dumps({
                    'target': expected or 'en', 'translation': '译文', 'note': ''})
                self.service.handle(request, self.cancel)
                self.client.translate.assert_called_once_with(
                    text, 'gpt-6.1-terra', 'low', self.cancel, expected)
                if automatic and target:
                    del request['manual']
                    with self.assertRaises(host.UserError):
                        self.service.handle(request, self.cancel)
                    self.client.translate.assert_called_once()

    def test_toolbar_rejects_non_text_before_login(self):
        with patch.object(host, 'check_login') as login:
            for value in ('123', '✨！？', '0' * 6000 + 'A'):
                request = {'type': 'translate', 'manual': True, 'text': value}
                for packet in (request, dict(request, target='zh'), dict(request, target='en')):
                    with self.assertRaises(host.UserError):
                        self.service.handle(packet, self.cancel)
            login.assert_not_called()

    def test_recycle_only_when_idle(self):
        self.service.handle({'type':'models'},self.cancel)
        with patch.object(host, 'memory_bytes',return_value=host.MEMORY_LIMIT + 1):
            self.service.busy=1
            self.service.check_memory()
            self.client.close.assert_not_called()
            self.service.busy=0
            self.service.check_memory()
            self.client.close.assert_called_once()
        self.service.handle({'type':'models'},self.cancel)
        self.assertEqual(self.factory.call_count,2)
        self.client.alive.return_value=False
        self.service.handle({'type':'models'},self.cancel)
        self.assertEqual(self.factory.call_count,3)

    def test_abort_and_fail_closed(self):
        self.cancel.set()
        with self.assertRaisesRegex(host.UserError, '取消'):
            self.service.handle({'type':'translate','text':'hello'},self.cancel)
        self.factory.assert_not_called()
        self.cancel.clear()
        self.client.translate.side_effect=host.ResidentError('隔离失败')
        with self.assertRaisesRegex(host.ResidentError,'隔离失败'):
            self.service.handle({'type':'translate','text':'hello'},self.cancel)
        self.assertEqual(self.service.busy,0)
        self.client.translate.assert_called_once()

    def test_untagged_request_during_upgrade(self):
        buf = io.BytesIO()
        port = host.Port(buf)
        try:
            port.dispatch({'type':'translate', 'text':'example'})
            port.pool.shutdown()
            buf.seek(0)
            response = host.read_message(buf)
            self.assertNotIn('id', response)
            self.assertEqual(response['translation'], '测试')
        finally:
            port.service.close()

    def test_port_cancel_and_limit(self):
        buf = io.BytesIO()
        port = host.Port(buf)
        release = threading.Event()
        started = threading.Barrier(4)
        def slow(text, model, effort, cancel, target):
            started.wait(timeout=5)
            release.wait(5)
            return json.dumps({'target': target, 'translation':text, 'note':''})
        self.client.translate.side_effect = slow
        try:
            for i in range(3):
                port.dispatch({'type':'translate','text':'sample'+str(i),'id':'translate-'+str(i)})
            started.wait(timeout=5)
            port.dispatch({'type':'translate','text':'sample4','id':'translate-4'})
            port.dispatch({'type':'cancel','id':'translate-1'})
        finally:
            release.set()
            port.pool.shutdown()
            port.service.close()
        buf.seek(0)
        rows=[host.read_message(buf) for _ in range(3)]
        self.assertEqual(buf.read(), b'')
        self.assertFalse(rows[0]['ok'])
        self.assertEqual(rows[0]['id'],'translate-4')
        self.assertEqual({r['id']:r['translation'] for r in rows[1:]},
                         {'translate-0':'sample0','translate-2':'sample2'})


class Runtime(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name) / '测试 文件夹 👋'
        root.mkdir()
        override = patch.object(host, 'ROOT', root)
        override.start()
        self.addCleanup(override.stop)
        self.config = root / 'runtime.json'
        self.codex = self.fake_binary('cli', 'codex.exe' if host.WINDOWS else 'codex')
        self.node = self.fake_binary('js', 'node.exe' if host.WINDOWS else 'node')

    def fake_binary(self, directory, name):
        path = host.ROOT / directory / name
        path.parent.mkdir(exist_ok=True)
        path.touch(mode=0o700)
        return str(path)

    def configure(self, value):
        self.config.write_text(json.dumps(value, ensure_ascii=False), encoding='utf-8')

    def test_pinned_binaries_and_environment(self):
        self.configure({'codex': self.codex, 'node': self.node})
        secrets = {name: 'must not leak' for name in (
            'OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'CODEX_HOME', 'HTTP_PROXY',
            'HTTPS_PROXY', 'ALL_PROXY', 'NODE_OPTIONS', 'PYTHONPATH', 'LD_PRELOAD')}
        with patch.dict(os.environ, secrets), patch.object(host.shutil, 'which') as which:
            self.assertEqual(host.codex_path(), self.codex)
            env = host.environment()
            which.assert_not_called()
        self.assertFalse(set(secrets) & set(env))
        for binary in (self.codex, self.node):
            self.assertIn(os.path.dirname(binary), env['PATH'].split(os.pathsep))
        self.configure({'codex': self.codex, 'node': ''})
        self.assertEqual(host.codex_path(), self.codex)

    def test_invalid_configuration_never_falls_back(self):
        with patch.object(host.shutil, 'which', return_value=self.codex) as which:
            for value in ([], {}, {'codex': 'relative'}, {'codex': None},
                          {'codex': self.codex, 'node': './node'}, {'codex': self.codex + '.missing'}):
                self.configure(value)
                with self.assertRaisesRegex(host.UserError, '路径'):
                    host.codex_path()
            self.config.write_bytes(b'{')
            with self.assertRaises(host.UserError):
                host.codex_path()
            which.assert_not_called()

    def test_unconfigured_discovery(self):
        with patch.object(host.shutil, 'which', return_value=self.codex) as which:
            self.assertEqual(host.codex_path(), self.codex)
            which.assert_called_once_with('codex.exe' if host.WINDOWS else 'codex')
        with patch.object(host.shutil, 'which', return_value=None), \
                patch.object(host, 'CANDIDATES', (self.codex,)):
            self.assertEqual(host.codex_path(), self.codex)

    def test_windows_exe_only_and_environment(self):
        with patch.object(host, 'WINDOWS', True), \
                patch.dict(os.environ, {'SYSTEMROOT': 'win', 'APPDATA': 'app', 'HTTPS_PROXY': 'no'}):
            for name in ('codex.cmd', 'codex.ps1', 'other.exe', 'codex.exe.bat'):
                self.configure({'codex': self.fake_binary('win', name)})
                with self.assertRaises(host.UserError):
                    host.codex_path()
            path = self.fake_binary('win', 'CODEX.EXE')
            self.configure({'codex': path})
            self.assertEqual(host.codex_path(), path)
            env = host.environment()
            self.assertEqual((env['SYSTEMROOT'], env['APPDATA']), ('win', 'app'))
            self.assertNotIn('HTTPS_PROXY', env)


if __name__ == '__main__':
    unittest.main()
