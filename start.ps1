param([switch]$Headless)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:TMP = Join-Path $PSScriptRoot '.cache\tmp'
$env:TEMP = $env:TMP
$env:TMPDIR = $env:TMP
$env:HOME = Join-Path $PSScriptRoot '.cache\home'
$env:USERPROFILE = $env:HOME
$env:APPDATA = Join-Path $env:HOME 'AppData\Roaming'
$env:LOCALAPPDATA = Join-Path $env:HOME 'AppData\Local'
$env:XDG_CACHE_HOME = Join-Path $PSScriptRoot '.cache'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:NODE_COMPILE_CACHE = Join-Path $PSScriptRoot '.cache\node'
foreach ($f in $env:TMP,$env:HOME,$env:APPDATA,$env:LOCALAPPDATA,'data') {New-Item -ItemType Directory -Path $f -Force | Out-Null}
$base = 'http://127.0.0.1:17731'
function Get-GameOpsStatus {
  try {return Invoke-RestMethod -Uri "$base/health" -TimeoutSec 2 -UseBasicParsing} catch {return $null}
}
$check = Get-GameOpsStatus
if (!$check) {
  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $proc = Start-Process -FilePath $node -ArgumentList '--no-warnings','server.mjs' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput "$PSScriptRoot\data\service.log" -RedirectStandardError "$PSScriptRoot\data\service-error.log"
  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 350
    if ($proc.HasExited) {throw 'Cannot start service. See data/service-error.log.'}
    $check = Get-GameOpsStatus
    if ($check) {break}
  }
  if (!$check) {throw 'Service did not respond. See data/service-error.log.'}
  Set-Content -LiteralPath "$PSScriptRoot\data\service.pid" -Value $proc.Id -Encoding ascii
}
if ($check.app -ne 'gameops-local' -or $check.root.TrimEnd('\') -ne $PSScriptRoot.TrimEnd('\')) {throw 'The port is in use by another application.'}
Write-Host "GameOps local  $base"
if (!$Headless) {Start-Process -FilePath $base}
