using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Siphra.Desktop;

internal enum PopupCancelOutcome
{
    Empty,
    AdvancedToNext,
    TimedOut
}

internal sealed class ConfirmPopupForm : Form
{
    private readonly EngineManager _engine;
    private readonly CoreWebView2Environment _webViewEnv;
    private readonly WebView2 _webView = new();
    private readonly Action<string> _themeChanged;
    private readonly Action<string> _log;
    private readonly Action? _onPopupReady;
    private TaskCompletionSource<PopupCancelOutcome>? _cancelOutcomeTcs;
    private bool _isLightTheme;
    private bool _resolved;
    private bool _forceClose;
    private bool _isClosing;
    private bool _cancelInProgress;

    internal ConfirmPopupForm(EngineManager engine, CoreWebView2Environment environment,
        Color initialBackColor, Icon? icon, Action<string> themeChanged, Action<string> log, Action? onPopupReady = null)
    {
        _engine = engine;
        _webViewEnv = environment;
        _themeChanged = themeChanged;
        _log = log;
        _onPopupReady = onPopupReady;
        _isLightTheme = initialBackColor == MainForm.LightBackground;

        SuspendLayout();
        Text = "Siphra";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        TopMost = true;
        ShowInTaskbar = false;
        ClientSize = new Size(500, 445);
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoScaleMode = AutoScaleMode.Dpi;
        if (icon != null) Icon = icon;
        _webView.Dock = DockStyle.Fill;
        SetColors(initialBackColor);
        Controls.Add(_webView);
        ResumeLayout(false);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        DarkThemeHelper.SetTitleBarTheme(Handle, !_isLightTheme);
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        try
        {
            await _webView.EnsureCoreWebView2Async(_webViewEnv);
            if (IsDisposed || Disposing || _forceClose) return;
            var core = _webView.CoreWebView2;
            MainForm.ConfigureWebView(core, _engine);
            core.NavigationStarting += (_, args) =>
            {
                if (MainForm.IsAllowedNavigationUri(args.Uri, _engine.ExpectedPort)) return;
                args.Cancel = true;
                MainForm.OpenExternalUrl(args.Uri);
            };
            core.NewWindowRequested += (_, args) => args.Handled = true;
            core.ProcessFailed += (_, args) =>
            {
                _log($"Confirm popup WebView2 failure: {args.ProcessFailedKind}");
                ScheduleClose(force: true);
            };
            core.NavigationCompleted += async (_, args) =>
            {
                if (ShouldCloseOnNavigationCompleted(args.IsSuccess, args.WebErrorStatus, core.Source, _engine.ExpectedPort))
                {
                    _log($"Confirm popup navigation failed: {args.WebErrorStatus}");
                    ScheduleClose(force: true);
                    return;
                }
                if (!args.IsSuccess || !MainForm.IsLoopbackEngineHttpUri(core.Source, _engine.ExpectedPort)) return;
                try { await _webView.ExecuteScriptAsync(MainForm.ThemeReporterScript); }
                catch (Exception ex) { _log($"Confirm popup theme: {ex.Message}"); }
            };
            core.WebMessageReceived += (_, args) =>
            {
                if (!MainForm.IsLoopbackEngineHttpUri(args.Source, _engine.ExpectedPort)) return;
                var json = args.WebMessageAsJson;
                switch (ParseDesktopMessageType(json))
                {
                    case "confirmPopupReady":
                        if (!ShouldHandlePopupReady(_resolved, _forceClose, _isClosing, IsDisposed, Disposing)) return;
                        _cancelOutcomeTcs?.TrySetResult(PopupCancelOutcome.AdvancedToNext);
                        _onPopupReady?.Invoke();
                        BringPopupToFront();
                        return;
                    case "confirmPopupEmpty":
                        _resolved = true;
                        _cancelOutcomeTcs?.TrySetResult(PopupCancelOutcome.Empty);
                        ScheduleClose(force: false);
                        return;
                }
                if (MainForm.ParseTheme(json) is string theme)
                {
                    ApplyTheme(theme);
                    _themeChanged(theme);
                }
            };
            core.Navigate(BuildPopupUrl(_engine.BaseUrl));
        }
        catch (Exception ex)
        {
            _log($"Confirm popup initialization: {ex.Message}");
            ScheduleClose(force: true);
        }
    }

    internal void BringPopupToFront()
    {
        if (IsDisposed || Disposing) return;
        Activate();
        BringToFront();
    }

    private void SetColors(Color background)
    {
        BackColor = _webView.DefaultBackgroundColor = background;
        ForeColor = _isLightTheme ? Color.FromArgb(23, 29, 41) : Color.FromArgb(244, 244, 245);
    }

    internal void ApplyTheme(string theme)
    {
        if (IsDisposed || Disposing) return;
        _isLightTheme = theme == "light";
        SetColors(_isLightTheme ? MainForm.LightBackground : MainForm.DarkBackground);
        if (IsHandleCreated) DarkThemeHelper.SetTitleBarTheme(Handle, !_isLightTheme);
    }

