$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$base = 'http://127.0.0.1:17731'
$check = Invoke-RestMethod -UseBasicParsing -Uri "$base/health" -TimeoutSec 2
$target = [int](Get-Content -LiteralPath 'data\service.pid' -Raw)
if ($check.app -ne 'gameops-local' -or $check.root.TrimEnd('\') -ne $PSScriptRoot.TrimEnd('\') -or $check.pid -ne $target) {throw 'Unexpected service or PID.'}
if ($check.busy) {throw 'Task in progress. Wait for completion before stopping.'}
$service = Get-Process -Id $target
if ($service.ProcessName -ne 'node') {throw 'Unexpected process.'}
Stop-Process -InputObject $service
Write-Host 'GameOps stopped.'
