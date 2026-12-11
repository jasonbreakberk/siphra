'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PROJ_ROOT = path.resolve(__dirname, '..');
const ENGINE_CS = path.join(PROJ_ROOT, 'native', 'Siphra.Desktop', 'EngineManager.cs');
const MAINFORM_CS = path.join(PROJ_ROOT, 'native', 'Siphra.Desktop', 'MainForm.cs');
const DESKTOP_CSPROJ = path.join(PROJ_ROOT, 'native', 'Siphra.Desktop', 'Siphra.Desktop.csproj');
const TESTS_CSPROJ = path.join(PROJ_ROOT, 'native', 'Siphra.Desktop.Tests', 'Siphra.Desktop.Tests.csproj');
const TESTS_EXE = path.join(
  PROJ_ROOT,
  'native',
  'Siphra.Desktop.Tests',
  'bin',
  'Release',
  'net8.0-windows',
  'win-x64',
  'Siphra.Desktop.Tests.exe'
);
const NODE_EXE = path.join(PROJ_ROOT, 'node', 'node.exe');
const PKG_SCRIPT = path.join(PROJ_ROOT, 'scripts', 'package-portable.ps1');
const VERIFY_SCRIPT = path.join(PROJ_ROOT, 'scripts', 'verify-portable.ps1');
const RELEASE_ZIP = path.join(PROJ_ROOT, 'release', 'Siphra-Portable-win-x64.zip');
const RELEASE_MANIFEST = path.join(PROJ_ROOT, 'release', 'Siphra-Portable-win-x64.manifest.json');

function runStep(name, fn) {
  try {
    fn();
    console.log(`[PASS] ${name}`);
  } catch (err) {
    console.error(`[FAIL] ${name}: ${err && err.stack ? err.stack : err}`);
    process.exitCode = 1;
  }
}

