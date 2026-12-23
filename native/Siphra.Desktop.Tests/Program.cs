using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;
using Siphra.Desktop;
using Shell = Siphra.Desktop.Program;

namespace Siphra.Desktop.Tests;

internal static class Program
{
    private static int _passed;
    private static int _failed;

    private static async Task<int> Main()
    {
        Console.WriteLine("=== Siphra.Desktop Security & Lifecycle Verification Tests (#17, #22, #40) ===");

        RunTest("Finding #40: MainForm.IsAllowedNavigationUri strict validation", TestNavigationPolicy);
        RunTest("Confirmation popup URL and navigation policy", TestPopupUrl);
        RunTest("Confirmation popup desktop message allowlist", TestPopupMessages);
        RunTest("Confirmation popup cancel, reopen-deferral, and nav-failure lifecycle guards", TestPopupLifecycleGuards);
        RunTest("Finding #40: Trusted app root & embedded node.exe isolation (no .. traversal / no PATH)", TestTrustedRootAndRuntime);
        RunTest("Finding #40: Manifest SHA-256 verification rejects tampered server/runtime", TestManifestVerification);
        RunTest("Finding #22: EngineManager.ParseHealthPayload rejects non-VoltDM / incomplete payloads", TestHealthPayloadParsing);
        await RunAsyncTest("Finding #22: IsHealthyAsync rejects mismatched lock/identity and accepts matching lock", TestHealthLockValidationAsync);
        await RunAsyncTest("Finding #17 & #22: Real process launch with VOLTDM_PORT, identity match, and graceful POST /api/shutdown", TestRealProcessGracefulShutdownAsync);
        await RunAsyncTest("Finding #17: Timeout fallback kills unresponsive engine process after grace window", TestShutdownTimeoutFallbackKillAsync);
        await RunAsyncTest("Finding #22: Auto-restart relaunches crashed owned engine process cleanly", TestCrashRecoveryAutoRestartAsync);
        RunTest("Finding #40: IsLoopbackEngineHttpUri restricts WebResourceRequested token header strictly", TestTokenHeaderOriginPolicy);
        RunTest("Finding #22: ReadAdminApiToken prefers VOLTDM_API_TOKEN over data/settings.json", TestTokenPrecedence);

        RunTest("Tray tooltip and desktop release versions", TestDesktopVersion);
        RunTest("CLI HTTP(S) validation and exact length boundary", TestCliUrls);
        RunTest("Dialog receives a JSON literal without executable URL text", TestDialogScript);
        await RunAsyncTest("Local pipe forwards URLs intact and rejects invalid arguments", TestUrlPipeAsync);
        await RunAsyncTest("URL forwarding retries startup and tolerates a stalled client", TestBusyUrlPipeAsync);
        RunTest("Tray counts and safe 63-character limit", TestTrayTooltip);
        await RunAsyncTest("Tray commands authenticate loopback POSTs and handle failures", TestTrayCommandsAsync);
        Console.WriteLine($"Summary: {_passed} passed, {_failed} failed.");
        return _failed == 0 ? 0 : 1;
    }

    private static void TestPopupUrl()
    {
        const string origin = "http://127.0.0.1:45780";
        foreach (var suffix in new[] { "", "/", "///" })
        {
            var url = ConfirmPopupForm.BuildPopupUrl(origin + suffix);
            Assert(url == "http://127.0.0.1:45780/?popup=confirm", url);
            Assert(MainForm.IsAllowedNavigationUri(url, 45780), "Popup navigation blocked");
            Assert(!MainForm.IsAllowedNavigationUri(url, 45781), "Wrong port allowed");
        }
        foreach (var invalid in new[] { "", " \t " })
        {
            try { ConfirmPopupForm.BuildPopupUrl(invalid); }
            catch (ArgumentException) { continue; }
            throw new Exception("Blank base URL accepted");
        }
    }

    private static void TestPopupMessages()
    {
        foreach (var type in new[] { "openConfirmPopup", "focusWindow", "confirmPopupReady", "confirmPopupEmpty" })
        {
            foreach (var json in new[] { JsonSerializer.Serialize(type), JsonSerializer.Serialize(new { type }),
                         JsonSerializer.Serialize(new { type, id = "p-123" }) })
                Assert(ConfirmPopupForm.ParseDesktopMessageType(json) == type, json);
        }
        foreach (var json in new string?[]
        {
            null, "", " \t ", "{broken", "null", "123", "{}", "{\"type\":123}",
            "{\"type\":\"unknown\"}", "\"siphra:dark\"", "[\"tray\",1,2]"
        })
            Assert(ConfirmPopupForm.ParseDesktopMessageType(json) == null, $"Unexpected message accepted: {json}");
    }

