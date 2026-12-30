import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

test('Windows setup waits before extracting and never uninstalls during upgrade', () => {
  const code = readFileSync(new URL('./R-File.nsi', import.meta.url), 'utf8')
    .split('Section "R-file"')[1]
    .split('SectionEnd')[0];
  assert.match(
    code,
    /nsExec::Exec .*close-for-update\.ps1.*\r?\n\s+Pop \$0[^]*StrCmp \$0 "0" ready[^]*Abort\s+ready:\s+ClearErrors\s+SetOutPath[^]*File \/r/
  );
  assert.doesNotMatch(code, /Exec.*Uninstall|RMDir|DeleteRegKey/i);
  assert.match(code, /File \/r "\$\{Web\}\\\*"\s+IfErrors[^]*?Abort/);
  assert.match(
    code,
    /WriteRegStr HKCU[^\n]*"DisplayVersion"[^]*?\$EXEPATH == "\$APPDATA\\RClone Manager Tree\\updates\\R-file-Setup\.exe"[^]*?FileWrite \$2 "\$1"[^]*?ExecShell/
  );
});
test(
  'update permits absent and unlocked binaries and refuses an exclusive lock without altering data',
  { skip: process.platform !== 'win32' },
  t => {
    const dir = mkdtempSync(join(tmpdir(), 'R-file test '));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const app = join(dir, 'RCloneTree.exe');
    const run = locked =>
      spawnSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'RemoteSigned',
          '-Command',
          (locked
            ? "$lock=[IO.File]::Open((Join-Path $env:TEST_ROOT 'RCloneTree.exe'),'Open','Read','None');"
            : '') +
            '& ./desktop-tree/close-for-update.ps1 -InstallDir $env:TEST_ROOT -TimeoutSeconds 1; exit $LASTEXITCODE',
        ],
        {
          env: { ...process.env, TEST_ROOT: dir },
          windowsHide: true,
          encoding: 'utf8',
          timeout: 15000,
        }
      );
    for (const locked of [false, true, false]) {
      if (locked) writeFileSync(app, 'existing');
      const result = run(locked);
      assert.equal(result.stderr, '');
      assert.equal(result.status, locked ? 1 : 0);
    }
    assert.equal(readFileSync(app, 'utf8'), 'existing');
  }
);
