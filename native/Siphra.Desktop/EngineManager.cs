using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net.Http;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

[assembly: InternalsVisibleTo("Siphra.Desktop.Tests")]

namespace Siphra.Desktop;

internal sealed record EngineHealthInfo(
    bool Ok,
    string? Product,
    string? ProtocolVersion,
    string? InstanceId,
    int? Pid);

internal sealed record EngineLockInfo(
    int? Pid,
    string? InstanceId,
    int? Port);

internal sealed class EngineManager : IDisposable
{
    public const int DefaultPort = 45780;
    public const string ExpectedProduct = "Siphra";
    public const string LegacyExpectedProduct = "VoltDM";
    public const string ExpectedProtocolVersion = "1.0";
    public const int GracefulShutdownTimeoutMs = 7000;

    private readonly HttpClient _http;
    private readonly SemaphoreSlim _lifecycleLock = new(1, 1);
    private readonly object _logLock = new();
    private readonly string? _trustedRootOverride;
    private readonly bool? _devModeOverride;

    private Process? _serverProc;
    private bool _ownsServerProcess;
    private string? _activeInstanceId;
    private int? _activePid;
    private StreamWriter? _logWriter;
    private bool _disposed;

    public EngineManager()
        : this(port: null, trustedRootOverride: null, devModeOverride: null, httpHandler: null)
    {
    }

