"""Exercise the ZIP, identity and rollback boundaries with isolated fixtures."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock
import zipfile

from yingxu.desktop import portable_update as update


class PortableUpdateTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.root = self.base / '映序 程序'
        self.stage = self.base / '.yingxu-stage-q'
        self.stage.mkdir()
        self.backup = self.base / '映序 程序.backup'
        self.prepared = self.stage / 'application'
        self.target = '1.9.10'
        self.zip = self.base / 'package.zip'

    def files(self):
        sample = dict.fromkeys(update.REQUIRED, b'demo')
        sample[update.PACKAGE] = json.dumps(dict(name='yingxu', main='main.cjs', version=self.target)).encode()
        sample[update.MANIFEST] = json.dumps(dict(entry='YingXu.exe', host='electron', version=self.target,
                                                  helper='python/YingXuBackend.exe')).encode()
        sample['说明/更新.md'] = '支持中文目录'.encode()
        sample[update.CHECKSUMS] = ''.join(hashlib.sha256(value).hexdigest() + '  ' + key + '\n'
                                           for key, value in sample.items() if key != update.CHECKSUMS).encode()
        return sample

    def package(self, files):
        with zipfile.ZipFile(self.zip, 'w', zipfile.ZIP_DEFLATED) as z:
            for key, value in files.items():
                z.writestr('YingXu-' + self.target + '/' + key, value)
        return [self.zip, self.zip.stat().st_size, update.digest(self.zip), self.target, self.prepared]

    def test_valid_chinese_paths_and_current_log(self):
        stamp = update.extract(*self.package(self.files()))
        (self.prepared / 'debug.log').write_bytes(b'log')
        self.assertEqual(update.verify_bundle(self.prepared, self.target, current=True), stamp)
        (self.prepared / 'personal.mkv').write_bytes(b'untouched')
        with self.assertRaisesRegex(update.UpdateError, 'mixed'):
            update.verify_bundle(self.prepared, self.target, current=True)
        self.assertEqual((self.prepared / 'personal.mkv').read_bytes(), b'untouched')

    def test_archive_digest_must_match_before_extracting(self):
        args = self.package(self.files())
        args[2] = '0' * 64
        with self.assertRaises(update.UpdateError):
            update.extract(*args)
        self.assertFalse(self.prepared.exists())

    def test_manifest_must_match_every_file(self):
        files = self.files()
        files['resources/app/main.cjs'] = b'changed'
        with self.assertRaises(update.UpdateError):
            update.extract(*self.package(files))
        self.assertFalse(self.root.exists())

    def test_archive_member_names_cannot_escape_or_shadow(self):
        for key in ['../different', '/outside', 'c:/aux', r'..\alternate', 'COM1.txt', 'foo:bar',
                    'nested/./a', 'folder. /file', 'sub//file', 'yingxu.EXE', 'dir/nul.log']:
            with self.subTest(key=key):
                with self.assertRaises(update.UpdateError):
                    update.extract(*self.package({**self.files(), key: b'test'}))
                self.assertFalse(self.prepared.exists())
                self.assertFalse((self.stage / 'different').exists())

    def test_link_in_zip_is_rejected(self):
        self.package(self.files())
        with zipfile.ZipFile(self.zip, 'a') as archive:
            entry = zipfile.ZipInfo('YingXu-' + self.target + '/link')
            entry.create_system = 3
            entry.external_attr = 0o120777 << 16
            archive.writestr(entry, 'outside')
        with self.assertRaises(update.UpdateError):
            update.extract(self.zip, self.zip.stat().st_size, update.digest(self.zip), self.target, self.prepared)
        self.assertFalse(self.prepared.exists())

    def pair(self):
        for path, label in [(self.root, 'old'), (self.prepared, 'new')]:
            path.mkdir()
            (path / 'version').write_text(label)

    def test_swap_preserves_old(self):
        self.pair()
        self.assertTrue(update.exchange(self.root, self.prepared, self.backup, lambda p: p == self.root))
        self.assertEqual((self.root / 'version').read_text(), 'new')
        self.assertEqual((self.backup / 'version').read_text(), 'old')

    def test_failed_boot_restores_old(self):
        self.pair()
        self.assertFalse(update.exchange(self.root, self.prepared, self.backup, lambda _: False))
        self.assertEqual((self.root / 'version').read_text(), 'old')
        self.assertEqual((self.stage / 'failed-boot' / 'version').read_text(), 'new')

    def test_interrupted_swap_restores_old(self):
        self.pair()

        def rename(source, dest):
            if source == self.prepared:
                raise PermissionError('locked')
            source.rename(dest)

        start = Mock()
        with self.assertRaises(PermissionError):
            update.exchange(self.root, self.prepared, self.backup, start, rename=rename)
        self.assertEqual((self.root / 'version').read_text(), 'old')
        self.assertEqual((self.prepared / 'version').read_text(), 'new')
        start.assert_not_called()

    def test_existing_backup_is_preserved(self):
        self.pair()
        self.backup.mkdir()
        with self.assertRaises(update.UpdateError):
            update.exchange(self.root, self.prepared, self.backup, Mock())
        self.assertEqual((self.root / 'version').read_text(), 'old')
        self.assertTrue(self.backup.is_dir())
