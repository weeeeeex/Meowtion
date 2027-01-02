"""Build and verify the native Windows x64 installer. No profile discovery."""
import argparse
import ctypes as c
import hashlib
import json
from pathlib import Path
import shutil
import stat
import struct
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT/'notebook/package.json').read_text('utf8'))['version']
STAMP = 'Meowtion:weex:8BB2F5B9-B673-4A8B-9AA9-C0645E8B40CD:Setup:x64:1:'
LIMIT = 512 * 1024**2


def digest(stream, limit=None):
    hasher = hashlib.sha256()
    while limit != 0:
        block = stream.read(1024**2 if limit is None else min(1024**2, limit))
        if not block:
            if limit is not None:
                raise ValueError('Short input')
            break
        hasher.update(block)
        if limit is not None:
            limit -= len(block)
    return hasher.hexdigest()


def sha(path):
    with path.open('rb') as f:
        return digest(f)


def validate(stage):
    if not stage.is_dir():
        raise ValueError('Missing stage')
    files = {}
    for path in [stage, *stage.rglob('*')]:
        if path.is_symlink() or getattr(path.lstat(), 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError('Linked input')
        if path.is_file():
            files[path.relative_to(stage).as_posix()] = path
    if 'FILES.json' not in files:
        raise ValueError('Missing manifest')
    manifest = json.loads(files['FILES.json'].read_text('utf-8-sig'))
    expected = {'FILES.json', 'Meowtion.exe', 'Uninstall Meowtion.exe', 'meowtion-mcp.exe',
                'LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.md', 'README.md', 'PRIVACY.md'}
    expected.update('docs/'+f for f in ['provider-setup.json','mcp-setup.json','MCP.md', 'MEOWTION-MCP.md','UNINSTALL.md','release-validation.md'])
    expected.update(p.relative_to(ROOT).as_posix() for p in (ROOT/'licenses').rglob('*') if p.is_file())
    if files.keys() - expected:
        raise ValueError('Unmanifested file in staging folder')
    if expected - files.keys():
        raise ValueError('Missing package files')
    if len({s.lower() for s in files}) != len(files) or len(manifest) != len(files)-1 or {r['path'] for r in manifest} != expected-{'FILES.json'}:
        raise ValueError('Manifest disagrees with allowlist')
    for row in manifest:
        path = files[row['path']]
        if path.stat().st_size != row['bytes'] or sha(path) != row['sha256']:
            raise ValueError('Missing or altered file: '+row['path'])
    return files


def native(path):
    with path.open('rb') as f:
        if f.read(2) != b'MZ':
            raise ValueError('Missing Windows executable')
        f.seek(60)
        f.seek(int.from_bytes(f.read(4),'little'))
        pe = f.read(94)
        if pe[:6] != b'PE\0\0\x64\x86' or pe[24:26] != b'\x0b\x02' or pe[92:94] != b'\x02\0':
            raise ValueError('Expected a native x64 GUI executable')
    version = c.WinDLL('version')
    name = c.c_wchar_p(str(path.resolve()))
    size = version.GetFileVersionInfoSizeW(name,None)
    buffer = c.create_string_buffer(size)
    info, length = c.c_void_p(), c.c_uint()
    if not size or not version.GetFileVersionInfoW(name,0,size,buffer) or not version.VerQueryValueW(buffer,c.c_wchar_p('\\'),c.byref(info),c.byref(length)):
        raise ValueError('Missing Windows version resource')
    ms, ls = struct.unpack_from('<II',c.string_at(info,length.value),8)
    found = f'{ms >> 16}.{ms & 65535}.{ls >> 16}'
    if found != VERSION:
        raise ValueError(f'Version mismatch: {found} vs {VERSION}')


def seal(path):
    size = path.stat().st_size
    if not 4096 <= size <= LIMIT:
        raise ValueError('Unexpected installer size')
    with path.open('r+b') as f:
        checksum = digest(f, size-64)
        f.write(checksum.encode('ascii'))


def verify(output, setup, files):
    native(output)
    size = output.stat().st_size
    with output.open('rb') as f:
        if digest(f, setup.stat().st_size) != sha(setup):
            raise ValueError('Incorrect setup program')
        f.seek(0)
        checksum = digest(f,size-64)
    with zipfile.ZipFile(output) as archive:
        if archive.comment != f'{STAMP}{VERSION}:{checksum}'.encode('ascii'):
            raise ValueError('Installer version or digest mismatch')
        if sorted(archive.namelist()) != sorted(files):
            raise ValueError('Unexpected embedded files')
        for name,path in files.items():
            with archive.open(name) as f:
                if archive.getinfo(name).file_size != path.stat().st_size or digest(f)!=sha(path):
                    raise ValueError('Embedded file differs from the clean stage')
    return {'passed':True, 'version':VERSION, 'bytes':size,'sha256':sha(output), 'setupSha256':sha(setup),
            'manifestSha256':sha(files['FILES.json']),'fileCount':len(files),'allPayloadHashesMatch':True,
            'architecture':'Windows x64 GUI','signed':False}


def build(stage,setup,output):
    if output.exists():
        raise ValueError('Choose a new output path')
    files=validate(stage)
    for path in [setup,files['Meowtion.exe'],files['Uninstall Meowtion.exe']]:
        native(path)
    if output.name!=f'Meowtion-{VERSION}-x64.exe':
        raise ValueError('Installer name must match the release version')
    with output.open('xb') as dest, setup.open('rb') as source:
        shutil.copyfileobj(source,dest)
        with zipfile.ZipFile(dest,'w',zipfile.ZIP_DEFLATED,compresslevel=6,allowZip64=False) as archive:
            for name in sorted(files):
                archive.write(files[name],name)
            archive.comment = f'{STAMP}{VERSION}:'.encode('ascii') + b'0'*64
    seal(output)
    return verify(output,setup,files)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('stage','setup','output'):
        parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--report',type=Path)
    args=parser.parse_args()
    report=build(args.stage,args.setup,args.output)
    if args.report:
        with args.report.open('x',encoding='utf8') as f:
            json.dump(report,f,indent=2)
    print(json.dumps(report,indent=2))