    private static void TestPopupLifecycleGuards()
    {
        // Multi-pending X-close: advancing to next item must stay open; timeout must force-close; already resolved/disposed must not force-close.
        Assert(!ConfirmPopupForm.ShouldForceCloseAfterCancel(PopupCancelOutcome.AdvancedToNext, isDisposed: false, isResolved: false),
            "Advancing to next pending item must keep popup open");
        Assert(ConfirmPopupForm.ShouldForceCloseAfterCancel(PopupCancelOutcome.TimedOut, isDisposed: false, isResolved: false),
            "Timed-out cancel must force-close so user is never trapped");
        Assert(!ConfirmPopupForm.ShouldForceCloseAfterCancel(PopupCancelOutcome.Empty, isDisposed: false, isResolved: true),
            "Resolved empty cancel should not trigger redundant ForceClose");
        Assert(!ConfirmPopupForm.ShouldForceCloseAfterCancel(PopupCancelOutcome.TimedOut, isDisposed: true, isResolved: false),
            "Disposed popup must not call ForceClose");

        // Close-vs-reopen race guard: any closing/resolved/cancel-in-progress/disposed state must defer reopen until FormClosed.
        Assert(!ConfirmPopupForm.ShouldDeferPopupReopen(false, false, false, false, false, false),
            "Active open popup should not defer reopen");
        Assert(ConfirmPopupForm.ShouldDeferPopupReopen(true, false, false, false, false, false),
            "Resolved popup must defer reopen");
        Assert(ConfirmPopupForm.ShouldDeferPopupReopen(false, true, false, false, false, false),
            "Force-closing popup must defer reopen");
        Assert(ConfirmPopupForm.ShouldDeferPopupReopen(false, false, true, false, false, false),
            "Scheduled-close popup must defer reopen");
        Assert(ConfirmPopupForm.ShouldDeferPopupReopen(false, false, false, true, false, false),
            "Cancel-in-progress popup must defer reopen");
        Assert(ConfirmPopupForm.ShouldDeferPopupReopen(false, false, false, false, true, false),
            "Disposed popup must defer reopen");

        // Delayed confirmPopupReady guard: ignore once closing/resolved/disposed so queued reopen is never cleared.
        Assert(ConfirmPopupForm.ShouldHandlePopupReady(false, false, false, false, false),
            "Active popup must handle confirmPopupReady");
        Assert(!ConfirmPopupForm.ShouldHandlePopupReady(true, false, false, false, false),
            "Resolved popup must ignore delayed confirmPopupReady");
        Assert(!ConfirmPopupForm.ShouldHandlePopupReady(false, true, false, false, false),
            "Force-closing popup must ignore delayed confirmPopupReady");
        Assert(!ConfirmPopupForm.ShouldHandlePopupReady(false, false, true, false, false),
            "Closing popup must ignore delayed confirmPopupReady");
        Assert(!ConfirmPopupForm.ShouldHandlePopupReady(false, false, false, true, false),
            "Disposed popup must ignore delayed confirmPopupReady");

        // NavigationCompleted failure fallback: close on real load failure, stay open on successful load or cancelled external nav on loopback page.
        Assert(!ConfirmPopupForm.ShouldCloseOnNavigationCompleted(true, CoreWebView2WebErrorStatus.Unknown, "http://127.0.0.1:45780/?popup=confirm", 45780),
            "Successful navigation must not close popup");
        Assert(ConfirmPopupForm.ShouldCloseOnNavigationCompleted(false, CoreWebView2WebErrorStatus.CannotConnect, "http://127.0.0.1:45780/?popup=confirm", 45780),
            "Failed loopback load must close popup instead of hanging blank");
        Assert(ConfirmPopupForm.ShouldCloseOnNavigationCompleted(false, CoreWebView2WebErrorStatus.OperationCanceled, "about:blank", 45780),
            "Cancelled initial navigation off loopback must close popup");
        Assert(!ConfirmPopupForm.ShouldCloseOnNavigationCompleted(false, CoreWebView2WebErrorStatus.OperationCanceled, "http://127.0.0.1:45780/?popup=confirm", 45780),
            "Blocked external link cancellation on live loopback popup must keep popup open");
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

    private static void TestCliUrls()
    {
        string limit = "https://example.com/".PadRight(4096, 'a');
        foreach (string url in new[] { "http://localhost:8080/", "HTTPS://example.com/file.zip?x=1&y=%20#part",
                     "https://[::1]/file", limit })
            Assert(Shell.IsDownloadUrl(url), "Valid HTTP(S) URL rejected");
        foreach (string? url in new string?[] { null, "", "--tray", "javascript:alert(1)", "file:///C:/test.zip",
                     "ftp://example.org", "//example.org", "https://", "https://bad host/", "http://host:99999/",
                     "https://example.org/a\rb", "https://example.org/\n", "https://example.org/\t",
                     "https://example.org/\0", "https://example.org/\u007f", "https://example.org/\u0085",
                     " https://example.org", "https://example.org/\\x", limit + "a" })
            Assert(!Shell.IsDownloadUrl(url), "Invalid CLI argument accepted");
    }

    private static void TestDialogScript()
    {
        const string url = "https://example.com/');alert(1);//?a=1&b=2";
        string script = MainForm.AddDialogScript(url);
        Assert(script.Contains(JsonSerializer.Serialize(url)), "Expected JSON-encoded argument");
        Assert(!script.Contains(url), "Raw URL embedded in script");
        Assert(MainForm.AddDialogScript(null).Contains("const url = null;"), "Tray action should leave input alone");
    }

    private static async Task TestUrlPipeAsync()
    {
        string name = "Siphra.Test." + Guid.NewGuid().ToString("N");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(6));
        var received = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var listener = Shell.ListenForUrlsAsync(name, url => received.TrySetResult(url), timeout.Token);
        try
        {
            Assert(!await Shell.ForwardUrlAsync(name, "javascript:alert(1)"), "Unsafe scheme forwarded");
            string url = "https://example.com/ç?token=a%2Fb&x=2#".PadRight(4096, 'z');
            Assert(await Shell.ForwardUrlAsync(name, url), "Pipe write failed");
            Assert(await received.Task.WaitAsync(timeout.Token) == url, "URL changed during forwarding");
        }
        finally
        {
            timeout.Cancel();
            await listener;
        }
    }