    internal bool IsClosingOrResolved =>
        ShouldDeferPopupReopen(_resolved, _forceClose, _isClosing, _cancelInProgress, IsDisposed, Disposing);

    private void ScheduleClose(bool force)
    {
        if (force) _forceClose = true;
        _isClosing = true;
        if (IsDisposed || Disposing) return;
        if (IsHandleCreated)
        {
            BeginInvoke(() =>
            {
                if (!IsDisposed && !Disposing) Close();
            });
        }
        else
        {
            Close();
        }
    }

    internal void ForceClose()
    {
        _forceClose = true;
        _isClosing = true;
        if (!IsDisposed && !Disposing) Close();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (e.CloseReason == CloseReason.UserClosing && !_resolved && !_forceClose && _webView.CoreWebView2 != null)
        {
            if (_cancelInProgress)
            {
                e.Cancel = true;
                base.OnFormClosing(e);
                return;
            }
            var outcomeTcs = new TaskCompletionSource<PopupCancelOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            _cancelOutcomeTcs = outcomeTcs;
            _cancelInProgress = true;
            e.Cancel = true;
            _ = CancelPendingAndCloseAsync(outcomeTcs);
            base.OnFormClosing(e);
            return;
        }
        if (!e.Cancel) _isClosing = true;
        base.OnFormClosing(e);
    }

    private async Task CancelPendingAndCloseAsync(TaskCompletionSource<PopupCancelOutcome> outcomeTcs)
    {
        // Let the first WM_CLOSE finish before a script error can trigger another Close.
        await Task.Yield();
        PopupCancelOutcome outcome = PopupCancelOutcome.TimedOut;
        try
        {
            if (IsDisposed || _resolved || _forceClose) return;
            var clicked = await _webView.ExecuteScriptAsync("""
                (() => {
                    const cancel = document.getElementById('confirmDownloadCancel');
                    if (!cancel || cancel.disabled) return false;
                    cancel.click();
                    return true;
                })();
                """).WaitAsync(TimeSpan.FromMilliseconds(500));
            if (clicked == "true")
            {
                var completed = await Task.WhenAny(outcomeTcs.Task, Task.Delay(500));
                if (completed == outcomeTcs.Task) outcome = outcomeTcs.Task.Result;
            }
        }
        catch (Exception ex) { _log($"Confirm popup cancellation: {ex.Message}"); }
        finally
        {
            if (ReferenceEquals(_cancelOutcomeTcs, outcomeTcs)) _cancelOutcomeTcs = null;
            _cancelInProgress = false;
            if (ShouldForceCloseAfterCancel(outcome, IsDisposed, _resolved)) ForceClose();
        }
    }

    internal static bool ShouldForceCloseAfterCancel(PopupCancelOutcome outcome, bool isDisposed, bool isResolved) =>
        outcome != PopupCancelOutcome.AdvancedToNext && !isDisposed && !isResolved;

    internal static bool ShouldHandlePopupReady(
        bool isResolved,
        bool forceClose,
        bool isClosing,
        bool isDisposed,
        bool disposing) =>
        !(isResolved || forceClose || isClosing || isDisposed || disposing);

    internal static bool ShouldDeferPopupReopen(
        bool isResolved,
        bool forceClose,
        bool isClosing,
        bool cancelInProgress,
        bool isDisposed,
        bool disposing) =>
        isResolved || forceClose || isClosing || cancelInProgress || isDisposed || disposing;

    internal static bool ShouldCloseOnNavigationCompleted(
        bool isSuccess,
        CoreWebView2WebErrorStatus errorStatus,
        string? sourceUri,
        int expectedPort) =>
        !isSuccess && !(errorStatus == CoreWebView2WebErrorStatus.OperationCanceled &&
                        MainForm.IsLoopbackEngineHttpUri(sourceUri, expectedPort));

    protected override void Dispose(bool disposing)
    {
        if (disposing) _webView.Dispose();
        base.Dispose(disposing);
    }

    internal static string BuildPopupUrl(string baseUrl)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(baseUrl);
        return $"{baseUrl.TrimEnd('/')}/?popup=confirm";
    }

    internal static string? ParseDesktopMessageType(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return null;
        try
        {
            using var message = JsonDocument.Parse(json);
            var value = message.RootElement;
            if (value.ValueKind == JsonValueKind.Object && value.TryGetProperty("type", out var type))
                value = type;
            if (value.ValueKind != JsonValueKind.String) return null;
            return value.ValueEquals("openConfirmPopup") ? "openConfirmPopup" :
                value.ValueEquals("focusWindow") ? "focusWindow" :
                value.ValueEquals("confirmPopupReady") ? "confirmPopupReady" :
                value.ValueEquals("confirmPopupEmpty") ? "confirmPopupEmpty" : null;
        }
        catch (JsonException) { return null; }
    }
}
