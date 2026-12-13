using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace Siphra.Desktop;

internal static class Program
{
    private const string MutexName = @"Local\Siphra_SingleInstance_Mutex";
    private const string ActivateEventName = @"Local\Siphra_ActivateWindow_Event";
    private const int MaxUrlLength = 4096;
    private static readonly Encoding WireEncoding = new UTF8Encoding(false, true);
    internal static readonly string PipeName = $"Siphra.AddUrl.{System.Diagnostics.Process.GetCurrentProcess().SessionId}";

    internal static bool IsDownloadUrl(string? value) =>
        value is { Length: > 0 and <= MaxUrlLength } &&
        !value.Any(c => char.IsControl(c) || char.IsWhiteSpace(c)) &&
        Uri.TryCreate(value, UriKind.Absolute, out var uri) &&
        uri.Scheme is "http" or "https" && uri.Host.Length > 0 &&
        uri.IsWellFormedOriginalString();

    internal static async Task<bool> ForwardUrlAsync(string name, string url)
    {
        if (!IsDownloadUrl(url)) return false;
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            byte[] data = WireEncoding.GetBytes(url);
            while (true)
            {
                timeout.Token.ThrowIfCancellationRequested();
                try
                {
                    using var pipe = new NamedPipeClientStream(".", name, PipeDirection.Out,
                        PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly,
                        System.Security.Principal.TokenImpersonationLevel.Identification);
                    await pipe.ConnectAsync(350, timeout.Token);
                    await pipe.WriteAsync(BitConverter.GetBytes(data.Length), timeout.Token);
                    await pipe.WriteAsync(data, timeout.Token);
                    return true;
                }
                catch (Exception ex) when (ex is IOException or TimeoutException)
                {
                    await Task.Delay(50, timeout.Token);
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or OperationCanceledException or EncoderFallbackException)
        {
            return false;
        }
    }

    private const int ListenerCount = 4;

    internal static Task ListenForUrlsAsync(string name, Action<string> receive, CancellationToken ct) =>
        Task.WhenAll(Enumerable.Range(0, ListenerCount).Select(_ => ListenWorkerAsync(name, receive, ct)));

    private static async Task ListenWorkerAsync(string name, Action<string> receive, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                using var pipe = new NamedPipeServerStream(name, PipeDirection.In, ListenerCount,
                    PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await pipe.WaitForConnectionAsync(ct);
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
                timeout.CancelAfter(TimeSpan.FromSeconds(2));
                byte[] header = new byte[sizeof(int)];
                await pipe.ReadExactlyAsync(header, timeout.Token);
                int length = BitConverter.ToInt32(header);
                if (length <= 0 || length > MaxUrlLength * 3) continue;
                byte[] data = new byte[length];
                await pipe.ReadExactlyAsync(data, timeout.Token);
                string url = WireEncoding.GetString(data);
                if (!ct.IsCancellationRequested && IsDownloadUrl(url)) receive(url);
            }
            catch (Exception ex) when (ex is OperationCanceledException or DecoderFallbackException or EndOfStreamException)
            {
                // Discard an incomplete or malformed request and accept the next client.
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                await Task.Delay(250);
            }
        }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool SetDllDirectory(string lpPathName);

    [STAThread]
    private static void Main(string[] args)
    {
        ConfigureNativeDllSearchPath();

        using var activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateEventName);
        using var mutex = new Mutex(initiallyOwned: true, MutexName, out bool createdNew);

        string? url = args.FirstOrDefault(IsDownloadUrl);
        if (!createdNew)
        {
            if (url == null || !ForwardUrlAsync(PipeName, url).GetAwaiter().GetResult())
                activateEvent.Set();
            return;
        }

        bool startMinimized = args.Any(a =>
            a.Equals("--minimized", StringComparison.OrdinalIgnoreCase) ||
            a.Equals("--tray", StringComparison.OrdinalIgnoreCase));

        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        using var form = new MainForm(activateEvent, startMinimized && url == null, url);
        Application.Run(form);
    }

    private static void ConfigureNativeDllSearchPath()
    {
        try
        {
            string? root = EngineManager.FindProjectRootStatic();
            if (!string.IsNullOrEmpty(root))
            {
                string binDir = Path.Combine(root, "bin");
                if (Directory.Exists(binDir))
                {
                    SetDllDirectory(binDir);
                }
            }

            NativeLibrary.SetDllImportResolver(typeof(CoreWebView2Environment).Assembly, (libraryName, _, _) =>
            {
                if (libraryName.Equals("WebView2Loader.dll", StringComparison.OrdinalIgnoreCase) ||
                    libraryName.Equals("WebView2Loader", StringComparison.OrdinalIgnoreCase))
                {
                    string? projRoot = EngineManager.FindProjectRootStatic();
                    if (!string.IsNullOrEmpty(projRoot))
                    {
                        string candidate = Path.Combine(projRoot, "bin", "WebView2Loader.dll");
                        if (File.Exists(candidate) && NativeLibrary.TryLoad(candidate, out IntPtr handle))
                        {
                            return handle;
                        }
                    }
                }
                return IntPtr.Zero;
            });
        }
        catch
        {
            // Ignore search path errors
        }
    }
}
