"""Install into a disposable user directory, never the test runner's Chrome profile."""
from contextlib import redirect_stdout
import io
import os
from pathlib import Path
import shlex
import stat
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
import install
import doctor


class Installer(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name) / "翻译 & user's files"
        self.dest, self.reg = install.layout('darwin', self.home, {})
        # Never open a real registry, including on Windows CI.
        for obj in (patch.object(install, 'DEST', self.dest),
                    patch.object(install, 'REGISTRATION', self.reg),
                    patch.object(install, 'WIN', False),
                    patch.object(install, 'LAUNCHER', 'host/launch'),
                    patch.object(install, 'GENERATED', ('host/runtime.json','host/launch'))):
            obj.start()
            self.addCleanup(obj.stop)
        ctx = redirect_stdout(io.StringIO())
        ctx.__enter__()
        self.addCleanup(ctx.__exit__, None, None, None)

    def test_layout(self):
        dest, reg = install.layout('linux', self.home, {})
        self.assertEqual(dest, self.home / '.local/share/GPT-Translate')
        self.assertEqual(reg.parent, self.home / '.config/google-chrome/NativeMessagingHosts')
        data = self.home / 'data'
        config = self.home / 'config'
        dest, reg = install.layout('linux', self.home,
            {'XDG_DATA_HOME':str(data),'CHROME_CONFIG_HOME':str(config)})
        self.assertEqual(dest, data / 'GPT-Translate')
        self.assertEqual(reg.parent.parent, config / 'google-chrome')
        dest, reg = install.layout('win32', self.home, {'LOCALAPPDATA':str(data)})
        self.assertEqual(reg, data / 'GPT-Translate' / (install.NAME + '.json'))
        self.assertTrue(install.REG_KEY.endswith('NativeMessagingHosts\\' + install.NAME))
        self.assertEqual(self.reg.parent, self.home / 'Library/Application Support/Google/Chrome/NativeMessagingHosts')

    def test_windows_launcher(self):
        data = install.launcher(r'C:\Program Files\Python\python.exe', 'translate.py', True)
        self.assertIn(b'"%~dp0translate.py" "%~1"', data)
        self.assertNotIn(b'%*', data)
        with self.assertRaises(SystemExit):
            install.launcher('unsafe\nvalue', 'file', True)

    def test_install_repair_remove(self):
        install.install(sys.executable)
        found = install.load(self.reg)
        self.assertEqual(found, install.registration())
        self.assertEqual(install.load(self.dest / 'host/runtime.json')['codex'],sys.executable)
        if os.name != 'nt':
            self.assertEqual(stat.S_IMODE(Path(found['path']).stat().st_mode),0o700)
        item = self.dest / 'extension/popup.js'
        item.unlink()
        with self.assertRaises(ValueError):
            doctor.check_files()
        install.install(sys.executable)
        self.assertEqual(doctor.check_files(),found)
        extra = self.dest / 'other'
        extra.write_bytes(b'retain')
        item.write_bytes(b'changed')
        install.remove()
        self.assertTrue(item.exists() and extra.exists())
        self.assertFalse(self.reg.exists())
        self.assertFalse((self.dest / 'host/runtime.json').exists())

    def test_unrelated_folder_and_conflicting_registration(self):
        self.dest.mkdir(parents=True)
        unrelated = self.dest / 'unrelated'
        unrelated.touch()
        with self.assertRaises(SystemExit):
            install.install(sys.executable)
        unrelated.unlink()
        self.reg.parent.mkdir(parents=True)
        self.reg.write_bytes(b'{}')
        with self.assertRaises(SystemExit):
            install.install(sys.executable)
        self.assertEqual(self.reg.read_bytes(), b'{}')

    def test_rollback(self):
        install.install(sys.executable)
        target = self.dest / 'extension/popup.css'
        target.write_bytes(b'local version')
        with patch.object(install, 'register_windows', side_effect=OSError('test')):
            with self.assertRaises(OSError):
                install.install(sys.executable)
        self.assertEqual(target.read_bytes(), b'local version')

    def test_remove_clean(self):
        install.install(sys.executable)
        install.remove()
        install.remove()
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.reg.exists())

    @unittest.skipIf(os.name == 'nt', 'This fixture uses a POSIX shebang')
    def test_isolated_end_to_end(self):
        self.home.mkdir(parents=True)
        fake = self.home / 'codex'
        from test_resident import FAKE
        fake.write_text(f"""#!/bin/sh
case "$1" in
  login) echo 'Logged in using ChatGPT' >&2 ;;
  app-server) exec {shlex.quote(sys.executable)} -I -B -c {shlex.quote(FAKE)} normal ;;
  *) exit 2 ;;
esac
""",encoding='utf-8')
        fake.chmod(0o700)
        install.install(str(fake))
        reg = doctor.check_files()
        self.assertTrue(doctor.exchange(reg, {'type':'status'})['ok'])
        catalog = doctor.exchange(reg, {'type':'models'})
        self.assertEqual([m['id'] for m in catalog['models']], ['first', 'second'])
        result = doctor.exchange(reg, {'type':'translate','text':'测试','model':'second'})
        self.assertEqual(result['model'], 'second')
        self.assertEqual(result['target'], 'en')
        self.assertEqual(result['translation'], '测试')
        for choice in (None, 'zh', 'en'):
            request = {'type': 'translate', 'text': 'Hello 世界'}
            if choice:
                request['target'] = choice
            self.assertEqual(doctor.exchange(reg, request)['target'], choice or 'zh')
        for text, target in [('Hello', 'en'), ('測試', 'zh')]:
            request = {'type': 'translate', 'text': text, 'target': target,
                       'model': 'second', 'manual': True}
            result = doctor.exchange(reg, request)
            self.assertEqual((result['model'], result['target']), ('second', target))
            self.assertNotIn('manual', result)

    def test_bilingual_diagnostics(self):
        en = {'target': 'en', 'translation': 'Good morning.'}
        zh = {'target': 'zh', 'translation': '早上好。'}
        doctor.check_translation('早上好。', en)
        doctor.check_translation('Good morning.', zh)
        for answer in (en, zh):
            doctor.check_translation('早上好 Alex', answer)
        for answer in (zh, {}, dict(en, translation='仍然是中文')):
            with self.assertRaises(ValueError):
                doctor.check_translation('早上好。', answer)

    def test_refuse_links(self):
        self.dest.mkdir(parents=True)
        try:
            (self.dest / 'host').symlink_to(self.home, target_is_directory=True)
        except OSError:
            self.skipTest('Symbolic links unavailable')
        with self.assertRaises(SystemExit):
            install.install(sys.executable)
        self.assertFalse(self.reg.exists())


if __name__ == '__main__':
    unittest.main()
