"""Disposable release-pipeline regressions; never execute or install payloads.

Run: python -m unittest discover -s scripts -p test_release.py -v
"""
from pathlib import Path
import contextlib
import hashlib
import importlib.util
import io
import json
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

SOURCE = Path(__file__).resolve().parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, SOURCE / path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


package = load('release_package_test', 'scripts/package.py')
builder = load('release_builder_test', 'installer/build_exe.py')


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='meowtion-release-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.engine = self.root / 'engine.exe'
        self.app = self.root / 'meowtion-desktop.exe'
        self.uninstaller = self.root / 'meowtion-uninstall.exe'
        self.engine.write_bytes(b'Generic engine fixture\0' * 1000)
        self.app.write_bytes(b'Generic application fixture')
        self.uninstaller.write_bytes(b'Generic uninstaller fixture')
        self.digest = hashlib.sha256(self.engine.read_bytes()).hexdigest()
        self.output = self.root / 'stage'

    def make_package(self, make_zip=False):
        with contextlib.redirect_stdout(io.StringIO()):
            package.package(self.engine, self.digest.upper(), self.app, self.output,
                            make_zip=make_zip, uninstaller=self.uninstaller)

    def test_package_hashing_never_materializes_a_whole_file(self):
        with patch.object(Path, 'read_bytes', side_effect=AssertionError('Whole-file digest allocation')):
            self.make_package()
        manifest = json.loads((self.output / 'FILES.json').read_text(encoding='utf8'))
        for item in manifest:
            content = (self.output / item['path']).read_bytes()
            self.assertEqual(item['bytes'], len(content))
            self.assertEqual(item['sha256'], hashlib.sha256(content).hexdigest())
        self.assertEqual((self.output / 'tools/opencode/opencode.exe').read_bytes(), self.engine.read_bytes())

    def test_wrong_engine_digest_refuses_before_creating_output(self):
        for digest in ['bad', '0' * 64]:
            with self.assertRaisesRegex(ValueError, 'approved SHA-256'):
                package.package(self.engine, digest, self.app, self.output, make_zip=False,
                                uninstaller=self.uninstaller)
            self.assertFalse(self.output.exists())

    def test_existing_stage_or_archive_is_never_overwritten(self):
        for path in [self.output, Path(str(self.output) + '.zip')]:
            path.write_bytes(b'existing release sentinel')
            with self.assertRaisesRegex(ValueError, 'never overwritten'):
                self.make_package()
            self.assertEqual(path.read_bytes(), b'existing release sentinel')
            path.unlink()

    def test_zip_contains_exact_manifested_payload_and_manifest(self):
        self.make_package(make_zip=True)
        manifest = json.loads((self.output / 'FILES.json').read_text(encoding='utf8'))
        expected = {item['path'] for item in manifest} | {'FILES.json'}
        with zipfile.ZipFile(str(self.output) + '.zip') as archive:
            self.assertEqual({name.removeprefix('stage/') for name in archive.namelist()}, expected)
            for path in expected:
                self.assertEqual(archive.read('stage/' + path), (self.output / path).read_bytes())

    def test_missing_uninstaller_refuses_before_creating_output(self):
        self.uninstaller.unlink()
        with self.assertRaisesRegex(ValueError, 'uninstaller'):
            self.make_package()
        self.assertFalse(self.output.exists())

    def test_hygiene_refuses_private_provider_and_mcp_files(self):
        for index, name in enumerate(['providers.dpapi', 'mcp.dpapi', 'opencode.json', 'auth.json']):
            fixture = self.root / f'audit-private-{index}'
            fixture.mkdir()
            (fixture / name).write_bytes(b'Generic fake private-state fixture; no credentials')
            report = self.root / f'audit-private-{index}.json'
            result = subprocess.run([sys.executable, SOURCE / 'scripts/audit-release.py', fixture,
                                     '--report', report], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            findings = json.loads(report.read_text(encoding='utf8'))['findings']
            self.assertIn({'file': name, 'rule': 'private-state-filename'}, findings)

    def test_source_hygiene_skips_generated_tauri_output(self):
        fixture = self.root / 'audit-source'
        fixture.mkdir()
        (fixture / 'README.md').write_text('Generic public source fixture', encoding='utf8')
        for name in ['gen', '.tauri', '.output']:
            (fixture / name).mkdir()
            (fixture / name / 'opencode.json').write_text('{}', encoding='utf8')
        report = self.root / 'audit-source.json'
        result = subprocess.run([sys.executable, SOURCE / 'scripts/audit-release.py', fixture,
                                 '--source', '--report', report], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0)
        scanned = json.loads(report.read_text(encoding='utf8'))
        self.assertTrue(scanned['passed'])
        self.assertEqual([item['path'] for item in scanned['files']], ['README.md'])

    def test_exe_builder_hashes_streams_and_rejects_changed_manifest(self):
        self.make_package()
        with patch.object(Path, 'read_bytes', side_effect=AssertionError('Whole-file digest allocation')):
            files = builder.validate(self.output)
        self.assertIn('tools/opencode/opencode.exe', files)
        data = json.loads(files['FILES.json'].read_text('utf8'))
        data[0]['path'] = '../outside.txt'
        files['FILES.json'].write_text(json.dumps(data),encoding='utf8')
        with self.assertRaisesRegex(ValueError, 'allowlist'):
            builder.validate(self.output)

    def test_exe_builder_rejects_changed_missing_and_unlisted_files(self):
        self.make_package()
        target = self.output / 'Meowtion.exe'
        original = target.read_bytes()
        target.write_bytes(original + b'altered')
        with self.assertRaisesRegex(ValueError, 'altered file'):
            builder.validate(self.output)
        target.write_bytes(original)
        unexpected = self.output / 'unexpected.txt'
        unexpected.write_bytes(b'not allowlisted')
        with self.assertRaisesRegex(ValueError, 'Unmanifested'):
            builder.validate(self.output)
        unexpected.unlink()
        (self.output / 'README.md').unlink()
        with self.assertRaisesRegex(ValueError, 'Missing package files'):
            builder.validate(self.output)

    def test_exe_builder_rejects_non_native_stub_and_existing_output(self):
        self.make_package()
        out = self.root / ('Meowtion-'+builder.VERSION+'-x64.exe')
        with self.assertRaisesRegex(ValueError, 'Missing Windows executable'):
            builder.build(self.output, self.app, out)
        self.assertFalse(out.exists())
        out.write_bytes(b'existing')
        with self.assertRaisesRegex(ValueError, 'new output path'):
            builder.build(self.output, self.app, out)
        self.assertEqual(out.read_bytes(), b'existing')


if __name__ == '__main__':
    unittest.main()
