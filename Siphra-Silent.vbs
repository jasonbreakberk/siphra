' Siphra - silent launcher (no console window)
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
siphraExePath = fso.BuildPath(baseDir, "Siphra.exe")
nodeExePath = fso.BuildPath(baseDir, "node\node.exe")
serverJsPath = fso.BuildPath(baseDir, "src\server\index.js")

sh.CurrentDirectory = baseDir
If fso.FileExists(siphraExePath) Then
    sh.Run """" & siphraExePath & """ --minimized", 0, False
ElseIf fso.FileExists(nodeExePath) And fso.FileExists(serverJsPath) Then
    sh.Run """" & nodeExePath & """ """ & serverJsPath & """", 0, False
ElseIf fso.FileExists(serverJsPath) Then
    sh.Run "node """ & serverJsPath & """", 0, False
Else
    MsgBox "Siphra.exe veya Node.js bulunamadi.", 16, "Siphra"
End If