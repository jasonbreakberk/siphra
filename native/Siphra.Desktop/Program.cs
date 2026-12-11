using System;
using System.IO;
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

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool SetDllDirectory(string lpPathName);

    [STAThread]
    private static void Main(string[] args)
    {
        ConfigureNativeDllSearchPath();

        using var activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateEventName);
        using var mutex = new Mutex(initiallyOwned: true, MutexName, out bool createdNew);

        if (!createdNew)
        {
            activateEvent.Set();
            return;
        }

        bool startMinimized = args.Any(a =>
            a.Equals("--minimized", StringComparison.OrdinalIgnoreCase) ||
            a.Equals("--tray", StringComparison.OrdinalIgnoreCase));

        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        using var form = new MainForm(activateEvent, startMinimized);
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
