"""Noninteractive native uninstaller checks. Never opens UI or removes a product/data."""
from pathlib import Path
import argparse
import ctypes as c
from ctypes import wintypes as w
import hashlib
import json
import struct
import subprocess

def verify(executable):
    path=Path(executable).resolve()
    completed=subprocess.run([str(path),'--describe'],capture_output=True,check=True,timeout=15,creationflags=subprocess.CREATE_NO_WINDOW)
    description=json.loads(completed.stdout)
    assert description['name']=='Uninstall Meowtion'
    assert len(description['choices'])==3
    assert description['default']=='app only'
    assert description['dataDeletionRequiresConfirmation']
    assert description['dataOnlyKeepsApplication']
    assert description['applicationRemoval']=='verified EXE installation and per-user registration'
    content=path.read_bytes()
    pe=struct.unpack_from('<I',content,0x3c)[0]
    assert content[pe:pe+4]==b'PE\0\0'
    assert struct.unpack_from('<H',content,pe+4)[0]==0x8664
    # Native GUI subsystem, not a console/script-wrapper uninstaller.
    assert struct.unpack_from('<H',content,pe+24+68)[0]==2
    k=c.WinDLL('kernel32',use_last_error=True)
    k.LoadLibraryExW.argtypes=[w.LPCWSTR,w.HANDLE,w.DWORD];k.LoadLibraryExW.restype=w.HMODULE
    k.FindResourceW.argtypes=[w.HMODULE,w.LPCWSTR,w.LPCWSTR];k.FindResourceW.restype=w.HANDLE
    k.LoadResource.argtypes=[w.HMODULE,w.HANDLE];k.LoadResource.restype=w.HANDLE
    k.LockResource.argtypes=[w.HANDLE];k.LockResource.restype=c.c_void_p
    k.SizeofResource.argtypes=[w.HMODULE,w.HANDLE];k.FreeLibrary.argtypes=[w.HMODULE]
    handle=k.LoadLibraryExW(str(path),None,2)
    assert handle
    try:
        resource=k.FindResourceW(handle,c.cast(c.c_void_p(1),w.LPCWSTR),c.cast(c.c_void_p(24),w.LPCWSTR))
        assert resource,'The native controls require an embedded Common Controls v6 manifest'
        manifest=c.string_at(k.LockResource(k.LoadResource(handle,resource)),k.SizeofResource(handle,resource)).decode('utf8')
        assert 'Microsoft.Windows.Common-Controls' in manifest and '6.0.0.0' in manifest
        assert 'requireAdministrator' not in manifest
    finally:k.FreeLibrary(handle)
    for label in ('I understand this is permanent','License','Uninstall app only','Delete data'):
        assert label.encode() in content or label.encode('utf-16-le') in content
    return {'passed':True,'sha256':hashlib.sha256(content).hexdigest(),'description':description,
            'checks':['native Windows x64 GUI executable','noninteractive three-mode contract','shared dialog and data confirmation labels','Common Controls v6 dialog manifest','no requireAdministrator manifest'],
            'dialogVisuallyTested':False,'liveRegistrationRemoved':False}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--executable',required=True)
    parser.add_argument('--report',type=Path)
    args=parser.parse_args()
    result=verify(args.executable)
    text=json.dumps(result,indent=2)+'\n'
    if args.report:args.report.write_text(text,encoding='utf8')
    print(text)
