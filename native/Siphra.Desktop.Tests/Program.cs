using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Siphra.Desktop;

namespace Siphra.Desktop.Tests;

internal static class Program
{
    private static int _passed;
    private static int _failed;

    private static async Task<int> Main()
    {
        Console.WriteLine("=== Siphra.Desktop Security & Lifecycle Verification Tests (#17, #22, #40) ===");

        RunTest("Finding #40: MainForm.IsAllowedNavigationUri strict validation", TestNavigationPolicy);
        RunTest("Finding #40: Trusted app root & embedded node.exe isolation (no .. traversal / no PATH)", TestTrustedRootAndRuntime);
        RunTest("Finding #40: Manifest SHA-256 verification rejects tampered server/runtime", TestManifestVerification);
        RunTest("Finding #22: EngineManager.ParseHealthPayload rejects non-VoltDM / incomplete payloads", TestHealthPayloadParsing);
        await RunAsyncTest("Finding #22: IsHealthyAsync rejects mismatched lock/identity and accepts matching lock", TestHealthLockValidationAsync);
        await RunAsyncTest("Finding #17 & #22: Real process launch with VOLTDM_PORT, identity match, and graceful POST /api/shutdown", TestRealProcessGracefulShutdownAsync);
        await RunAsyncTest("Finding #17: Timeout fallback kills unresponsive engine process after grace window", TestShutdownTimeoutFallbackKillAsync);
        await RunAsyncTest("Finding #22: Auto-restart relaunches crashed owned engine process cleanly", TestCrashRecoveryAutoRestartAsync);
        RunTest("Finding #40: IsLoopbackEngineHttpUri restricts WebResourceRequested token header strictly", TestTokenHeaderOriginPolicy);
        RunTest("Finding #22: ReadAdminApiToken prefers VOLTDM_API_TOKEN over data/settings.json", TestTokenPrecedence);

        Console.WriteLine($"Summary: {_passed} passed, {_failed} failed.");
        return _failed == 0 ? 0 : 1;
    }

    private static void RunTest(string name, Action test)
    {
        try
        {
            test();
            _passed++;
            Console.WriteLine($"[PASS] {name}");
        }
        catch (Exception ex)
        {
            _failed++;
            Console.WriteLine($"[FAIL] {name}: {ex.Message}");
        }
    }

