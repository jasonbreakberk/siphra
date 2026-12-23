using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace Siphra.Desktop;

internal sealed class MainForm : Form
{
    private const string StartupRunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string StartupValueName = "Siphra";

    private readonly EngineManager _engine = new();
    private readonly WebView2 _webView = new();
    private CoreWebView2Environment? _webViewEnv;
    private ConfirmPopupForm? _confirmPopup;
    private bool _reopenConfirmPopup;
    private readonly NotifyIcon _trayIcon = new();
    private readonly ContextMenuStrip _trayMenu = new();
    private ToolStripMenuItem? _autostartMenuItem;
    private readonly System.Windows.Forms.Timer _healthCheckTimer = new();
    private readonly EventWaitHandle _activateEvent;
    private readonly CancellationTokenSource _cts = new();
    private readonly bool _startMinimized;

    private bool _forceExit;
    private bool _isShuttingDown;
    private bool _shownOnce;
    private bool _trayHintShown;
    private bool _navigationReady;
    private readonly Queue<string?> _pendingAddUrls = new();
    private bool _openingDialog;
    private bool _healthCheckInProgress;

    private int _healthFailures;
    internal static readonly Color DarkBackground = Color.FromArgb(8, 9, 13);
    internal static readonly Color LightBackground = Color.FromArgb(246, 247, 251);
    private static string ThemeFile => Path.Combine(
        EngineManager.FindProjectRootStatic() ?? AppContext.BaseDirectory, "data", "desktop-theme.txt");

    private static Color ReadStartupColor()
    {
        try { return File.ReadAllText(ThemeFile).Trim() == "light" ? LightBackground : DarkBackground; }
        catch { return DarkBackground; }
    }

    public MainForm(EventWaitHandle activateEvent, bool startMinimized, string? initialUrl = null)
    {
        _activateEvent = activateEvent;
        _startMinimized = startMinimized;
        if (initialUrl != null) _pendingAddUrls.Enqueue(initialUrl);

        Text = "Siphra";
        MinimumSize = new Size(1024, 680);
        Size = new Size(1340, 840);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = ReadStartupColor();
        ForeColor = Color.FromArgb(244, 244, 245);

        string? exePath = Environment.ProcessPath;
        if (!string.IsNullOrEmpty(exePath) && File.Exists(exePath))
        {
            Icon = Icon.ExtractAssociatedIcon(exePath);
        }

        InitializeWebViewControl();
        InitializeTray();
        InitializeHealthCheckTimer();

        if (_startMinimized)
        {
            WindowState = FormWindowState.Minimized;
            ShowInTaskbar = false;
        }

        // The auto-reset event retains early activations until the UI handle is ready.
        Load += (_, _) => StartSingleInstanceListener();
        Shown += async (_, _) =>
        {
            if (_shownOnce) return;
            _shownOnce = true;
            if (_startMinimized)
            {
                Hide();
            }
            await BootApplicationAsync();
        };

        // If started minimized, trigger boot on Load too in case Shown is deferred
        Load += async (_, _) =>
        {
            if (_startMinimized && !_shownOnce)
            {
                _shownOnce = true;
                Hide();
                await BootApplicationAsync();
            }
        };
    }

    internal System.Windows.Forms.Timer HealthCheckTimer => _healthCheckTimer;

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        DarkThemeHelper.SetTitleBarTheme(Handle, BackColor != LightBackground);
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (e.CloseReason == CloseReason.UserClosing && !_forceExit)
        {
            e.Cancel = true;
            ShowInTaskbar = false;
            Hide();
            if (!_trayHintShown)
            {
                _trayHintShown = true;
                _trayIcon.ShowBalloonTip(
                    2500,
                    "Siphra",
                    "Siphra arka planda çalışmaya devam ediyor.",
                    ToolTipIcon.None);
            }
            return;
        }

        if (!_isShuttingDown)
        {
            _isShuttingDown = true;
            CloseConfirmPopup();
            _forceExit = true;
            _healthCheckTimer.Stop();
            _trayIcon.Visible = false;
            _engine.StopOwnedServer();
        }