runStep('Finding #17: EngineManager & MainForm implement graceful POST /api/shutdown before Kill fallback', () => {
  const engineSrc = fs.readFileSync(ENGINE_CS, 'utf8');
  const mainSrc = fs.readFileSync(MAINFORM_CS, 'utf8');

  assert.match(engineSrc, /\/api\/shutdown/);
  assert.match(engineSrc, /SendGracefulShutdownSignalAsync/);
  assert.match(engineSrc, /WaitForExitAsync/);
  assert.match(engineSrc, /GracefulShutdownTimeoutMs\s*=\s*7000/);
  assert.match(mainSrc, /StopOwnedServerAsync/);
  assert.doesNotMatch(mainSrc, /Kill\s*\(/);
});

runStep('Finding #22: EngineManager & MainForm enforce VOLTDM_PORT, health identity, lock verification & HealthCheckTimer auto-restart', () => {
  const engineSrc = fs.readFileSync(ENGINE_CS, 'utf8');
  const mainSrc = fs.readFileSync(MAINFORM_CS, 'utf8');

  assert.match(engineSrc, /psi\.Environment\["VOLTDM_PORT"\]\s*=\s*ExpectedPort\.ToString/);
  assert.match(engineSrc, /ExpectedProduct\s*=\s*"Siphra"/);
  assert.match(engineSrc, /LegacyExpectedProduct\s*=\s*"VoltDM"/);
  assert.match(engineSrc, /ExpectedProtocolVersion\s*=\s*"1\.0"/);
  assert.match(engineSrc, /ParseHealthPayload/);
  assert.match(engineSrc, /voltdm\.lock/);
  assert.match(mainSrc, /HealthCheckTimer/);
  assert.match(mainSrc, /EnsureEngineRunningAsync/);
});

runStep('Finding #40: EngineManager & MainForm restrict root/runtime to AppContext.BaseDirectory and strict Uri.TryCreate navigation', () => {
  const engineSrc = fs.readFileSync(ENGINE_CS, 'utf8');
  const mainSrc = fs.readFileSync(MAINFORM_CS, 'utf8');

  assert.match(engineSrc, /AppContext\.BaseDirectory/);
  assert.match(engineSrc, /IsSafeRegularFile/);
  assert.match(engineSrc, /VerifyManifestEntryIfPresent/);
  assert.doesNotMatch(engineSrc, /Environment\.CurrentDirectory/);
  assert.doesNotMatch(engineSrc, /GetEnvironmentVariable\("PATH"\)/);

  assert.match(mainSrc, /IsAllowedNavigationUri/);
  assert.match(mainSrc, /Uri\.TryCreate/);
  assert.match(mainSrc, /WebResourceRequested/);
  assert.doesNotMatch(mainSrc, /StartsWith\("about:"/);
  assert.doesNotMatch(mainSrc, /StartsWith\(EngineManager\.BaseUrl/);
});

runStep('C# Release build succeeds for Siphra.Desktop.csproj (0 errors)', () => {
  execFileSync('dotnet', ['build', DESKTOP_CSPROJ, '-c', 'Release', '--no-restore'], {
    cwd: PROJ_ROOT,
    stdio: 'pipe',
    encoding: 'utf8'
  });
});

runStep('C# Siphra.Desktop.Tests builds and passes all runtime/security assertions', () => {
  execFileSync('dotnet', ['build', TESTS_CSPROJ, '-c', 'Release', '--no-restore'], {
    cwd: PROJ_ROOT,
    stdio: 'pipe',
    encoding: 'utf8'
  });
  const testsDll = TESTS_EXE.replace(/\.exe$/i, '.dll');
  execFileSync('icacls.exe', [TESTS_EXE, '/setintegritylevel', 'Medium'], { stdio: 'pipe' });
  execFileSync('icacls.exe', [testsDll, '/setintegritylevel', 'Medium'], { stdio: 'pipe' });

  const out = execFileSync(TESTS_EXE, [], {
    cwd: PROJ_ROOT,
    stdio: 'pipe',
    encoding: 'utf8'
  });
  assert.match(out, /0 failed\./);
});

runStep('Finding #23: Patched Node 24.x runtime exists at projects/siphra/node/node.exe (> 24.11.1)', () => {
  assert.ok(fs.existsSync(NODE_EXE), `Missing bundled node.exe at ${NODE_EXE}`);
  const st = fs.lstatSync(NODE_EXE);
  assert.ok(st.isFile() && !st.isSymbolicLink(), 'node/node.exe must be a regular non-symlink file');

  const ver = execFileSync(NODE_EXE, ['-v'], { encoding: 'utf8' }).trim();
  const match = ver.match(/^v(\d+)\.(\d+)\.(\d+)$/);
  assert.ok(match, `Unexpected node -v output: ${ver}`);
  const major = Number(match[1]);
  const minor = Number(match[2]);
  assert.strictEqual(major, 24, `Expected Node 24.x, got ${ver}`);
  assert.ok(minor >= 12, `Expected patched Node 24.x (>= 24.12.0), got ${ver}`);
});

runStep('Finding #23: Portable packaging & verification scripts exist and pass PowerShell syntax check', () => {
  assert.ok(fs.existsSync(PKG_SCRIPT), `Missing ${PKG_SCRIPT}`);
  assert.ok(fs.existsSync(VERIFY_SCRIPT), `Missing ${VERIFY_SCRIPT}`);

  const psCheck = `
    $errs = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile('${PKG_SCRIPT.replace(/'/g, "''")}', [ref]$null, [ref]$errs)
    if ($errs -and $errs.Count -gt 0) { throw "Parse error in package-portable.ps1" }
    [void][System.Management.Automation.Language.Parser]::ParseFile('${VERIFY_SCRIPT.replace(/'/g, "''")}', [ref]$null, [ref]$errs)
    if ($errs -and $errs.Count -gt 0) { throw "Parse error in verify-portable.ps1" }
  `;
  execFileSync('powershell', ['-NoProfile', '-Command', psCheck], { stdio: 'pipe' });

  if (process.env.VOLTDM_VERIFY_RELEASE_ZIP === '1' || fs.existsSync(RELEASE_MANIFEST)) {
    assert.ok(fs.existsSync(RELEASE_ZIP), 'Missing release zip');
    assert.ok(fs.existsSync(RELEASE_MANIFEST), 'Missing release manifest');
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', VERIFY_SCRIPT], {
      cwd: PROJ_ROOT,
      stdio: 'pipe',
      encoding: 'utf8'
    });
  }
});
