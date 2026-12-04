Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
serverRoot = fso.GetParentFolderName(scriptDir)
serverEntry = serverRoot & "\src\server.mjs"

shell.CurrentDirectory = serverRoot
' Window style 0 = hidden (no console window), False = do not wait
shell.Run "node """ & serverEntry & """", 0, False
