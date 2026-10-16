#!/usr/bin/env python3
"""Read-only Gitleaks history and nonignored source scan; never scan external symlink targets."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], text=True).strip())
tool = os.environ.get('WEALTH_GITLEAKS_BIN') or shutil.which('gitleaks')
if not tool and Path('/workspace/.tools/gitleaks/gitleaks').is_file():
    tool = '/workspace/.tools/gitleaks/gitleaks'
if not tool:
    raise SystemExit('Install an official checksum-verified Gitleaks binary first. See docs/REVIEW_CHECKLIST.md.')
reports = Path(tempfile.mkdtemp(prefix='wealth-secret-reports-'))
common = ['--redact=100', '--report-format=json', '--no-banner', '--no-color', '--ignore-gitleaks-allow']
status = subprocess.run([tool, 'git', str(root), '--log-opts=--all', *common, '--report-path', str(reports/'history.json')]).returncode
names = subprocess.check_output(['git', '-C', str(root), 'ls-files', '-z', '--cached', '--others', '--exclude-standard']).decode().split('\0')
with tempfile.TemporaryDirectory(prefix='wealth-secret-source-') as directory:
    snapshot = Path(directory)
    count = 0
    skipped = 0
    for name in set(filter(None, names)):
        source = root/name
        if source.is_symlink():
            skipped += 1
            continue
        if not source.is_file():
            continue
        if not source.resolve().is_relative_to(root.resolve()):
            raise SystemExit('Refusing to scan a file outside the repository.')
        target = snapshot/name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)
        count += 1
    current = subprocess.run([tool, 'dir', str(snapshot), *common, '--report-path', str(reports/'working.json')]).returncode
    print(f'Nonignored source files scanned: {count}; symlinks skipped: {skipped}. Redacted reports: {reports}')
raise SystemExit(status or current)