    internal EngineManager(
        int? port = null,
        string? trustedRootOverride = null,
        bool? devModeOverride = null,
        HttpMessageHandler? httpHandler = null)
    {
        ExpectedPort = ResolveExpectedPort(port);
        _trustedRootOverride = string.IsNullOrWhiteSpace(trustedRootOverride)
            ? null
            : NormalizeDirectoryPath(trustedRootOverride);
        _devModeOverride = devModeOverride;
        _http = httpHandler != null
            ? new HttpClient(httpHandler, disposeHandler: false) { Timeout = TimeSpan.FromSeconds(5) }
            : new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false })
                { Timeout = TimeSpan.FromSeconds(5) };
    }

    public int ExpectedPort { get; }
    public string BaseUrl => $"http://127.0.0.1:{ExpectedPort}";
    private string HealthUrl => $"{BaseUrl}/api/health";
    private string ShutdownUrl => $"{BaseUrl}/api/shutdown";

    public string? ProjectRoot { get; private set; }
    public string? ActiveInstanceId => _activeInstanceId;
    public int? ActivePid => _activePid;
    public bool OwnsServerProcess => _ownsServerProcess;

    public bool IsServerProcessExited =>
        _ownsServerProcess && (_serverProc == null || HasProcessExitedSafe(_serverProc));

    public static int ResolveExpectedPort(int? explicitPort = null)
    {
        if (explicitPort is >= 1 and <= 65535)
        {
            return explicitPort.Value;
        }

        string? envPort = Environment.GetEnvironmentVariable("SIPHRA_PORT");
        if (string.IsNullOrWhiteSpace(envPort)) envPort = Environment.GetEnvironmentVariable("VOLTDM_PORT");
        if (!string.IsNullOrWhiteSpace(envPort) &&
            int.TryParse(envPort.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out int parsed) &&
            parsed is >= 1 and <= 65535)
        {
            return parsed;
        }

        return DefaultPort;
    }

    public async Task<bool> IsHealthyAsync(CancellationToken ct = default)
    {
        string? root = ProjectRoot ?? ResolveTrustedProjectRoot();
        var (ok, info) = await CheckHealthAsync(root, expectOwnedProcess: _ownsServerProcess, ct).ConfigureAwait(false);
        if (ok && info != null)
        {
            _activeInstanceId = info.InstanceId;
            _activePid = info.Pid;
        }
        return ok;
    }

    public async Task<(bool Ok, string? ErrorMessage)> EnsureRunningAsync(CancellationToken ct = default)
    {
        await _lifecycleLock.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            ProjectRoot = ResolveTrustedProjectRoot();

            if (_ownsServerProcess && _serverProc != null && HasProcessExitedSafe(_serverProc))
            {
                CleanupOwnedProcessHandle();
            }

            var (alreadyHealthy, existingInfo) = await CheckHealthAsync(
                ProjectRoot,
                expectOwnedProcess: _ownsServerProcess,
                ct).ConfigureAwait(false);

            if (alreadyHealthy && existingInfo != null)
            {
                _activeInstanceId = existingInfo.InstanceId;
                _activePid = existingInfo.Pid;
                return (true, null);
            }

            if (_ownsServerProcess && _serverProc != null)
            {
                // A health timeout cannot prove a live process has flushed its tasks.
                return (false, "Motor hâlâ çalışıyor. İndirmeleri korumak için yeniden başlatma ertelendi.");
            }

            if (ProjectRoot == null)
            {
                return (false, "Güvenilir Siphra uygulama kökü veya doğrulanmış src\\server\\index.js bulunamadı.");
            }

            string serverScript = Path.Combine(ProjectRoot, "src", "server", "index.js");
            if (!IsSafeRegularFile(serverScript, ProjectRoot) ||
                !VerifyManifestEntryIfPresent(ProjectRoot, "src/server/index.js", serverScript))
            {
                return (false, "Siphra sunucu kaynağı bütünlük veya yol doğrulamasından geçemedi.");
            }

            string? nodeExe = ResolveNodeExecutable(ProjectRoot);
            if (nodeExe == null)
            {
                return (false, "Doğrulanmış gömülü Node.js çalışma zamanı (node\\node.exe) bulunamadı.");
            }

            PrepareLogWriter(ProjectRoot);

            var psi = new ProcessStartInfo
            {
                FileName = nodeExe,
                Arguments = $"\"{serverScript}\"",
                WorkingDirectory = ProjectRoot,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };

            // Enforce exact port synchronization between desktop and engine.
            psi.Environment["SIPHRA_PORT"] = ExpectedPort.ToString(CultureInfo.InvariantCulture);
            psi.Environment["VOLTDM_PORT"] = ExpectedPort.ToString(CultureInfo.InvariantCulture);

            try
            {
                _serverProc = new Process { StartInfo = psi, EnableRaisingEvents = true };
                _serverProc.OutputDataReceived += (_, e) => WriteLogLine("OUT", e.Data);
                _serverProc.ErrorDataReceived += (_, e) => WriteLogLine("ERR", e.Data);

                if (!_serverProc.Start())
                {
                    CleanupOwnedProcessHandle();
                    return (false, "Siphra arka plan motoru başlatılamadı.");
                }

                _ownsServerProcess = true;
                _activeInstanceId = null;
                _activePid = _serverProc.Id;
                _serverProc.BeginOutputReadLine();
                _serverProc.BeginErrorReadLine();
            }
            catch (Exception ex)
            {
                CleanupOwnedProcessHandle();
                return (false, $"Siphra motoru başlatılırken hata oluştu: {ex.Message}");
            }

            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 10000 && !ct.IsCancellationRequested)
            {
                var (healthy, healthInfo) = await CheckHealthAsync(
                    ProjectRoot,
                    expectOwnedProcess: true,
                    ct).ConfigureAwait(false);

                if (healthy && healthInfo != null)
                {
                    _activeInstanceId = healthInfo.InstanceId;
                    _activePid = healthInfo.Pid;
                    return (true, null);
                }

                if (_serverProc == null || HasProcessExitedSafe(_serverProc))
                {
                    int exitCode = -1;
                    try { if (_serverProc != null) exitCode = _serverProc.ExitCode; } catch { }
                    CleanupOwnedProcessHandle();

                    // Only attach to a concurrent instance if its voltdm.lock in our ProjectRoot matches /api/health.
                    var (concurrentHealthy, concurrentInfo) = await CheckHealthAsync(
                        ProjectRoot,
                        expectOwnedProcess: false,
                        ct).ConfigureAwait(false);

                    if (concurrentHealthy && concurrentInfo != null)
                    {
                        _activeInstanceId = concurrentInfo.InstanceId;
                        _activePid = concurrentInfo.Pid;
                        return (true, null);
                    }

                    return (false, $"Siphra motoru beklenmedik şekilde kapandı (çıkış kodu: {exitCode}).");
                }

                await Task.Delay(100, ct).ConfigureAwait(false);
            }

            return (false, $"Siphra sunucusu 127.0.0.1:{ExpectedPort} adresinde kimlik doğrulamasıyla zamanında yanıt vermedi.");
        }
        finally
        {
            _lifecycleLock.Release();
        }
    }

    public async Task StopOwnedServerAsync(int gracefulTimeoutMs = GracefulShutdownTimeoutMs)
    {
        await _lifecycleLock.WaitAsync().ConfigureAwait(false);
        try
        {
            await StopOwnedServerInternalAsync(gracefulTimeoutMs).ConfigureAwait(false);
        }
        finally
        {
            _lifecycleLock.Release();
        }

        CloseLogWriter();
    }

    public void StopOwnedServer()
    {
        // Run off any WinForms SynchronizationContext to prevent UI thread deadlocks.
        Task.Run(() => StopOwnedServerAsync(GracefulShutdownTimeoutMs)).GetAwaiter().GetResult();
    }

    private async Task StopOwnedServerInternalAsync(int gracefulTimeoutMs)
    {
        if (!_ownsServerProcess || _serverProc == null)
        {
            CleanupOwnedProcessHandle();
            return;
        }

        try
        {
            if (!HasProcessExitedSafe(_serverProc))
            {
                bool shutdownAccepted = await SendGracefulShutdownSignalAsync().ConfigureAwait(false);
                WriteLogLine("SYS", $"Graceful shutdown request sent (accepted={shutdownAccepted}); waiting up to {gracefulTimeoutMs}ms...");

                using var exitCts = new CancellationTokenSource(Math.Max(1000, gracefulTimeoutMs));
                try
                {
                    await _serverProc.WaitForExitAsync(exitCts.Token).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    // Timed out waiting for graceful exit; fall through to last-resort kill.
                }

                if (!HasProcessExitedSafe(_serverProc))
                {
                    WriteLogLine("SYS", "Graceful shutdown timeout elapsed; falling back to Kill(entireProcessTree: true).");
                    _serverProc.Kill(entireProcessTree: true);
                    _serverProc.WaitForExit(2000);
                }
            }
        }
        catch
        {
            // Best-effort cleanup
        }
        finally
        {
            CleanupOwnedProcessHandle();
        }
    }

    internal async Task<bool> SetAllDownloadsPausedAsync(bool paused, CancellationToken ct = default)
    {
        string? root = ProjectRoot;
        if (root == null || ct.IsCancellationRequested) return false;

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            var (healthy, _) = await CheckHealthAsync(root, _ownsServerProcess, timeout.Token).ConfigureAwait(false);
            if (!healthy) return false;

            string? token = ReadAdminApiToken(root);
            if (string.IsNullOrWhiteSpace(token)) return false;

            string path = paused ? "/api/downloads/pause-all" : "/api/downloads/resume-all";
            using var request = new HttpRequestMessage(HttpMethod.Post, BaseUrl + path);
            request.Content = new StringContent("{}", Encoding.UTF8, "application/json");
            request.Headers.Add("X-Siphra-Client", "siphra-desktop");
            request.Headers.Add("X-VoltDM-Client", "voltdm-desktop");
            request.Headers.Add("X-Siphra-Token", token);
            request.Headers.Add("X-VoltDM-Token", token);
            using var response = await _http.SendAsync(request, timeout.Token).ConfigureAwait(false);
            return response.IsSuccessStatusCode;
        }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException or ObjectDisposedException or FormatException)
        {
            return false;
        }
    }

    private async Task<bool> SendGracefulShutdownSignalAsync()
    {
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, ShutdownUrl);
            req.Content = new StringContent("{\"reason\":\"desktop-exit\"}", Encoding.UTF8, "application/json");
            req.Headers.TryAddWithoutValidation("X-Siphra-Client", "siphra-desktop");
            req.Headers.TryAddWithoutValidation("X-VoltDM-Client", "voltdm-desktop");

            string? token = ReadAdminApiToken(ProjectRoot);
            if (!string.IsNullOrWhiteSpace(token))
            {
                req.Headers.TryAddWithoutValidation("X-Siphra-Token", token);
                req.Headers.TryAddWithoutValidation("X-VoltDM-Token", token);
            }

            using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(2500));
            using var resp = await _http.SendAsync(req, cts.Token).ConfigureAwait(false);
            return resp.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }

    private void CleanupOwnedProcessHandle()
    {
        try { _serverProc?.Dispose(); } catch { }
        _serverProc = null;
        _ownsServerProcess = false;
        _activeInstanceId = null;
        _activePid = null;
    }

    private void CloseLogWriter()
    {
        lock (_logLock)
        {
            try { _logWriter?.Dispose(); } catch { }
            _logWriter = null;
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try { StopOwnedServer(); } catch { }
        _lifecycleLock.Dispose();
        _http.Dispose();
    }

    private async Task<(bool Ok, EngineHealthInfo? Info)> CheckHealthAsync(
        string? projectRoot,
        bool expectOwnedProcess,
        CancellationToken ct)
    {
        try
        {
            using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            reqCts.CancelAfter(TimeSpan.FromSeconds(4));

            using var resp = await _http.GetAsync(HealthUrl, reqCts.Token).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                return (false, null);
            }

            string rawJson = await resp.Content.ReadAsStringAsync(reqCts.Token).ConfigureAwait(false);
            EngineHealthInfo? info = ParseHealthPayload(rawJson);
            if (info == null || !ValidateHealthIdentity(info, projectRoot, expectOwnedProcess))
            {
                return (false, null);
            }

            return (true, info);
        }
        catch
        {
            return (false, null);
        }
    }

    internal static EngineHealthInfo? ParseHealthPayload(string? rawJson)
    {
        if (string.IsNullOrWhiteSpace(rawJson)) return null;
        try
        {
            using JsonDocument doc = JsonDocument.Parse(rawJson);
            JsonElement root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return null;

            if (!root.TryGetProperty("ok", out JsonElement okEl) ||
                okEl.ValueKind != JsonValueKind.True)
            {
                return null;
            }

            string? product = TryGetString(root, "product");
            string? protocolVersion = TryGetString(root, "protocolVersion");
            string? instanceId = TryGetString(root, "instanceId");
            int? pid = TryGetInt(root, "pid");

            bool validProduct = string.Equals(product, ExpectedProduct, StringComparison.Ordinal) ||
                                string.Equals(product, LegacyExpectedProduct, StringComparison.Ordinal);

            if (!validProduct ||
                !string.Equals(protocolVersion, ExpectedProtocolVersion, StringComparison.Ordinal) ||
                string.IsNullOrWhiteSpace(instanceId) ||
                !pid.HasValue || pid.Value <= 0)
            {
                return null;
            }

            return new EngineHealthInfo(true, product, protocolVersion, instanceId.Trim(), pid.Value);
        }
        catch
        {
            return null;
        }
    }

    private bool ValidateHealthIdentity(EngineHealthInfo info, string? projectRoot, bool expectOwnedProcess)
    {
        if (!info.Pid.HasValue || string.IsNullOrWhiteSpace(info.InstanceId))
        {
            return false;
        }

        EngineLockInfo? lockInfo = !string.IsNullOrEmpty(projectRoot) ? ReadLockFile(projectRoot) : null;

        if (expectOwnedProcess)
        {
            if (_serverProc == null || HasProcessExitedSafe(_serverProc))
            {
                return false;
            }
            if (info.Pid.Value != _serverProc.Id)
            {
                return false;
            }
            if (!string.IsNullOrEmpty(_activeInstanceId) &&
                !string.Equals(info.InstanceId, _activeInstanceId, StringComparison.Ordinal))
            {
                return false;
            }
            if (lockInfo != null)
            {
                if (lockInfo.Pid.HasValue && lockInfo.Pid.Value != info.Pid.Value)
                {
                    return false;
                }
                if (!string.IsNullOrWhiteSpace(lockInfo.InstanceId) &&
                    !string.Equals(lockInfo.InstanceId, info.InstanceId, StringComparison.Ordinal))
                {
                    return false;
                }
            }
            return true;
        }

        // Unowned instance: require a matching data-directory lock file in our trusted root.
        if (lockInfo == null || !lockInfo.Pid.HasValue || string.IsNullOrWhiteSpace(lockInfo.InstanceId))
        {
            return false;
        }
        if (lockInfo.Pid.Value != info.Pid.Value ||
            !string.Equals(lockInfo.InstanceId, info.InstanceId, StringComparison.Ordinal))
        {
            return false;
        }
        if (lockInfo.Port.HasValue && lockInfo.Port.Value != ExpectedPort)
        {
            return false;
        }

        return IsProcessAlive(info.Pid.Value);
    }

    internal static EngineLockInfo? ReadLockFile(string projectRoot)
    {
        try
        {
            string siphraLockPath = Path.Combine(projectRoot, "data", "siphra.lock");
            string legacyLockPath = Path.Combine(projectRoot, "data", "voltdm.lock");
            string? lockPath = File.Exists(siphraLockPath)
                ? siphraLockPath
                : (File.Exists(legacyLockPath) ? legacyLockPath : null);
            if (lockPath == null) return null;

            using var fs = new FileStream(lockPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var reader = new StreamReader(fs, Encoding.UTF8);
            string raw = reader.ReadToEnd();
            if (string.IsNullOrWhiteSpace(raw)) return null;

            using JsonDocument doc = JsonDocument.Parse(raw);
            JsonElement root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return null;

            return new EngineLockInfo(
                TryGetInt(root, "pid"),
                TryGetString(root, "instanceId"),
                TryGetInt(root, "port"));
        }
        catch
        {
            return null;
        }
    }

    internal static string? ReadAdminApiToken(string? projectRoot)
    {
        foreach (var name in new[] { "SIPHRA_API_TOKEN", "VOLTDM_API_TOKEN" })
        {
            string? envToken = Environment.GetEnvironmentVariable(name)?.Trim();
            if (envToken != null && envToken.Length >= 16) return envToken;
        }

        if (!string.IsNullOrEmpty(projectRoot))
        {
            try
            {
                string settingsPath = Path.Combine(projectRoot, "data", "settings.json");
                if (File.Exists(settingsPath))
                {
                    using var fs = new FileStream(settingsPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                    using var doc = JsonDocument.Parse(fs);
                    string? token = TryGetString(doc.RootElement, "apiToken");
                    if (!string.IsNullOrWhiteSpace(token))
                    {
                        return token.Trim();
                    }
                }
            }
            catch
            {
                // Ignore transient settings read failure
            }
        }

        return null;
    }

    private void PrepareLogWriter(string projectRoot)
    {
        lock (_logLock)
        {
            try
            {
                _logWriter?.Dispose();
                _logWriter = null;

                string dataDir = Path.Combine(projectRoot, "data");
                Directory.CreateDirectory(dataDir);
                string logPath = Path.Combine(dataDir, "voltdm-engine.log");

                if (File.Exists(logPath) && new FileInfo(logPath).Length > 2 * 1024 * 1024)
                {
                    File.WriteAllText(logPath, string.Empty, Encoding.UTF8);
                }

                _logWriter = new StreamWriter(
                    new FileStream(logPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite),
                    Encoding.UTF8)
                {
                    AutoFlush = true
                };
            }
            catch
            {
                _logWriter = null;
            }
        }
    }

    private void WriteLogLine(string channel, string? line)
    {
        if (string.IsNullOrEmpty(line)) return;
        lock (_logLock)
        {
            try
            {
                _logWriter?.WriteLine($"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] [{channel}] {line}");
            }
            catch
            {
                // Ignore logging IO failures
            }
        }
    }

    public static string? FindProjectRootStatic() => ResolveProjectRoot(trustedRootOverride: null, devModeOverride: null);

    internal string? ResolveTrustedProjectRoot() => ResolveProjectRoot(_trustedRootOverride, _devModeOverride);

    internal static bool IsDeveloperModeEnabled(bool? devModeOverride = null)
    {
        if (devModeOverride.HasValue) return devModeOverride.Value;

        string? devEnv = Environment.GetEnvironmentVariable("VOLTDM_DEV_MODE");
        if (string.Equals(devEnv, "1", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(devEnv, "true", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        foreach (string arg in Environment.GetCommandLineArgs())
        {
            if (string.Equals(arg, "--dev", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(arg, "--dev-root", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    internal static string? ResolveProjectRoot(string? trustedRootOverride = null, bool? devModeOverride = null)
    {
        string primaryRoot = trustedRootOverride ?? NormalizeDirectoryPath(AppContext.BaseDirectory);
        if (IsValidAppRoot(primaryRoot))
        {
            return primaryRoot;
        }

        if (!IsDeveloperModeEnabled(devModeOverride))
        {
            return null;
        }

        // Explicit developer mode only: allow verified VOLTDM_PROJECT_ROOT or bounded build output parent.
        string? explicitDevRoot = Environment.GetEnvironmentVariable("VOLTDM_PROJECT_ROOT");
        if (!string.IsNullOrWhiteSpace(explicitDevRoot))
        {
            string normalizedDevRoot = NormalizeDirectoryPath(explicitDevRoot);
            if (IsValidAppRoot(normalizedDevRoot))
            {
                return normalizedDevRoot;
            }
        }

        string baseDir = NormalizeDirectoryPath(AppContext.BaseDirectory);
        if (IsBuildOutputDirectory(baseDir))
        {
            string? dir = baseDir;
            for (int i = 0; i < 5 && !string.IsNullOrEmpty(dir); i++)
            {
                if (IsValidAppRoot(dir))
                {
                    return dir;
                }
                dir = Directory.GetParent(dir)?.FullName;
            }
        }

        return null;
    }

    internal static string? ResolveNodeExecutable(string? projectRoot, bool? devModeOverride = null)
    {
        if (string.IsNullOrWhiteSpace(projectRoot))
        {
            return null;
        }

        string normalizedRoot = NormalizeDirectoryPath(projectRoot);
        string bundledNode = Path.Combine(normalizedRoot, "node", "node.exe");
        if (IsSafeRegularFile(bundledNode, normalizedRoot) &&
            VerifyManifestEntryIfPresent(normalizedRoot, "node/node.exe", bundledNode))
        {
            return bundledNode;
        }

        if (!IsDeveloperModeEnabled(devModeOverride))
        {
            return null;
        }

        string[] fixedDevNodes =
        {
            @"C:\Program Files\nodejs\node.exe",
            @"C:\Program Files (x86)\nodejs\node.exe"
        };

        foreach (string p in fixedDevNodes)
        {
            if (File.Exists(p) && !IsReparsePoint(p))
            {
                return p;
            }
        }

        return null;
    }

    private static bool IsValidAppRoot(string? root)
    {
        if (string.IsNullOrWhiteSpace(root) || !Directory.Exists(root))
        {
            return false;
        }

        string serverScript = Path.Combine(root, "src", "server", "index.js");
        return IsSafeRegularFile(serverScript, root) &&
               VerifyManifestEntryIfPresent(root, "src/server/index.js", serverScript);
    }

    private static bool IsBuildOutputDirectory(string path)
    {
        string normalized = path.Replace('/', '\\');
        return normalized.EndsWith(@"\native\out", StringComparison.OrdinalIgnoreCase) ||
               normalized.Contains(@"\native\Siphra.Desktop\bin\", StringComparison.OrdinalIgnoreCase);
    }

    internal static bool IsSafeRegularFile(string filePath, string trustedRoot)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(filePath) || string.IsNullOrWhiteSpace(trustedRoot))
            {
                return false;
            }

            string fullRoot = NormalizeDirectoryPath(trustedRoot);
            string fullFile = Path.GetFullPath(filePath);
            string rootPrefix = fullRoot + Path.DirectorySeparatorChar;

            if (!fullFile.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            if (!File.Exists(fullFile) || IsReparsePoint(fullFile))
            {
                return false;
            }

            // Ensure no intermediate directory under trustedRoot is a symlink/junction.
            string? current = Path.GetDirectoryName(fullFile);
            while (!string.IsNullOrEmpty(current) &&
                   current.Length > fullRoot.Length &&
                   current.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
            {
                if (IsReparsePoint(current))
                {
                    return false;
                }
                current = Path.GetDirectoryName(current);
            }

            return true;
        }
        catch
        {
            return false;
        }
    }

    internal static bool VerifyManifestEntryIfPresent(string root, string relativePath, string fullFilePath)
    {
        try
        {
            string manifestPath = Path.Combine(root, "manifest.sha256.json");
            if (!File.Exists(manifestPath))
            {
                return true;
            }
            if (IsReparsePoint(manifestPath))
            {
                return false;
            }

            using var fs = new FileStream(manifestPath, FileMode.Open, FileAccess.Read, FileShare.Read);
            using var doc = JsonDocument.Parse(fs);
            if (!doc.RootElement.TryGetProperty("files", out JsonElement filesEl) ||
                filesEl.ValueKind != JsonValueKind.Object)
            {
                return false;
            }

            string normalizedRel = relativePath.Replace('\\', '/');
            string? expectedHash = null;
            if (filesEl.TryGetProperty(normalizedRel, out JsonElement entry))
            {
                expectedHash = entry.ValueKind == JsonValueKind.String
                    ? entry.GetString()
                    : TryGetString(entry, "sha256");
            }

            if (string.IsNullOrWhiteSpace(expectedHash))
            {
                return false;
            }

            string actualHash = ComputeSha256Hex(fullFilePath);
            return string.Equals(actualHash, expectedHash.Trim(), StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    private static string ComputeSha256Hex(string filePath)
    {
        using var sha = SHA256.Create();
        using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read);
        byte[] hash = sha.ComputeHash(fs);
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private static bool IsReparsePoint(string path)
    {
        FileAttributes attrs = File.GetAttributes(path);
        return (attrs & FileAttributes.ReparsePoint) != 0;
    }

    private static string NormalizeDirectoryPath(string path)
    {
        return Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
    }

    private static bool HasProcessExitedSafe(Process proc)
    {
        try { return proc.HasExited; }
        catch { return true; }
    }

    private static bool IsProcessAlive(int pid)
    {
        try
        {
            using Process proc = Process.GetProcessById(pid);
            return !proc.HasExited;
        }
        catch
        {
            return false;
        }
    }

    private static string? TryGetString(JsonElement obj, string propertyName)
    {
        if (obj.ValueKind == JsonValueKind.Object &&
            obj.TryGetProperty(propertyName, out JsonElement el) &&
            el.ValueKind == JsonValueKind.String)
        {
            return el.GetString();
        }
        return null;
    }

    private static int? TryGetInt(JsonElement obj, string propertyName)
    {
        if (obj.ValueKind == JsonValueKind.Object &&
            obj.TryGetProperty(propertyName, out JsonElement el) &&
            el.ValueKind == JsonValueKind.Number &&
            el.TryGetInt32(out int val))
        {
            return val;
        }
        return null;
    }
}
