# VoltDM Native Windows Desktop Application Architecture (`VoltDM.exe`)

**Authors:** `res-idm` & `arch-lead`  
**Target Binary:** `c:\Users\harun\Documents\SecondBrain\projects\siphra\VoltDM.exe`  
**Source Project:** `c:\Users\harun\Documents\SecondBrain\projects\siphra\native\Siphra.Desktop\`  
**Implementer:** `@api-server`  
**Verifier:** `@qa-verifier`

---

## 1. Root Cause Analysis: Why `VoltDM.bat` Failed to Open a Window

Inspection of `c:\Users\harun\Documents\SecondBrain\projects\siphra\VoltDM.bat` and `VoltDM-Silent.vbs` revealed why double-clicking `VoltDM.bat` produced no visible window:

1. **Unix LF (`\n`) Line Endings in a Windows Batch Script**:
   - Byte inspection of `VoltDM.bat` (`2,381` bytes) showed **`hasCR=False, hasLF=True`**.
   - Windows `cmd.exe` requires CRLF (`\r\n`) for batch scripts containing `goto` labels (`:WAIT_LOOP`, `:OPEN_APP`). With LF-only endings, `cmd.exe` miscalculates label seek offsets and exits prematurely before reaching `:OPEN_APP`.
2. **Fragile Multi-Hop Launcher Chain**:
   - `VoltDM.bat` -> `wscript.exe //B VoltDM-Silent.vbs` -> hidden `node.exe` -> polling loop with unescaped `=>` / `()` inside an `if errorlevel` block -> `msedge.exe --app=http://127.0.0.1:45780`.
   - The user's default browser is **Zen Browser**, and relying on `msedge.exe --app` fails whenever Edge blocks/suppresses app-mode launch or when the batch chain exits early—plus it provides no system tray, no single-instance focus, and no native desktop identity.

**Decision:** Replace the `.bat`/`.vbs` launcher workflow with a true native Windows GUI executable: **`VoltDM.exe`**.

---

## 2. Verified Machine Toolchain & Native Stack Selection

Direct inspection of this Windows host confirmed the following installed components:

| Component | Observed Path / Version | Status |
| :--- | :--- | :--- |
| **.NET SDK** | `C:\Program Files\dotnet\dotnet.exe` (`8.0.418`, `10.0.401`) | Ready |
| **.NET Desktop Runtime** | `Microsoft.WindowsDesktop.App` (`8.0.24`, `10.0.12`) + `Microsoft.WindowsDesktop.App.Ref` | Ready |
| **WebView2 Runtime** | `C:\Program Files (x86)\Microsoft\EdgeWebView\Application` (`157.0.4341.46`) | System-installed |
| **WebView2 NuGet Cache** | `C:\Users\harun\.nuget\packages\microsoft.web.webview2\1.0.3719.77` (`net462` managed DLLs + `win-x64\native\WebView2Loader.dll`) | Cached offline |
| **.NET Framework `csc.exe`** | `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` | Built-in fallback |
| **MSVC / MinGW (`cl`, `gcc`)** | Not on `PATH` | Unavailable |

### Selected Stack: **.NET 8 WinForms (`net8.0-windows`) + WebView2 Single-File `WinExe`**
- **Why `.NET 8 WinForms + WebView2`?**
  - Produces a **single standalone native Windows GUI executable** (`VoltDM.exe`, ~1–2 MB) directly in the project root with **zero stray DLLs** (`PublishSingleFile=true`, `IncludeNativeLibrariesForSelfExtract=true`, `--self-contained false` using the already-installed .NET 8 Desktop Runtime).
  - Builds **100% offline** using `--source "C:\Users\harun\.nuget\packages"` (no NuGet network access needed).
  - Supports `HighDpiMode.PerMonitorV2`, native Win32 Dark Title Bar (`DwmSetWindowAttribute`), embedded multi-resolution `VoltDM.ico`, native `NotifyIcon` System Tray, and `WebView2` with `#09090B` background pre-paint (zero white flash).
