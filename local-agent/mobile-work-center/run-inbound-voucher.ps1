param(
  [Parameter(Mandatory)][ValidateSet('preview','stage','locations','post')][string]$Action,
  [Parameter(Mandatory)][ValidatePattern('^fast-purchase-draft:[a-f0-9]{20}$')][string]$DraftId,
  [Parameter(Mandatory)][string]$AgentRoot,
  [string]$ExpectedHash = ''
)
$ErrorActionPreference = 'Stop'
$settings = Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'CommerceOS/MobileWorkCenter/connection.json') -Raw | ConvertFrom-Json
if ($settings.allowBusiness -ne $true -or $settings.endpoint -cne 'https://commerce-os-ops-center.vercel.app/api/mobile-work-center') { throw 'INBOUND_PC_CONFIG' }
$protectedToken = ConvertTo-SecureString -String $settings.encryptedToken
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($protectedToken)
try {
  $connection = @{ endpoint = $settings.endpoint; allowBusiness = $true; agentToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } | ConvertTo-Json -Compress
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
  $protectedToken.Dispose()
}
try {
  $connection | & node (Join-Path $PSScriptRoot 'run-inbound-voucher.mjs') $Action $DraftId $AgentRoot $ExpectedHash
  exit $LASTEXITCODE
} finally { $connection = $null }