    private static async Task TestBusyUrlPipeAsync()
    {
        string name = "Siphra.Test." + Guid.NewGuid().ToString("N");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var urls = Enumerable.Range(0, 13).Select(i => $"https://example.com/{i}").ToArray();
        var received = new System.Collections.Concurrent.ConcurrentBag<string>();
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var first = Shell.ForwardUrlAsync(name, urls[0]);
        await Task.Delay(500, timeout.Token);
        var listener = Shell.ListenForUrlsAsync(name, url =>
        {
            received.Add(url);
            if (received.Count == urls.Length) ready.TrySetResult();
        }, timeout.Token);
        try
        {
            Assert(await first, "Did not retry after initial connect timeout");
            using var stalled = new System.IO.Pipes.NamedPipeClientStream(".", name, System.IO.Pipes.PipeDirection.Out);
            await stalled.ConnectAsync(timeout.Token);
            var writes = await Task.WhenAll(urls.Skip(1).Select(url => Shell.ForwardUrlAsync(name, url)));
            Assert(writes.All(ok => ok), "Concurrent write failed");
            await ready.Task.WaitAsync(TimeSpan.FromMilliseconds(1500));
            Assert(received.Order().SequenceEqual(urls.Order()), "Missing or duplicate URLs");
        }
        finally
        {
            timeout.Cancel();
            await listener;
        }
    }

    private static void TestTrayTooltip()
    {
        Assert(MainForm.FormatTrayTooltip(0, 0) == MainForm.TrayTooltip, "Idle tooltip changed");
        Assert(MainForm.FormatTrayTooltip(2, 7) == MainForm.TrayTooltip + " | 2 aktif, 7 sırada", "Wrong counts");
        Assert(MainForm.FormatTrayTooltip(0, 1).Contains("1 sırada"), "Queued-only state missing");
        Assert(MainForm.FormatTrayTooltip(int.MaxValue, int.MaxValue).Length <= 63, "Status overflow");
        string boundary = new string('x', 63);
        Assert(MainForm.ClampTooltip(boundary) == boundary, "Exact limit truncated");
        Assert(MainForm.ClampTooltip(boundary + "more") == boundary, "Long tooltip not clamped");
        Assert(MainForm.ClampTooltip(boundary[..62] + "\U00010400") == boundary[..62], "Split UTF-16 pair");
    }

