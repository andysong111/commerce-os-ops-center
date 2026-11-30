param([Parameter(Mandatory)][string]$AgentRoot)
$ErrorActionPreference = 'Stop'
$agent = (Resolve-Path -LiteralPath $AgentRoot).Path
$runner = Join-Path $agent 'scripts/run-1688-payment-review.mjs'
$source = [IO.File]::ReadAllText($runner)
$anchor = 'await client.recordOrderReview(draftId, context.evidenceHash, orderReviewCheckpoint(exportReport), context.previousReviewHash);'
$hook = 'const {prepareInboundAfterReview} = await import("../mobile-work-center/prepare-inbound-after-review.mjs");'
if ($source.IndexOf($anchor) -lt 0 -or $source.IndexOf($anchor) -ne $source.LastIndexOf($anchor)) { throw 'INBOUND_REVIEW_VERSION_UNKNOWN' }
$target = Join-Path $agent 'mobile-work-center'
Push-Location $agent
try {
  $null = New-Item -Path $target -ItemType Directory -Force
  foreach ($name in @('inbound-schedule.mjs','run-inbound-voucher.mjs','run-inbound-voucher.ps1','prepare-inbound-after-review.mjs')) {
    $src = Join-Path $PSScriptRoot $name
    $dest = Join-Path $target $name
    if ([IO.Path]::GetFullPath($src) -ne [IO.Path]::GetFullPath($dest)) { Copy-Item -LiteralPath $src -Destination $dest -Force }
    if ((Get-FileHash -LiteralPath $src).Hash -ne (Get-FileHash -LiteralPath $dest).Hash) { throw 'INBOUND_INSTALL_MISMATCH' }
  }
  if (!$source.Contains($hook)) {
    $next = $source.Replace($anchor, $anchor + [Environment]::NewLine + '    ' + $hook + [Environment]::NewLine + '    console.log(await prepareInboundAfterReview(config.agentRoot,draftId));')
    $temporary = $runner + '.' + [guid]::NewGuid().ToString('N') + '.mjs'
    try {
      [IO.File]::WriteAllText($temporary,$next,[Text.UTF8Encoding]::new($false))
      & node --check $temporary
      if ($LASTEXITCODE -ne 0) { throw 'INBOUND_INSTALL_INVALID' }
      [IO.File]::Replace($temporary,$runner,[Management.Automation.Language.NullString]::Value)
    } finally { if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary } }
  }
} finally { Pop-Location }
Write-Output 'INBOUND_REVIEW_READY'