- **Fallback Stack (if offline restore ever fails):** Compile directly with `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:winexe /platform:x64 /win32icon:...` referencing the cached `lib\net462\Microsoft.Web.WebView2.*.dll` + `WebView2Loader.dll` placed under `bin\webview2\` and loaded via `AssemblyResolve` + `SetDllDirectory`.

---

## 3. Directory Layout & Build Configuration

```text
c:\Users\harun\Documents\SecondBrain\projects\siphra\
├── VoltDM.exe                         # Compiled single-file Windows GUI executable
├── native\
│   └── Siphra.Desktop\
│       ├── Siphra.Desktop.csproj      # net8.0-windows WinExe project
│       ├── Program.cs                 # Entrypoint, HighDPI, Single-Instance Mutex/Event
│       ├── MainForm.cs                # Dark Win32 Frame + WebView2 Host + Tray Icon
│       ├── EngineManager.cs           # Silent Node.js daemon lifecycle & health probe
│       ├── DarkThemeHelper.cs         # DWM dark title bar + native dark tray menu renderer
│       ├── IconGenerator.cs / VoltDM.ico  # Multi-res (16,32,48,256) embedded app icon
│       └── app.manifest               # PerMonitorV2 DPI + Windows 10/11 compatibility
```

### `Siphra.Desktop.csproj` Specification
```xml
<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>WinExe</OutputType>
    <TargetFramework>net8.0-windows</TargetFramework>
    <UseWindowsForms>true</UseWindowsForms>
    <AssemblyName>VoltDM</AssemblyName>
    <RootNamespace>Siphra.Desktop</RootNamespace>
    <ApplicationIcon>VoltDM.ico</ApplicationIcon>
    <ApplicationManifest>app.manifest</ApplicationManifest>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
    <RuntimeIdentifier>win-x64</RuntimeIdentifier>
    <SelfContained>false</SelfContained>
    <PublishSingleFile>true</PublishSingleFile>
    <IncludeNativeLibrariesForSelfExtract>true</IncludeNativeLibrariesForSelfExtract>
    <EnableCompressionInSingleFile>true</EnableCompressionInSingleFile>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.Web.WebView2" Version="1.0.3719.77" />
  </ItemGroup>
</Project>
```

**Offline Publish Command (run by `@api-server`):**
```powershell
dotnet restore native\Siphra.Desktop\Siphra.Desktop.csproj --source "C:\Users\harun\.nuget\packages"
dotnet publish native\Siphra.Desktop\Siphra.Desktop.csproj -c Release -r win-x64 --no-restore -o .
```
*(Clean up any `.pdb` from project root if desired, leaving `VoltDM.exe` clean.)*

---

## 4. Core Native Component Specifications

### 4.1 Multi-Resolution Embedded Icon (`VoltDM.ico`)
- Generate a clean multi-resolution `.ico` file containing **16×16, 32×32, 48×48, and 256×256** PNG-encoded frames (never low-res GDI upscaling).
- Design: Rounded `#09090B` / `#141417` obsidian squircle with a crisp `#3B82F6` cobalt geometric bolt/down-arrow vector mark matching the SVG brand mark in `src/ui/` (zero emojis).
- Used for:
  1. `<ApplicationIcon>` (Explorer, Taskbar, Alt+Tab, Desktop `.lnk` shortcut).
  2. `MainForm.Icon` and `NotifyIcon.Icon`.

### 4.2 Single-Instance Mutex & Window Activation (`Program.cs`)
- Create a named mutex: `new Mutex(initiallyOwned: true, "Local\\VoltDM_SingleInstance_Mutex", out bool createdNew)`.
- Create/open a named auto-reset event: `new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\VoltDM_ActivateWindow_Event")`.
- **If `!createdNew` (second launch while already running in foreground or system tray)**:
  - Signal the existing `EventWaitHandle` (`activateEvent.Set()`) and exit immediately (`return;`).
- **In the primary instance**:
  - Run a background listener task awaiting `WaitHandle.WaitOne()` on `activateEvent`; marshal to UI thread via `form.BeginInvoke(...)` to restore the window (`Show()`, if `WindowState == Minimized` set `Normal`, `Activate()`, `BringToFront()`).