    private static void TestDesktopVersion()
    {
        var assembly = typeof(MainForm).Assembly;
        Assert(MainForm.TrayTooltip == "Siphra v0.2.0-beta", "Unexpected tray version");
        Assert(assembly.GetName().Version?.ToString() == "0.2.0.0", "Unexpected assembly version");
        Assert(assembly.GetCustomAttribute<AssemblyFileVersionAttribute>()?.Version == "0.2.0.0", "Unexpected file version");
    }

    private static async Task TestTrayCommandsAsync()
    {
        string root = CreateTempDir();
        string? previous = Environment.GetEnvironmentVariable("SIPHRA_API_TOKEN");
        string? legacy = Environment.GetEnvironmentVariable("VOLTDM_API_TOKEN");
        try
        {
            const string token = "tray-test-token-012345";
            Environment.SetEnvironmentVariable("SIPHRA_API_TOKEN", token);
            Environment.SetEnvironmentVariable("VOLTDM_API_TOKEN", null);
            Directory.CreateDirectory(Path.Combine(root, "src", "server"));
            File.WriteAllText(Path.Combine(root, "src", "server", "index.js"), "// stub");
            Directory.CreateDirectory(Path.Combine(root, "data"));
            string lockPath = Path.Combine(root, "data", "siphra.lock");
            var identity = new { pid = Environment.ProcessId, instanceId = "tray", port = 45992,
                product = "Siphra", protocolVersion = "1.0", ok = true };
            string health = JsonSerializer.Serialize(identity);
            File.WriteAllText(lockPath, health);
            var posts = new List<string>();
            using var handler = new StubHttpHandler(req =>
            {
                if (req.Method == HttpMethod.Get)
                {
                    Assert(!req.Headers.Contains("X-Siphra-Token"), "Health probe must be anonymous");
                    return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(health) };
                }
                posts.Add(req.RequestUri!.AbsoluteUri);
                Assert(req.Method == HttpMethod.Post, "Expected POST");
                Assert(req.Headers.GetValues("X-Siphra-Token").Single() == token, "Wrong admin token");
                Assert(req.Headers.GetValues("X-Siphra-Client").Single() == "siphra-desktop", "Wrong client");
                return posts.Count switch
                {
                    3 => new HttpResponseMessage(HttpStatusCode.Forbidden),
                    4 => throw new HttpRequestException("Offline"),
                    5 => throw new TaskCanceledException("Timeout"),
                    _ => new HttpResponseMessage(HttpStatusCode.OK)
                };
            });
            using var mgr = new EngineManager(identity.port, root, false, handler);
            Assert((await mgr.EnsureRunningAsync()).Ok, "Stub engine should be recognized");
            Assert(await mgr.SetAllDownloadsPausedAsync(true), "Pause failed");
            Assert(await mgr.SetAllDownloadsPausedAsync(false), "Resume failed");
            Assert(posts[0] == "http://127.0.0.1:45992/api/downloads/pause-all", "Wrong pause URL");
            Assert(posts[1] == "http://127.0.0.1:45992/api/downloads/resume-all", "Wrong resume URL");
            Assert(!await mgr.SetAllDownloadsPausedAsync(true), "Rejected request must fail");
            Assert(!await mgr.SetAllDownloadsPausedAsync(true), "Offline request must fail");
            Assert(!await mgr.SetAllDownloadsPausedAsync(false), "Timeout must fail");
            Environment.SetEnvironmentVariable("SIPHRA_API_TOKEN", null);
            Assert(!await mgr.SetAllDownloadsPausedAsync(false), "Missing token must fail");
            Environment.SetEnvironmentVariable("SIPHRA_API_TOKEN", token);
            File.WriteAllText(lockPath, "{}");
            Assert(!await mgr.SetAllDownloadsPausedAsync(true), "Unverified engine must fail");
            Assert(posts.Count == 5, "No POST allowed without token or verified engine");
        }
        finally
        {
            Environment.SetEnvironmentVariable("SIPHRA_API_TOKEN", previous);
            Environment.SetEnvironmentVariable("VOLTDM_API_TOKEN", legacy);
            SafeDeleteDir(root);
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
