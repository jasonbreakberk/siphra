#ifndef AppVersion
  #define AppVersion "0.1.2-alpha"
#endif
#ifndef SourceDir
  #define SourceDir "..\release\staging\Siphra-Portable-win-x64"
#endif
#ifndef OutputDir
  #define OutputDir "..\release"
#endif

[Setup]
AppId={{8D6B4F9A-5E3C-4A2B-9C1D-7F4E2B8A6C10}
AppName=Siphra
AppVersion={#AppVersion}
AppVerName=Siphra {#AppVersion}
AppPublisher=Harun Celebi
AppPublisherURL=https://github.com/jasonbreakberk/siphra
AppSupportURL=https://github.com/jasonbreakberk/siphra/issues
AppUpdatesURL=https://github.com/jasonbreakberk/siphra/releases
DefaultDirName={localappdata}\Programs\Siphra
DefaultGroupName=Siphra
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutputDir}
OutputBaseFilename=Siphra-Setup-win-x64
SetupIconFile=..\native\Siphra.Desktop\Siphra.ico
UninstallDisplayIcon={app}\Siphra.exe
UninstallDisplayName=Siphra {#AppVersion}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Languages]
Name: "turkish"; MessagesFile: "compiler:Languages\Turkish.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Siphra"; Filename: "{app}\Siphra.exe"; IconFilename: "{app}\Siphra.exe"
Name: "{group}\{cm:UninstallProgram,Siphra}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Siphra"; Filename: "{app}\Siphra.exe"; IconFilename: "{app}\Siphra.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Siphra.exe"; Description: "{cm:LaunchProgram,Siphra}"; Flags: nowait postinstall skipifsilent

[Code]
function HasDotNet8DesktopRuntime(): Boolean;
var
  FindRec: TFindRec;
  BaseDir: String;
begin
  Result := False;
  BaseDir := ExpandConstant('{pf}\dotnet\shared\Microsoft.WindowsDesktop.App');
  if FindFirst(BaseDir + '\8.*', FindRec) then
  begin
    Result := True;
    FindClose(FindRec);
  end;
end;

function InitializeSetup(): Boolean;
var
  ErrorCode: Integer;
begin
  Result := True;
  if not HasDotNet8DesktopRuntime() then
  begin
    if MsgBox(
      'Siphra requires Microsoft .NET 8 Desktop Runtime (x64).' + #13#10 +
      'Siphra icin Microsoft .NET 8 Desktop Runtime (x64) gereklidir.' + #13#10#13#10 +
      'Open the official download page now? / Resmi indirme sayfasini simdi ac?',
      mbConfirmation, MB_YESNO
    ) = IDYES then
    begin
      ShellExec('open', 'https://dotnet.microsoft.com/en-us/download/dotnet/8.0', '', '', SW_SHOWNORMAL, ewNoWait, ErrorCode);
    end;
  end;
end;