    private static async Task RunAsyncTest(string name, Func<Task> test)
    {
        try
        {
            await test();
            _passed++;
            Console.WriteLine($"[PASS] {name}");
        }
        catch (Exception ex)
        {
            _failed++;
            Console.WriteLine($"[FAIL] {name}: {ex}");
        }
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    private static void TestNavigationPolicy()
    {
        Assert(MainForm.IsAllowedNavigationUri("http://127.0.0.1:45780/", 45780), "Expected loopback root to be allowed");
        Assert(MainForm.IsAllowedNavigationUri("http://127.0.0.1:45780/index.html?view=all", 45780), "Expected loopback path to be allowed");
        Assert(MainForm.IsAllowedNavigationUri("about:blank", 45780), "Expected about:blank to be allowed");

        string[] blocked =
        {
            "http://127.0.0.1:45780.evil.com/",
            "http://127.0.0.1.evil.com:45780/",
            "http://evil@127.0.0.1:45780/",
            "http://localhost:45780/",
            "http://127.0.0.1:45781/",
            "https://127.0.0.1:45780/",
            "about:srcdoc",
            "about:settings",
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
            "",
            "   "
        };

        foreach (string uri in blocked)
        {
            Assert(!MainForm.IsAllowedNavigationUri(uri, 45780), $"URI should be blocked: '{uri}'");
        }
    }

    private static void TestTrustedRootAndRuntime()
    {
        string tempRoot = CreateTempDir();
        try
        {
            string parentSrc = Path.Combine(tempRoot, "src", "server");
            string parentNode = Path.Combine(tempRoot, "node");
            string childDir = Path.Combine(tempRoot, "sub", "nested");
            Directory.CreateDirectory(parentSrc);
            Directory.CreateDirectory(parentNode);
            Directory.CreateDirectory(childDir);

            File.WriteAllText(Path.Combine(parentSrc, "index.js"), "// test server");
            File.WriteAllText(Path.Combine(parentNode, "node.exe"), "fake-node");

            string? resolvedChild = EngineManager.ResolveProjectRoot(trustedRootOverride: childDir, devModeOverride: false);
            Assert(resolvedChild == null, "ResolveProjectRoot must NOT walk up '..' directories in release mode");

            string? resolvedRoot = EngineManager.ResolveProjectRoot(trustedRootOverride: tempRoot, devModeOverride: false);
            Assert(string.Equals(resolvedRoot, tempRoot.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase),
                "ResolveProjectRoot should accept direct trusted root");

            string? resolvedNode = EngineManager.ResolveNodeExecutable(tempRoot, devModeOverride: false);
            Assert(string.Equals(resolvedNode, Path.Combine(tempRoot, "node", "node.exe"), StringComparison.OrdinalIgnoreCase),
                "ResolveNodeExecutable should return embedded node\\node.exe");

            File.Delete(Path.Combine(parentNode, "node.exe"));
            string? missingNode = EngineManager.ResolveNodeExecutable(tempRoot, devModeOverride: false);
            Assert(missingNode == null, "ResolveNodeExecutable must NOT fall back to system/PATH node.exe when devMode is false");
        }
        finally
        {
            SafeDeleteDir(tempRoot);
        }
    }

    private static void TestManifestVerification()
    {
        string tempRoot = CreateTempDir();
        try
        {
            string serverDir = Path.Combine(tempRoot, "src", "server");
            string nodeDir = Path.Combine(tempRoot, "node");
            Directory.CreateDirectory(serverDir);
            Directory.CreateDirectory(nodeDir);

            string serverFile = Path.Combine(serverDir, "index.js");
            string nodeFile = Path.Combine(nodeDir, "node.exe");
            File.WriteAllText(serverFile, "console.log('valid');");
            File.WriteAllText(nodeFile, "valid-node-bytes");

            var manifest = new
            {
                files = new Dictionary<string, string>
                {
                    ["src/server/index.js"] = Sha256Hex(serverFile),
                    ["node/node.exe"] = Sha256Hex(nodeFile)
                }
            };
            File.WriteAllText(Path.Combine(tempRoot, "manifest.sha256.json"), JsonSerializer.Serialize(manifest));

            Assert(EngineManager.ResolveProjectRoot(tempRoot, false) != null, "Valid manifest should pass");
            Assert(EngineManager.ResolveNodeExecutable(tempRoot, false) != null, "Valid node manifest should pass");

            // Tamper with server file
            File.WriteAllText(serverFile, "console.log('tampered');");
            Assert(EngineManager.ResolveProjectRoot(tempRoot, false) == null, "Tampered server file must be rejected");
        }
        finally
        {
            SafeDeleteDir(tempRoot);
        }
    }

    private static void TestHealthPayloadParsing()
    {
        Assert(EngineManager.ParseHealthPayload("{ \"ok\": true }") == null, "Plain 200 ok JSON must fail");
        Assert(EngineManager.ParseHealthPayload("{ \"product\": \"VoltDM\", \"protocolVersion\": \"1.0\", \"instanceId\": \"a\", \"pid\": 12 }") == null, "Missing ok:true must fail");
        Assert(EngineManager.ParseHealthPayload("{ \"ok\": false, \"product\": \"VoltDM\", \"protocolVersion\": \"1.0\", \"instanceId\": \"a\", \"pid\": 12 }") == null, "ok:false must fail");
        Assert(EngineManager.ParseHealthPayload("{ \"ok\": true, \"product\": \"Other\", \"protocolVersion\": \"1.0\", \"instanceId\": \"a\", \"pid\": 12 }") == null, "Wrong product must fail");
        Assert(EngineManager.ParseHealthPayload("{ \"ok\": true, \"product\": \"VoltDM\", \"protocolVersion\": \"2.0\", \"instanceId\": \"a\", \"pid\": 12 }") == null, "Wrong protocolVersion must fail");
        Assert(EngineManager.ParseHealthPayload("{ \"ok\": true, \"product\": \"VoltDM\", \"protocolVersion\": \"1.0\", \"instanceId\": \"\", \"pid\": 12 }") == null, "Empty instanceId must fail");
        Assert(EngineManager.ParseHealthPayload("{ \"ok\": true, \"product\": \"VoltDM\", \"protocolVersion\": \"1.0\", \"instanceId\": \"abc\", \"pid\": 0 }") == null, "Zero pid must fail");

        var parsedLegacy = EngineManager.ParseHealthPayload("{ \"ok\": true, \"product\": \"VoltDM\", \"protocolVersion\": \"1.0\", \"instanceId\": \"inst-99\", \"pid\": 4242 }");
        Assert(parsedLegacy != null && parsedLegacy.InstanceId == "inst-99" && parsedLegacy.Pid == 4242, "Valid VoltDM payload must parse");

        var parsedSiphra = EngineManager.ParseHealthPayload("{ \"ok\": true, \"product\": \"Siphra\", \"protocolVersion\": \"1.0\", \"instanceId\": \"inst-100\", \"pid\": 4343 }");
        Assert(parsedSiphra != null && parsedSiphra.InstanceId == "inst-100" && parsedSiphra.Pid == 4343, "Valid Siphra payload must parse");
    }

    private static async Task TestHealthLockValidationAsync()
    {
        string tempRoot = CreateTempDir();
        try
        {
            Directory.CreateDirectory(Path.Combine(tempRoot, "src", "server"));
            Directory.CreateDirectory(Path.Combine(tempRoot, "data"));
            File.WriteAllText(Path.Combine(tempRoot, "src", "server", "index.js"), "// stub");

            int currentPid = Environment.ProcessId;
            string responseBody = $"{{\"ok\":true,\"product\":\"VoltDM\",\"protocolVersion\":\"1.0\",\"instanceId\":\"inst-match\",\"pid\":{currentPid}}}";

            var handler = new StubHttpHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(responseBody, Encoding.UTF8, "application/json")
            });

            using var mgr = new EngineManager(port: 45991, trustedRootOverride: tempRoot, devModeOverride: false, httpHandler: handler);

            // No lock file yet -> must reject unowned instance
            Assert(!await mgr.IsHealthyAsync(), "Must reject health when voltdm.lock does not exist");

            // Mismatched instanceId in lock file -> must reject
            File.WriteAllText(Path.Combine(tempRoot, "data", "voltdm.lock"),
                JsonSerializer.Serialize(new { pid = currentPid, instanceId = "other-instance", port = 45991 }));
            Assert(!await mgr.IsHealthyAsync(), "Must reject health when instanceId mismatches lock");

            // Matching lock file -> must accept
            File.WriteAllText(Path.Combine(tempRoot, "data", "voltdm.lock"),
                JsonSerializer.Serialize(new { pid = currentPid, instanceId = "inst-match", port = 45991 }));
            Assert(await mgr.IsHealthyAsync(), "Must accept health when lock pid/instanceId/port match");
        }
        finally
        {
            SafeDeleteDir(tempRoot);
        }
    }

    private static async Task TestRealProcessGracefulShutdownAsync()
    {
        string? systemNode = FindSystemNode();
        Assert(systemNode != null, "System node.exe needed for real child-process test");

        string tempRoot = CreateTempDir();
        try
        {
            Directory.CreateDirectory(Path.Combine(tempRoot, "src", "server"));
            Directory.CreateDirectory(Path.Combine(tempRoot, "node"));
            Directory.CreateDirectory(Path.Combine(tempRoot, "data"));

            File.Copy(systemNode!, Path.Combine(tempRoot, "node", "node.exe"), overwrite: true);

            string token = "test-admin-token-0123456789abcdef";
            File.WriteAllText(Path.Combine(tempRoot, "data", "settings.json"),
                JsonSerializer.Serialize(new { apiToken = token }));

            int port = GetFreePort();
            string serverScript = $$"""
                const http = require('http');
                const fs = require('fs');
                const path = require('path');
                const port = Number(process.env.VOLTDM_PORT);
                if (!port || port !== {{port}}) process.exit(42);
                const dataDir = path.join(__dirname, '..', '..', 'data');
                const instanceId = 'real-proc-inst-1';
                fs.writeFileSync(path.join(dataDir, 'voltdm.lock'), JSON.stringify({ pid: process.pid, instanceId, port }));
                const srv = http.createServer((req, res) => {
                  if (req.method === 'GET' && req.url === '/api/health') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: true, product: 'VoltDM', protocolVersion: '1.0', instanceId, pid: process.pid }));
                    return;
                  }
                  if (req.method === 'POST' && req.url === '/api/shutdown') {
                    if (req.headers['x-voltdm-token'] !== '{{token}}') {
                      res.writeHead(401);
                      res.end('unauthorized');
                      return;
                    }
                    fs.writeFileSync(path.join(dataDir, 'shutdown-called.txt'), 'graceful');
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: true, shuttingDown: true }));
                    setTimeout(() => { srv.close(() => process.exit(0)); }, 150);
                    return;
                  }
                  res.writeHead(404);
                  res.end();
                });
                srv.listen(port, '127.0.0.1');
                """;
            File.WriteAllText(Path.Combine(tempRoot, "src", "server", "index.js"), serverScript);

            using var mgr = new EngineManager(port: port, trustedRootOverride: tempRoot, devModeOverride: false);
            var (ok, err) = await mgr.EnsureRunningAsync();
            Assert(ok, $"EnsureRunningAsync failed: {err}");
            Assert(mgr.ActiveInstanceId == "real-proc-inst-1", "ActiveInstanceId mismatch");
            Assert(mgr.ActivePid.HasValue && mgr.ActivePid.Value > 0, "ActivePid missing");

            await mgr.StopOwnedServerAsync(5000);
            Assert(File.Exists(Path.Combine(tempRoot, "data", "shutdown-called.txt")),
                "POST /api/shutdown with X-VoltDM-Token was not invoked before stopping");
            Assert(!await mgr.IsHealthyAsync(), "Server should no longer be healthy after shutdown");
        }
        finally
        {
            SafeDeleteDir(tempRoot);
        }
    }

    private static async Task TestShutdownTimeoutFallbackKillAsync()
    {
        string? systemNode = FindSystemNode();
        Assert(systemNode != null, "System node.exe needed for timeout fallback test");

        string tempRoot = CreateTempDir();
        try
        {
            Directory.CreateDirectory(Path.Combine(tempRoot, "src", "server"));
            Directory.CreateDirectory(Path.Combine(tempRoot, "node"));
            Directory.CreateDirectory(Path.Combine(tempRoot, "data"));

            File.Copy(systemNode!, Path.Combine(tempRoot, "node", "node.exe"), overwrite: true);
            File.WriteAllText(Path.Combine(tempRoot, "data", "settings.json"),
                JsonSerializer.Serialize(new { apiToken = "tok-1234567890123456" }));

            int port = GetFreePort();
            string serverScript = """
                const http = require('http');
                const fs = require('fs');
                const path = require('path');
                const port = Number(process.env.VOLTDM_PORT);
                const dataDir = path.join(__dirname, '..', '..', 'data');
                const instanceId = 'hung-proc-inst';
                fs.writeFileSync(path.join(dataDir, 'voltdm.lock'), JSON.stringify({ pid: process.pid, instanceId, port }));
                const srv = http.createServer((req, res) => {
                  if (req.method === 'GET' && req.url === '/api/health') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: true, product: 'VoltDM', protocolVersion: '1.0', instanceId, pid: process.pid }));
                    return;
                  }
                  if (req.method === 'POST' && req.url === '/api/shutdown') {
                    // Simulate hung shutdown that ignores signal
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end('{"ok":true}');
                    return;
                  }
                  res.writeHead(404);
                  res.end();
                });
                srv.listen(port, '127.0.0.1');
                """;
            File.WriteAllText(Path.Combine(tempRoot, "src", "server", "index.js"), serverScript);

            using var mgr = new EngineManager(port: port, trustedRootOverride: tempRoot, devModeOverride: false);
            var (ok, err) = await mgr.EnsureRunningAsync();
            Assert(ok, $"EnsureRunningAsync failed: {err}");

            int? pid = mgr.ActivePid;
            Assert(pid.HasValue, "Expected active PID");

            await mgr.StopOwnedServerAsync(1200);
            Assert(!IsPidAlive(pid!.Value), "Hung server process should have been force-killed after grace timeout");
        }
        finally
        {
            SafeDeleteDir(tempRoot);
        }
    }

    private static bool IsPidAlive(int pid)
    {
        try
        {
            using var p = System.Diagnostics.Process.GetProcessById(pid);
            return !p.HasExited;
        }
        catch
        {
            return false;
        }
    }

    private static async Task TestCrashRecoveryAutoRestartAsync()
    {
        string? systemNode = FindSystemNode();
        Assert(systemNode != null, "System node.exe needed for crash recovery test");

        string tempRoot = CreateTempDir();
        try
        {
            Directory.CreateDirectory(Path.Combine(tempRoot, "src", "server"));
            Directory.CreateDirectory(Path.Combine(tempRoot, "node"));
            Directory.CreateDirectory(Path.Combine(tempRoot, "data"));

            File.Copy(systemNode!, Path.Combine(tempRoot, "node", "node.exe"), overwrite: true);
            string token = "crash-recovery-token-1234567890";
            File.WriteAllText(Path.Combine(tempRoot, "data", "settings.json"),
                JsonSerializer.Serialize(new { apiToken = token }));

            int port = GetFreePort();
            string serverScript = $$"""
                const http = require('http');
                const fs = require('fs');
                const path = require('path');
                const port = Number(process.env.VOLTDM_PORT);
                const dataDir = path.join(__dirname, '..', '..', 'data');
                const instanceId = 'inst-' + process.pid;
                fs.writeFileSync(path.join(dataDir, 'voltdm.lock'), JSON.stringify({ pid: process.pid, instanceId, port }));
                const srv = http.createServer((req, res) => {
                  if (req.method === 'GET' && req.url === '/api/health') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: true, product: 'VoltDM', protocolVersion: '1.0', instanceId, pid: process.pid }));
                    return;
                  }
                  if (req.method === 'POST' && req.url === '/api/shutdown') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end('{"ok":true}');
                    setTimeout(() => srv.close(() => process.exit(0)), 50);
                    return;
                  }
                  res.writeHead(404);
                  res.end();
                });
                srv.listen(port, '127.0.0.1');
                """;
            File.WriteAllText(Path.Combine(tempRoot, "src", "server", "index.js"), serverScript);

            using var mgr = new EngineManager(port: port, trustedRootOverride: tempRoot, devModeOverride: false);
            var (ok1, err1) = await mgr.EnsureRunningAsync();
            Assert(ok1, $"Initial launch failed: {err1}");
            int firstPid = mgr.ActivePid!.Value;

            // Simulate sudden engine crash
            using (var proc = System.Diagnostics.Process.GetProcessById(firstPid))
            {
                proc.Kill(entireProcessTree: true);
                proc.WaitForExit(3000);
            }

            Assert(mgr.IsServerProcessExited, "IsServerProcessExited should be true after crash");
            Assert(!await mgr.IsHealthyAsync(), "IsHealthyAsync should return false after crash");

            // HealthCheckTimer calls EnsureRunningAsync -> must restart with new PID
            var (ok2, err2) = await mgr.EnsureRunningAsync();
            Assert(ok2, $"Auto-restart failed: {err2}");
            Assert(mgr.ActivePid.HasValue && mgr.ActivePid.Value != firstPid, "Restarted engine should have a new PID");
            Assert(await mgr.IsHealthyAsync(), "Restarted engine should pass identity health check");

            await mgr.StopOwnedServerAsync(4000);
        }
        finally
        {
            SafeDeleteDir(tempRoot);
        }
    }

    private static void TestTokenHeaderOriginPolicy()
    {
        Assert(MainForm.IsLoopbackEngineHttpUri("http://127.0.0.1:45780/api/auth/session", 45780),
            "Exact loopback engine URL should receive token header");
        Assert(!MainForm.IsLoopbackEngineHttpUri("http://localhost:45780/api/auth/session", 45780),
            "localhost must not receive desktop token header when engine is 127.0.0.1");
        Assert(!MainForm.IsLoopbackEngineHttpUri("http://127.0.0.1:45781/api/auth/session", 45780),
            "Different port must not receive desktop token header");
        Assert(!MainForm.IsLoopbackEngineHttpUri("https://127.0.0.1:45780/api/auth/session", 45780),
            "Different scheme must not receive desktop token header");
        Assert(!MainForm.IsLoopbackEngineHttpUri("http://127.0.0.1:45780.evil.com/api", 45780),
            "Lookalike host must not receive desktop token header");
    }

    private static void TestTokenPrecedence()
    {
        string tempRoot = CreateTempDir();
        string? prev = Environment.GetEnvironmentVariable("VOLTDM_API_TOKEN");
        try
        {
            Directory.CreateDirectory(Path.Combine(tempRoot, "data"));
            File.WriteAllText(Path.Combine(tempRoot, "data", "settings.json"),
                JsonSerializer.Serialize(new { apiToken = "settings-token-abc" }));

            Environment.SetEnvironmentVariable("VOLTDM_API_TOKEN", null);
            Assert(EngineManager.ReadAdminApiToken(tempRoot) == "settings-token-abc",
                "Should fall back to settings.json when VOLTDM_API_TOKEN is unset");

            Environment.SetEnvironmentVariable("VOLTDM_API_TOKEN", "env-token-xyz-123456");
            Assert(EngineManager.ReadAdminApiToken(tempRoot) == "env-token-xyz-123456",
                "VOLTDM_API_TOKEN must take precedence over settings.json");
        }
        finally
        {
            Environment.SetEnvironmentVariable("VOLTDM_API_TOKEN", prev);
            SafeDeleteDir(tempRoot);
        }
    }

    private static string? FindSystemNode()
    {
        string[] candidates =
        {
            @"C:\Program Files\nodejs\node.exe",
            @"C:\Program Files (x86)\nodejs\node.exe"
        };
        foreach (string c in candidates)
        {
            if (File.Exists(c)) return c;
        }
        return null;
    }

    private static int GetFreePort()
    {
        using var l = new TcpListener(IPAddress.Loopback, 0);
        l.Start();
        return ((IPEndPoint)l.LocalEndpoint).Port;
    }

    private static string Sha256Hex(string path)
    {
        using var sha = SHA256.Create();
        using var fs = File.OpenRead(path);
        return Convert.ToHexString(sha.ComputeHash(fs)).ToLowerInvariant();
    }

    private static string CreateTempDir()
    {
        string dir = Path.Combine(Path.GetTempPath(), "voltdm-desktop-tests-" + Guid.NewGuid().ToString("N")[..8]);
        Directory.CreateDirectory(dir);
        return dir;
    }

    private static void SafeDeleteDir(string dir)
    {
        for (int i = 0; i < 5; i++)
        {
            try
            {
                if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
                return;
            }
            catch
            {
                Thread.Sleep(150);
            }
        }
    }

    private sealed class StubHttpHandler : HttpMessageHandler
    {
        private readonly Func<HttpRequestMessage, HttpResponseMessage> _responder;

        public StubHttpHandler(Func<HttpRequestMessage, HttpResponseMessage> responder)
        {
            _responder = responder;
        }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            return Task.FromResult(_responder(request));
        }
    }
}