        base.OnFormClosing(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _isShuttingDown = true;
            CloseConfirmPopup();
            _healthCheckTimer.Stop();
            _healthCheckTimer.Dispose();
            _cts.Cancel();
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
            _trayMenu.Dispose();
            _webView.Dispose();
            _engine.Dispose();
            _cts.Dispose();
        }
        base.Dispose(disposing);
    }

    private void InitializeWebViewControl()
    {
        _webView.Dock = DockStyle.Fill;
        _webView.DefaultBackgroundColor = BackColor;
        Controls.Add(_webView);
    }

    internal static string TrayTooltip => "Siphra v" + typeof(MainForm).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion;

    private void InitializeTray()
    {
        _trayMenu.Renderer = DarkThemeHelper.CreateDarkMenuRenderer();
        _trayMenu.ShowImageMargin = false;

        var openItem = new ToolStripMenuItem("Siphra'yı Aç");
        openItem.Font = new Font(openItem.Font, FontStyle.Bold);
        openItem.Click += (_, _) => RestoreWindow();

        var addItem = new ToolStripMenuItem("Yeni İndirme Ekle");
        addItem.Click += (_, _) => RequestAddDialog(null);

        var pauseItem = new ToolStripMenuItem("Pause All Downloads");
        var resumeItem = new ToolStripMenuItem("Resume All Downloads");
        pauseItem.Click += async (_, _) => await ChangeDownloadsAsync(paused: true);
        resumeItem.Click += async (_, _) => await ChangeDownloadsAsync(paused: false);

        async Task ChangeDownloadsAsync(bool paused)
        {
            if (_isShuttingDown || !pauseItem.Enabled) return;
            pauseItem.Enabled = resumeItem.Enabled = false;
            var ct = _cts.Token;
            // Keep synchronous lock and token file reads off the UI thread.
            bool ok = await Task.Run(() => _engine.SetAllDownloadsPausedAsync(paused, ct));
            if (_isShuttingDown || IsDisposed) return;
            pauseItem.Enabled = resumeItem.Enabled = true;
            if (!ok)
            {
                _trayIcon.ShowBalloonTip(3000, "Siphra",
                    "İndirme komutu doğrulanamadı. Siphra'yı açıp indirmeleri kontrol edin.", ToolTipIcon.Warning);
            }
        }

        _autostartMenuItem = new ToolStripMenuItem("Windows ile Başlat")
        {
            CheckOnClick = true,
            Checked = IsWindowsAutostartEnabled()
        };
        _autostartMenuItem.Click += (_, _) =>
        {
            if (_autostartMenuItem != null)
            {
                try { SetWindowsAutostart(_autostartMenuItem.Checked); }
                catch (Exception ex)
                {
                    _autostartMenuItem.Checked = IsWindowsAutostartEnabled();
                    MessageBox.Show(this, $"Windows başlangıç ayarı kaydedilemedi. {ex.Message}",
                        "Siphra", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
        };

        _trayMenu.Opening += (_, _) =>
        {
            if (_autostartMenuItem != null)
            {
                _autostartMenuItem.Checked = IsWindowsAutostartEnabled();
            }
        };

        var exitItem = new ToolStripMenuItem("Çıkış");
        exitItem.Click += (_, _) => ExitApplication();

        _trayMenu.Items.Add(openItem);
        _trayMenu.Items.Add(addItem);
        _trayMenu.Items.Add(new ToolStripSeparator());
        _trayMenu.Items.Add(pauseItem);
        _trayMenu.Items.Add(resumeItem);
        _trayMenu.Items.Add(new ToolStripSeparator());
        _trayMenu.Items.Add(_autostartMenuItem);
        _trayMenu.Items.Add(new ToolStripSeparator());
        _trayMenu.Items.Add(exitItem);

        _trayIcon.Icon = Icon ?? SystemIcons.Application;
        _trayIcon.Text = FormatTrayTooltip(0, 0);
        _trayIcon.ContextMenuStrip = _trayMenu;
        _trayIcon.DoubleClick += (_, _) => RestoreWindow();
        _trayIcon.Visible = true;
    }

    private static bool IsWindowsAutostartEnabled()
    {
        try
        {
            using RegistryKey? key = Registry.CurrentUser.OpenSubKey(StartupRunKeyPath, writable: false);
            object? val = key?.GetValue(StartupValueName);
            return val is string s && s.Equals($"\"{Environment.ProcessPath}\" --minimized", StringComparison.OrdinalIgnoreCase)
                && File.Exists(Environment.ProcessPath);
        }
        catch
        {
            return false;
        }
    }

    private static void SetWindowsAutostart(bool enabled)
    {
        using RegistryKey key = Registry.CurrentUser.CreateSubKey(StartupRunKeyPath, writable: true)
            ?? throw new IOException("Başlangıç anahtarı açılamadı.");
        if (enabled)
        {
            string? exePath = Environment.ProcessPath;
            if (!File.Exists(exePath)) throw new FileNotFoundException("Siphra bulunamadı.");
            key.SetValue(StartupValueName, $"\"{exePath}\" --minimized", RegistryValueKind.String);
        }
        else key.DeleteValue(StartupValueName, throwOnMissingValue: false);

        if (enabled ? !IsWindowsAutostartEnabled() : key.GetValue(StartupValueName) != null)
            throw new IOException("Kayıt doğrulanamadı.");
        foreach (string legacy in new[] { "Strata", "VoltDM" })
        {
            try { key.DeleteValue(legacy, throwOnMissingValue: false); } catch { }
        }
    }

    private void InitializeHealthCheckTimer()
    {
        _healthCheckTimer.Interval = 5000;
        _healthCheckTimer.Tick += async (_, _) => await OnHealthCheckTickAsync();
    }

    private async Task OnHealthCheckTickAsync()
    {
        if (_isShuttingDown || _forceExit || _cts.IsCancellationRequested || IsDisposed || _healthCheckInProgress)
        {
            return;
        }

        _healthCheckInProgress = true;
        try
        {
            bool healthy = !_engine.IsServerProcessExited &&
                           await _engine.IsHealthyAsync(_cts.Token);
            if (_isShuttingDown || IsDisposed) return;
            if (healthy)
            {
                _healthFailures = 0;
                await ShowPendingDialogAsync();
                if (_navigationReady && !_isShuttingDown)
                    await _webView.ExecuteScriptAsync("""
                        fetch('/api/stats/summary', {redirect:'error'})
                          .then(r => r.ok ? r.json() : null)
                          .then(s => chrome.webview.postMessage(['tray', s?.activeCount, s?.queuedCount]))
                          .catch(() => chrome.webview.postMessage(['tray', null, null]));
                        """);
            }
            else _trayIcon.Text = FormatTrayTooltip(0, 0);
            if (!healthy && !_engine.IsServerProcessExited && ++_healthFailures < 3) return;

            if (!healthy && !_isShuttingDown && !_forceExit && !_cts.IsCancellationRequested && !IsDisposed)
            {
                WriteUiLog("HealthCheckTimer: engine unresponsive or exited; attempting auto-restart...");
                var (ok, err) = await EnsureEngineRunningAsync(_cts.Token);
                if (ok)
                {
                    _healthFailures = 0;
                    WriteUiLog($"HealthCheckTimer: engine restarted cleanly (pid={_engine.ActivePid}, instanceId={_engine.ActiveInstanceId}).");
                    if (_webView.CoreWebView2 != null && !IsDisposed)
                    {
                        _navigationReady = false;
                        _webView.CoreWebView2.Navigate(_engine.BaseUrl);
                    }
                }
                else
                {
                    WriteUiLog($"HealthCheckTimer: auto-restart failed: {err}");
                }
            }
        }
        catch (OperationCanceledException)
        {
            // Normal during shutdown
        }
        catch (Exception ex)
        {
            WriteUiLog($"HealthCheckTimer error: {ex.Message}");
        }
        finally
        {
            _healthCheckInProgress = false;
        }
    }

    private Task<(bool Ok, string? ErrorMessage)> EnsureEngineRunningAsync(CancellationToken ct)
    {
        return _engine.EnsureRunningAsync(ct);
    }

    private void WriteUiLog(string message)
    {
        try
        {
            string? root = _engine.ProjectRoot ?? EngineManager.FindProjectRootStatic();
            if (string.IsNullOrEmpty(root)) return;
            string dataDir = Path.Combine(root, "data");
            Directory.CreateDirectory(dataDir);
            string logPath = Path.Combine(dataDir, "voltdm-ui.log");
            if (File.Exists(logPath) && new FileInfo(logPath).Length > 1024 * 1024)
            {
                File.WriteAllText(logPath, string.Empty);
            }
            File.AppendAllText(logPath, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}] {message}{Environment.NewLine}");
        }
        catch { }
    }

    internal static string FormatTrayTooltip(int active, int queued)
    {
        string text = active <= 0 && queued <= 0 ? TrayTooltip :
            $"{TrayTooltip} | {Math.Max(0, active)} aktif, {Math.Max(0, queued)} sırada";
        return ClampTooltip(text);
    }

    internal static string ClampTooltip(string text) =>
        text.Length <= 63 ? text : text[..(char.IsHighSurrogate(text[62]) ? 62 : 63)];

    private void RequestAddDialog(string? url)
    {
        if (_isShuttingDown) return;
        RestoreWindow();
        _pendingAddUrls.Enqueue(url);
        _ = ShowPendingDialogAsync();
    }

    internal static string AddDialogScript(string? url) => $$"""
        (() => {
          const button = document.getElementById('btn-add-url');
          const input = document.getElementById('add-url-input');
          const modal = document.getElementById('modal-add');
          if (!button || !input || !modal || !modal.classList.contains('hidden')) return false;
          button.click();
          if (modal.classList.contains('hidden')) return false;
          const url = {{JsonSerializer.Serialize(url)}};
          if (url !== null) {
            input.value = url;
            input.dispatchEvent(new Event('input', { bubbles: true }));
          }
          return true;
        })()
        """;

    private async Task ShowPendingDialogAsync()
    {
        if (_openingDialog || !_navigationReady || _isShuttingDown ||
            !_pendingAddUrls.TryPeek(out var url) ||
            !IsLoopbackEngineHttpUri(_webView.CoreWebView2?.Source, _engine.ExpectedPort)) return;
        _openingDialog = true;
        try
        {
            if (await _webView.ExecuteScriptAsync(AddDialogScript(url)) == "true")
                _pendingAddUrls.Dequeue();
        }
        catch (Exception) { /* Retry after navigation or on the next health tick. */ }
        finally { _openingDialog = false; }
    }

    private static void CleanupStaleSessionFolders(string baseDataDir)
    {
        try
        {
            foreach (string dir in Directory.GetDirectories(baseDataDir, "webview2-session-*"))
            {
                try
                {
                    if (DateTime.UtcNow - Directory.GetLastWriteTimeUtc(dir) > TimeSpan.FromHours(12))
                    {
                        Directory.Delete(dir, recursive: true);
                    }
                }
                catch { }
            }
        }
        catch { }
    }

    private async Task BootApplicationAsync()
    {
        WriteUiLog($"BootApplicationAsync started. Handle=0x{Handle:X} Visible={Visible} WindowState={WindowState} Title='{Text}' Port={_engine.ExpectedPort}");
        var (ok, err) = await EnsureEngineRunningAsync(_cts.Token);
        if (!ok)
        {
            WriteUiLog($"Engine failed: {err}");
            MessageBox.Show(
                this,
                err ?? "Siphra arka plan sunucusu başlatılamadı.",
                "Siphra Başlatma Hatası",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            ExitApplication();
            return;
        }
        WriteUiLog($"Engine healthy at {_engine.BaseUrl} (pid={_engine.ActivePid}, instanceId={_engine.ActiveInstanceId}). Initializing WebView2...");
        _healthCheckTimer.Start();

        try
        {
            string baseDataDir = Path.Combine(
                _engine.ProjectRoot ?? EngineManager.FindProjectRootStatic() ?? AppContext.BaseDirectory,
                "data");
            CleanupStaleSessionFolders(baseDataDir);
            string userDataFolder = Path.Combine(baseDataDir, "webview2-profile");
            Directory.CreateDirectory(userDataFolder);

            try
            {
                _webViewEnv = await CoreWebView2Environment.CreateAsync(null, userDataFolder);
                await _webView.EnsureCoreWebView2Async(_webViewEnv);
            }
            catch (Exception firstEx)
            {
                WriteUiLog($"Primary WebView2 folder busy ({firstEx.Message}); retrying with isolated session folder...");
                string fallbackFolder = Path.Combine(baseDataDir, $"webview2-session-{Environment.ProcessId}");
                Directory.CreateDirectory(fallbackFolder);
                _webViewEnv = await CoreWebView2Environment.CreateAsync(null, fallbackFolder);
                await _webView.EnsureCoreWebView2Async(_webViewEnv);
            }

            ConfigureWebView(_webView.CoreWebView2, _engine);

            _webView.CoreWebView2.ProcessFailed += (_, args) =>
            {
                WriteUiLog($"WebView2 ProcessFailed: Kind={args.ProcessFailedKind}");
                if (!IsDisposed && IsHandleCreated && !_isShuttingDown)
                {
                    BeginInvoke(() =>
                    {
                        try { _webView.CoreWebView2?.Navigate(_engine.BaseUrl); } catch { }
                    });
                }
            };

            _webView.CoreWebView2.NewWindowRequested += (_, args) =>
            {
                args.Handled = true;
                OpenExternalUrl(args.Uri);
            };

            _webView.CoreWebView2.NavigationStarting += (_, args) =>
            {
                if (!IsAllowedNavigationUri(args.Uri, _engine.ExpectedPort))
                {
                    args.Cancel = true;
                    OpenExternalUrl(args.Uri);
                }
                else _navigationReady = false;
            };

            _webView.CoreWebView2.WebMessageReceived += (_, args) =>
            {
                if (!IsLoopbackEngineHttpUri(args.Source, _engine.ExpectedPort)) return;
                var json = args.WebMessageAsJson;
                switch (ConfirmPopupForm.ParseDesktopMessageType(json))
                {
                    case "openConfirmPopup":
                        ShowConfirmPopup();
                        return;
                    case "focusWindow":
                        RestoreWindow();
                        return;
                }
                if (ParseTheme(json) is string theme)
                {
                    ApplyTheme(theme);
                    _confirmPopup?.ApplyTheme(theme);
                    return;
                }
                try
                {
                    using var message = JsonDocument.Parse(json);
                    var data = message.RootElement;
                    if (data.ValueKind == JsonValueKind.Array && data.GetArrayLength() == 3 &&
                        data[0].ValueKind == JsonValueKind.String && data[0].ValueEquals("tray"))
                        _trayIcon.Text = FormatTrayTooltip(ReadCount(data[1]), ReadCount(data[2]));
                }
                catch (JsonException) { }
                static int ReadCount(JsonElement el) =>
                    el.ValueKind == JsonValueKind.Number && el.TryGetInt32(out int n) ? n : 0;
            };
            _webView.CoreWebView2.NavigationCompleted += async (_, args) =>
            {
                _navigationReady = args.IsSuccess && IsLoopbackEngineHttpUri(_webView.CoreWebView2.Source, _engine.ExpectedPort);
                WriteUiLog($"WebView2 NavigationCompleted: IsSuccess={args.IsSuccess} WebErrorStatus={args.WebErrorStatus} Source='{_webView.Source}' DocumentTitle='{_webView.CoreWebView2.DocumentTitle}' Handle=0x{Handle:X} Visible={Visible}");
                if (!_navigationReady) return;
                await ShowPendingDialogAsync();
                try
                {
                    await _webView.ExecuteScriptAsync(ThemeReporterScript);
                }
                catch (Exception ex) { WriteUiLog($"Theme initialization: {ex.Message}"); }
            };

            _webView.CoreWebView2.Navigate(_engine.BaseUrl);
        }
        catch (Exception ex)
        {
            WriteUiLog($"WebView2 Exception: {ex}");
            MessageBox.Show(
                this,
                $"Masaüstü arayüzü (WebView2) başlatılamadı:\n{ex.Message}",
                "Siphra Arayüz Hatası",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            ExitApplication();
        }
    }

    private void ShowConfirmPopup()
    {
        if (_isShuttingDown || IsDisposed || _webViewEnv == null) return;
        if (_confirmPopup is { IsDisposed: false } existing)
        {
            if (existing.IsClosingOrResolved)
            {
                _reopenConfirmPopup = true;
                return;
            }
            existing.BringPopupToFront();
            return;
        }

        _reopenConfirmPopup = false;
        var popup = new ConfirmPopupForm(_engine, _webViewEnv, BackColor, Icon, ApplyTheme, WriteUiLog,
            () => _reopenConfirmPopup = false);
        _confirmPopup = popup;
        popup.FormClosed += (_, _) =>
        {
            if (ReferenceEquals(_confirmPopup, popup)) _confirmPopup = null;
            if (_reopenConfirmPopup && !_isShuttingDown && !IsDisposed)
            {
                _reopenConfirmPopup = false;
                if (IsHandleCreated) BeginInvoke(ShowConfirmPopup);
            }
        };
        popup.Show();
        popup.BringPopupToFront();
    }

    private void CloseConfirmPopup()
    {
        _reopenConfirmPopup = false;
        var popup = _confirmPopup;
        _confirmPopup = null;
        if (popup == null || popup.IsDisposed) return;
        try
        {
            popup.ForceClose();
            if (!popup.IsDisposed) popup.Dispose();
        }
        catch { }
    }

    internal static string? ParseTheme(string json) => json switch
    {
        "\"siphra:light\"" => "light",
        "\"siphra:dark\"" => "dark",
        _ => null
    };

    private void ApplyTheme(string theme)
    {
        if (_isShuttingDown || IsDisposed) return;
        BackColor = _webView.DefaultBackgroundColor = theme == "light" ? LightBackground : DarkBackground;
        if (IsHandleCreated) DarkThemeHelper.SetTitleBarTheme(Handle, theme != "light");
        try { File.WriteAllText(ThemeFile, theme); }
        catch (Exception ex) { WriteUiLog($"Theme cache: {ex.Message}"); }
    }

    internal const string ThemeReporterScript = """
        (() => {
          const root = document.documentElement;
          let lastTheme;
          const report = () => {
            const light = [root, document.body].some(el =>
              el.dataset.theme === 'light' || el.matches('.light,.theme-light,.light-theme'));
            const theme = light ? 'siphra:light' : 'siphra:dark';
            if (lastTheme === theme) return;
            lastTheme = theme;
            window.chrome.webview.postMessage(theme);
          };
          const observer = new MutationObserver(report);
          for (const el of [root, document.body])
            observer.observe(el, { attributeFilter: ['class', 'data-theme'] });
          report();
          if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
            document.getElementById('app')?.animate([{opacity:0}, {opacity:1}], 140);
        })();
        """;

    internal static void ConfigureWebView(CoreWebView2 core, EngineManager engine)
    {
        var settings = core.Settings;
        settings.IsStatusBarEnabled = false;
        settings.AreDefaultContextMenusEnabled = true;
        settings.IsZoomControlEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = true;

        // Attach desktop admin token strictly to loopback engine origin requests (never leaked to external origins).
        core.AddWebResourceRequestedFilter($"{engine.BaseUrl}/*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += (_, args) =>
        {
            if (!IsLoopbackEngineHttpUri(args.Request.Uri, engine.ExpectedPort))
            {
                return;
            }
            args.Request.Headers.SetHeader("X-Siphra-Client", "siphra-desktop");
            args.Request.Headers.SetHeader("X-VoltDM-Client", "voltdm-desktop");
            string? token = EngineManager.ReadAdminApiToken(engine.ProjectRoot);
            if (!string.IsNullOrWhiteSpace(token))
            {
                args.Request.Headers.SetHeader("X-Siphra-Token", token);
                args.Request.Headers.SetHeader("X-VoltDM-Token", token);
            }
        };

        core.PermissionRequested += (_, args) =>
        {
            if (args.PermissionKind == CoreWebView2PermissionKind.ClipboardRead &&
                IsLoopbackEngineHttpUri(args.Uri, engine.ExpectedPort))
            {
                args.State = CoreWebView2PermissionState.Allow;
            }
            else
            {
                args.State = CoreWebView2PermissionState.Deny;
            }
            args.Handled = true;
        };

        core.ContextMenuRequested += (_, args) =>
        {
            // Allow native Cut/Copy/Paste inside editable fields; suppress browser menus elsewhere
            if (!args.ContextMenuTarget.IsEditable)
            {
                args.Handled = true;
                return;
            }
            for (int i = args.MenuItems.Count - 1; i >= 0; i--)
            {
                string name = args.MenuItems[i].Name ?? string.Empty;
                if (name is "inspectElement" or "saveAs" or "print" or "viewSource" or "share" or "back" or "forward" or "reload")
                {
                    args.MenuItems.RemoveAt(i);
                }
            }
        };
    }

    internal static bool IsAllowedNavigationUri(string? rawUri, int expectedPort)
    {
        if (string.IsNullOrWhiteSpace(rawUri)) return false;
        if (string.Equals(rawUri, "about:blank", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }
        return IsLoopbackEngineHttpUri(rawUri, expectedPort);
    }

    internal static bool IsLoopbackEngineHttpUri(string? rawUri, int expectedPort)
    {
        if (string.IsNullOrWhiteSpace(rawUri)) return false;
        if (!Uri.TryCreate(rawUri, UriKind.Absolute, out Uri? uri))
        {
            return false;
        }
        return uri.Scheme.Equals(Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) &&
               uri.Host.Equals("127.0.0.1", StringComparison.Ordinal) &&
               uri.Port == expectedPort &&
               string.IsNullOrEmpty(uri.UserInfo);
    }

    internal static void OpenExternalUrl(string? uri)
    {
        if (string.IsNullOrWhiteSpace(uri)) return;
        if (!Uri.TryCreate(uri, UriKind.Absolute, out Uri? parsed)) return;
        if (!parsed.Scheme.Equals(Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) &&
            !parsed.Scheme.Equals(Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }
        if (parsed.IsUnc) return;
        try
        {
            Process.Start(new ProcessStartInfo(parsed.AbsoluteUri) { UseShellExecute = true });
        }
        catch
        {
            // Ignore shell launch errors
        }
    }

    private void StartSingleInstanceListener()
    {
        _ = Program.ListenForUrlsAsync(Program.PipeName, RequestAddDialog, _cts.Token);
        Task.Run(() =>
        {
            var handles = new WaitHandle[] { _activateEvent, _cts.Token.WaitHandle };
            while (!_cts.IsCancellationRequested)
            {
                try
                {
                    int signaled = WaitHandle.WaitAny(handles);
                    if (signaled == 0 && !IsDisposed && IsHandleCreated)
                    {
                        BeginInvoke(RestoreWindow);
                    }
                    else if (signaled == 1)
                    {
                        break;
                    }
                }
                catch
                {
                    break;
                }
            }
        });
    }

    public void RestoreWindow()
    {
        if (IsDisposed) return;
        ShowInTaskbar = true;
        if (!Visible) Show();
        if (WindowState == FormWindowState.Minimized)
        {
            WindowState = FormWindowState.Normal;
        }
        bool wasTopMost = TopMost;
        TopMost = true;
        TopMost = wasTopMost;
        Activate();
        BringToFront();
    }

    private void ExitApplication()
    {
        _ = ExitApplicationAsync();
    }

    private async Task ExitApplicationAsync()
    {
        if (_isShuttingDown) return;
        _isShuttingDown = true;
        CloseConfirmPopup();
        _forceExit = true;

        _healthCheckTimer.Stop();
        _trayIcon.Visible = false;
        try
        {
            if (Visible) Hide();
        }
        catch { }

        await _engine.StopOwnedServerAsync();
        _cts.Cancel();

        if (IsHandleCreated && !IsDisposed)
        {
            Close();
        }
        Application.Exit();
    }
}
