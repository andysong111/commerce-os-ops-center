$ErrorActionPreference = 'Stop'
$agentDir = Join-Path $env:LOCALAPPDATA 'CommerceOS/OrderRetirement'
$driverDir = Join-Path $env:LOCALAPPDATA 'CommerceOS/NovemberWorksheet100'
if (!(Test-Path -LiteralPath (Join-Path $driverDir 'recovery-browser.cjs'))) { throw 'A21 local sender is not installed' }
$nodeExecutable = (Get-Command node.exe).Source
& $nodeExecutable (Join-Path $PSScriptRoot 'build.cjs') $agentDir
if ($LASTEXITCODE -ne 0) { throw 'Local build failed' }
$agentScript = Join-Path $agentDir 'server.cjs'
$launcher = Join-Path $agentDir 'start.vbs'
$quotedCommand = '"""' + $nodeExecutable + '"" ""' + $agentScript + '"""'
[IO.File]::WriteAllText($launcher, ('CreateObject("WScript.Shell").Run ' + $quotedCommand + ', 0, False'),[Text.Encoding]::Unicode)
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Commerce OS Order Retirement.lnk'))
$shortcut.TargetPath = Join-Path $env:WINDIR 'System32/wscript.exe'
$shortcut.Arguments = '"' + $launcher + '"'
$shortcut.WorkingDirectory = $agentDir
$shortcut.Save()
if (!(Get-NetTCPConnection -State Listen -LocalPort 18653 -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath $nodeExecutable -ArgumentList ('"' + $agentScript + '"') -WorkingDirectory $agentDir -WindowStyle Hidden
}
