"""Local release hygiene checks. Never prints matching secret values.

This is a safeguard, not proof of absence of private data or a legal audit.
"""
from pathlib import Path
import argparse
import hashlib
import json
import os
import re
import stat
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument('path', type=Path)
parser.add_argument('--source', action='store_true')
parser.add_argument('--deny-value', action='append', default=[])
parser.add_argument('--report', type=Path)
args = parser.parse_args()
excluded = {'.git', '.build-tools', 'node_modules', 'dist', 'target', 'artifacts', 'releases', 'gen', '.tauri', '.output', '__pycache__'}
forbidden_names = {'providers.dpapi', 'mcp.dpapi', 'auth.json', 'opencode.json', 'opencode.jsonc', '.env', 'emoji.json'}
patterns = {
    'private-key': re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----(?:\s|\\r|\\n)+[A-Za-z0-9+/=\\rn\s]{80,}-----END (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----'),
    'github-token': re.compile(rb'(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})'),
    'google-api-key': re.compile(rb'AIza[A-Za-z0-9_-]{35}'),
    'provider-key': re.compile(rb'(?<![A-Za-z0-9_-])sk-(?:proj-|ant-api[0-9]+-)?[A-Za-z0-9_-]{32,}'),
    'aws-access-key': re.compile(rb'(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])'),
}
findings = []
warnings = []
files = []

def inspect(name, content):
    path = Path(name)
    if path.name in forbidden_names or path.name.startswith('.env.'):
        findings.append({'file': name, 'rule': 'private-state-filename'})
    if any(part.lower() in {'devdata','ebwebview','webview','test-user','private-ai'} for part in path.parts):
        findings.append({'file': name, 'rule': 'private-state-directory'})
    if path.suffix.lower() in {'.pdb','.sqlite','.db','.pem','.pfx','.p12','.key'}:
        findings.append({'file': name, 'rule': 'private-or-debug-file-type'})
    for label, pattern in patterns.items():
        if pattern.search(content): findings.append({'file':name,'rule':label})
    markers = len(re.findall(rb'-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----',content))
    if markers and not patterns['private-key'].search(content):
        warnings.append({'file':name,'rule':'PEM-header-marker-without-complete-key-block','count':markers})
    lower = content.lower()
    for index, value in enumerate(args.deny_value):
        for encoding in ('utf8','utf-16le'):
            if value.encode(encoding).lower() in lower:
                findings.append({'file':name,'rule':f'denied-value-{index+1}'})
                break
    files.append({'path':name.replace('\\','/'),'bytes':len(content),'sha256':hashlib.sha256(content).hexdigest()})

if args.path.is_dir():
    for directory, dirs, names in os.walk(args.path, followlinks=False):
        for name in dirs[:]:
            p = Path(directory)/name
            if (args.source and name in excluded) or p.stat(follow_symlinks=False).st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                dirs.remove(name)
        for name in names:
            p = Path(directory)/name
            if p.stat(follow_symlinks=False).st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                findings.append({'file':str(p.relative_to(args.path)),'rule':'linked-file'});continue
            inspect(p.relative_to(args.path).as_posix(),p.read_bytes())
elif zipfile.is_zipfile(args.path):
    with zipfile.ZipFile(args.path) as archive:
        for member in archive.infolist():
            if member.is_dir(): continue
            if Path(member.filename).is_absolute() or '..' in Path(member.filename).parts:
                findings.append({'file':member.filename,'rule':'unsafe-archive-path'})
            inspect(member.filename,archive.read(member))
else:
    inspect(args.path.name,args.path.read_bytes())
report = {'passed':not findings,'fileCount':len(files),'bytes':sum(item['bytes'] for item in files),'findings':findings,'warnings':warnings,'files':files}
if args.report: args.report.write_text(json.dumps(report,indent=2)+'\n','utf8')
print(json.dumps({key:value for key,value in report.items() if key!='files'},indent=2))
raise SystemExit(1 if findings else 0)
