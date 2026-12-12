$ErrorActionPreference = 'Stop'
$agentDir = Join-Path $env:LOCALAPPDATA 'CommerceOS/OrderRetirement'
$driverDir = Join-Path $env:LOCALAPPDATA 'CommerceOS/NovemberWorksheet100'
foreach ($required in @('runner.cjs', 'chrome.cjs', 'recovery-bcodes.json')) {
  if (!(Test-Path -LiteralPath (Join-Path $driverDir $required))) { throw "Order review dependency missing: $required" }
}
$nodeExecutable = (Get-Command node.exe).Source
& $nodeExecutable (Join-Path $PSScriptRoot 'build.cjs') $agentDir
if ($LASTEXITCODE -ne 0) { throw 'Local build failed' }
$agentScript = Join-Path $agentDir 'server.cjs'
$dataPaths = @($env:COMMERCE_OS_LOCAL_AGENT_DATA_DIR, (Join-Path $PSScriptRoot '../data'), (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Commerce OS/commerce-os-ops-center/local-agent/data'))
$dailyDir = $dataPaths | Where-Object { $_ -and (Test-Path -LiteralPath $_) -and (Get-ChildItem -LiteralPath $_ -Filter 'shopling-daily-fulfillment-*.json' | Select-Object -First 1) } | Select-Object -First 1
if ($dailyDir) {
  [IO.File]::WriteAllText((Join-Path $agentDir 'collection-dir.txt'),(Resolve-Path -LiteralPath $dailyDir).Path)
}
$launcher = Join-Path $agentDir 'start.vbs'
$quotedCommand = '"""' + $nodeExecutable + '"" ""' + $agentScript + '"""'
[IO.File]::WriteAllText($launcher, ('CreateObject("WScript.Shell").Run ' + $quotedCommand + ', 0, False'),[Text.Encoding]::Unicode)
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Commerce OS Order Retirement.lnk'))
$shortcut.TargetPath = Join-Path $env:WINDIR 'System32/wscript.exe'
$shortcut.Arguments = '"' + $launcher + '"'
$shortcut.WorkingDirectory = $agentDir
$shortcut.Save()
if (!(Get-NetTCPConnection -State Listen -LocalPort 18654 -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath $nodeExecutable -ArgumentList ('"' + $agentScript + '"') -WorkingDirectory $agentDir -WindowStyle Hidden
}
