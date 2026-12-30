"""Allowlisted release packaging, with no profile/cache discovery or downloads."""
from pathlib import Path
import argparse
import hashlib
import json
import shutil
import zipfile


def file_sha256(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def package(engine, engine_sha256, executable, output, make_zip=True, uninstaller=None):
    source = Path(__file__).resolve().parents[1]
    engine, executable, output = map(lambda value: Path(value).resolve(), (engine, executable, output))
    archive = Path(str(output) + '.zip')
    if output.exists() or archive.exists():
        raise ValueError('Choose a new output path; existing releases are never overwritten')
    if len(engine_sha256) != 64 or file_sha256(engine) != engine_sha256.lower():
        raise ValueError('The engine executable does not match the approved SHA-256')
    if not executable.is_file():
        raise ValueError('Build the application first')
    uninstaller = Path(uninstaller).resolve() if uninstaller else executable.with_name('meowtion-uninstall.exe')
    if not uninstaller.is_file():
        raise ValueError('Build meowtion-uninstall.exe first; releases must include the uninstaller')
    output.mkdir(parents=True)
    (output / 'tools/opencode').mkdir(parents=True)
    (output / 'docs').mkdir()
    shutil.copy2(executable, output / 'Meowtion.exe')
    shutil.copy2(uninstaller, output / 'Uninstall Meowtion.exe')
    shutil.copy2(engine, output / 'tools/opencode/opencode.exe')
    for name in ['LICENSE', 'NOTICE', 'README.md', 'PRIVACY.md', 'THIRD-PARTY-NOTICES.md']:
        shutil.copy2(source / name, output / name)
    shutil.copytree(source / 'licenses', output / 'licenses')
    for name in ['provider-setup.json', 'mcp-setup.json', 'MCP.md', 'UNINSTALL.md', 'release-validation.md']:
        shutil.copy2(source / 'docs' / name, output / 'docs' / name)
    manifest = [{'path': path.relative_to(output).as_posix(), 'bytes': path.stat().st_size,
                 'sha256': file_sha256(path)}
                for path in sorted(output.rglob('*')) if path.is_file()]
    (output / 'FILES.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf8')
    if make_zip:
        with zipfile.ZipFile(archive, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zipped:
            for path in sorted(output.rglob('*')):
                if path.is_file():
                    zipped.write(path, path.relative_to(output.parent).as_posix())
        print(f'ZIP: {archive}')
    print(f'Clean application payload: {output}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['engine', 'engine-sha256', 'executable', 'output']:
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--no-zip', action='store_true')
    parser.add_argument('--uninstaller', help='Native uninstaller executable; defaults to the application build sibling')
    args = parser.parse_args()
    package(args.engine, args.engine_sha256, args.executable, args.output, not args.no_zip, args.uninstaller)