- **Command-line flags supported**:
  - `--minimized` / `--tray`: Start directly in the System Tray (starts silent Node engine + keeps bridge active at `127.0.0.1:45780` without popping a window).

### 4.3 Silent Node.js Engine Lifecycle (`EngineManager.cs`)
- **Base Directory Resolution**:
  - Use `AppContext.BaseDirectory` (`c:\Users\harun\Documents\SecondBrain\projects\siphra\`). Verify `src\server\index.js` exists there (with parent-dir walk fallback if run from a build subfolder).
- **Node.js Executable Resolution**:
  1. Check `C:\Program Files\nodejs\node.exe`.
  2. Fallback to searching `PATH` for `node.exe`.
  3. If missing, display a clear Turkish `MessageBox` and exit cleanly.
- **Attach-or-Spawn Logic (Zero Port Conflict)**:
  1. Probe `GET http://127.0.0.1:45780/api/health` (`HttpClient` with `500 ms` timeout).
  2. If healthy (`200 OK`): **Attach** without spawning a duplicate Node process (`_ownsServerProcess = false`).
  3. If unreachable: Spawn `node.exe` with:
     ```csharp
     new ProcessStartInfo {
         FileName = nodePath,
         Arguments = $"\"{serverScriptPath}\"",
         WorkingDirectory = projectRoot,
         UseShellExecute = false,
         CreateNoWindow = true,
         WindowStyle = ProcessWindowStyle.Hidden,
         RedirectStandardOutput = true,
         RedirectStandardError = true
     }
     ```
     - **CRITICAL**: `CreateNoWindow = true` + `UseShellExecute = false` guarantees **NO console/cmd window ever flashes**.
     - Drain `OutputDataReceived` / `ErrorDataReceived` asynchronously into `data\voltdm-engine.log` (truncated on startup if `> 2 MB`) so pipe buffers never deadlock!
     - Poll `http://127.0.0.1:45780/api/health` every `100 ms` up to `8000 ms` before navigating WebView2.
- **Clean Shutdown**:
  - On explicit **"Çıkış"** from Tray or `ApplicationExit`: if `_ownsServerProcess && !_serverProc.HasExited`, terminate `_serverProc.Kill(entireProcessTree: true)` cleanly so `node.exe` / child `yt-dlp` processes don't leak.

### 4.4 Native Dark Desktop Window & WebView2 Host (`MainForm.cs`)
- **Window Properties**:
  - `Text = "VoltDM"`
  - `MinimumSize = new Size(1024, 680)`
  - `Size = new Size(1340, 840)` (centers on primary screen, remembers last window bounds/state in `%LOCALAPPDATA%\VoltDM\window.json` optional).
  - `BackColor = Color.FromArgb(9, 9, 11)` (`#09090B` — matches UI background).
- **Native Win32 Dark Title Bar**:
  ```csharp
  [DllImport("dwmapi.dll")]
  private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
  // DWMWA_USE_IMMERSIVE_DARK_MODE = 20 (fallback 19 on older Win10 builds)
  ```
  Call in `OnHandleCreated` so the Windows title bar is native `#09090B`/`#141417` dark instead of bright white!
- **WebView2 Initialization**:
  - User Data Folder: `Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "VoltDM", "WebView2")` (never writes cache inside `projects/siphra/`).
  - Pre-set `webView.DefaultBackgroundColor = Color.FromArgb(9, 9, 11)` before initialization so **zero white flash** occurs.
  - Create `CoreWebView2Environment.CreateAsync(null, userDataFolder)` -> `await webView.EnsureCoreWebView2Async(env)`.
  - Configure `CoreWebView2.Settings`:
    - `IsStatusBarEnabled = false`
    - `AreBrowserAcceleratorKeysEnabled = true` (allows `Ctrl+N`, `Ctrl+K`, `F5` if desired; intercept `Ctrl+W`/`Ctrl+R` cleanly if needed)
    - `AreDefaultContextMenusEnabled = false` (keeps native desktop app feel; enable DevTools only in Debug or via shortcut if needed)
    - `IsZoomControlEnabled = false`
  - **External Navigation Guard**:
    - Hook `CoreWebView2.NewWindowRequested`: cancel in-app popup (`e.Handled = true`) and if `e.Uri` is external (`!e.Uri.StartsWith("http://127.0.0.1:45780")`), open in user's default browser via `Process.Start(new ProcessStartInfo(e.Uri) { UseShellExecute = true })`.
  - Navigate to `http://127.0.0.1:45780` once `EngineManager.EnsureRunningAsync()` succeeds.

### 4.5 System Tray (`NotifyIcon`) & Minimize-to-Tray Behavior
- **Close (`X`) Button Behavior**:
  - Override `OnFormClosing(FormClosingEventArgs e)`:
    - If `e.CloseReason == CloseReason.UserClosing && !_forceExit`:
      - `e.Cancel = true;`
      - `Hide();`
      - Show tray balloon once per session (optional): `"VoltDM arka planda çalışmaya devam ediyor."`
  - This keeps `127.0.0.1:45780` and active downloads alive for Zen Browser & Chromium extensions!
- **System Tray Context Menu (`ContextMenuStrip`, Zero Emojis, Turkish Labels)**:
  - **`VoltDM'yi Aç`** (bold default item; also triggered on tray double-click) -> `RestoreWindow()`
  - **`Yeni İndirme Ekle`** -> `RestoreWindow()` + `webView.CoreWebView2?.ExecuteScriptAsync("document.getElementById('btn-add-url')?.click()")`
  - `ToolStripSeparator`
  - **`Çıkış`** -> sets `_forceExit = true`, disposes `NotifyIcon`, kills owned Node engine if spawned by VoltDM, calls `Application.Exit()`.
- Apply a custom dark `ToolStripProfessionalRenderer` (`#141417` background, `#27272A` border, `#F4F4F5` text, `#1C1C21` hover) so even the tray context menu matches the commercial dark aesthetic!

---

## 5. Desktop Shortcut & Legacy File Handling

1. **Desktop Shortcut Creation (`@api-server`)**:
   - Create `C:\Users\harun\Desktop\VoltDM.lnk` via WScript.Shell COM in PowerShell:
     - `TargetPath`: `c:\Users\harun\Documents\SecondBrain\projects\siphra\VoltDM.exe`
     - `WorkingDirectory`: `c:\Users\harun\Documents\SecondBrain\projects\siphra`
     - `IconLocation`: `c:\Users\harun\Documents\SecondBrain\projects\siphra\VoltDM.exe, 0`
     - `Description`: `VoltDM İndirme Yöneticisi`
2. **Legacy `.bat`/`.vbs` Deprecation**:
   - Remove `VoltDM.bat` and `VoltDM-Silent.vbs` (or keep `package.json` `"start": "node src/server/index.js"` only for headless/automated E2E testing). Users launch solely via `VoltDM.exe` / Desktop shortcut.
3. **Headless Server Note (`src/server/index.js`)**:
   - Ensure `src/server/index.js` never auto-opens a browser tab unless explicitly passed `--open`. When launched by `VoltDM.exe`, it binds `127.0.0.1:45780` silently and serves both the WebView2 desktop UI and browser extension bridge.

---

## 6. Verification Acceptance Criteria (`@qa-verifier`)
1. `VoltDM.exe` exists at `c:\Users\harun\Documents\SecondBrain\projects\siphra\VoltDM.exe` with embedded multi-res icon and `WinExe` PE subsystem (`Subsystem: Windows GUI` — zero console window).
2. `C:\Users\harun\Desktop\VoltDM.lnk` exists and points to `VoltDM.exe`.
3. Launching `VoltDM.exe` (when server is stopped) silently starts `node.exe src\server\index.js` (`CreateNoWindow`), opens a visible `VoltDM` desktop window (`MainWindowHandle != 0`), and serves `http://127.0.0.1:45780/api/health` (`200 OK`).
4. Launching `VoltDM.exe` a second time activates the existing window without spawning a duplicate process or `EADDRINUSE` crash.
5. `VoltDM.bat` is removed / no longer needed for desktop usage.
