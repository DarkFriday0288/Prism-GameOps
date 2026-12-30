param([switch]$Headless,[switch]$Stop,[switch]$Build,[switch]$Check,[switch]$Refresh,[switch]$RefreshPersona,[switch]$RefreshChat,[switch]$RefreshWorkers)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath $PSScriptRoot
$root = $PSScriptRoot
$front = Join-Path $root 'Prism\prism_frontend'
$back = Join-Path $root 'Prism\prism_backend'
$python = Join-Path $root '.cache\prism-venv\Scripts\python.exe'
$node = (Get-Command node.exe -ErrorAction Stop).Source
$env:TMP = Join-Path $root '.cache\tmp'
$env:TEMP = $env:TMP
$env:TMPDIR = $env:TMP
$env:HOME = Join-Path $root '.cache\home'
$env:USERPROFILE = $env:HOME
$env:APPDATA = Join-Path $env:HOME 'AppData\Roaming'
$env:LOCALAPPDATA = Join-Path $env:HOME 'AppData\Local'
$env:XDG_CACHE_HOME = Join-Path $root '.cache'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONNOUSERSITE = '1'
$env:PYTHONUTF8 = '1'
$env:PYTHONPATH=$back
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $root '.cache\browsers'
$env:UV_CACHE_DIR = Join-Path $root '.cache\uv'
$env:PIP_CACHE_DIR = Join-Path $root '.cache\pip'
$env:npm_config_cache = Join-Path $root '.cache\npm'
$env:NEXT_TELEMETRY_DISABLED = '1'
$env:PRISM_GAMEOPS_ENABLED='1'
$env:NEXT_PUBLIC_GAMEOPS_ENABLED='1'
$env:PRISM_PROJECT_TEMP='1'
$env:PRISM_LOCAL_STUDIO='1'
$env:NEXT_PUBLIC_PRISM_LOCAL_STUDIO='1'
$env:PRISM_RUNTIME_DATA_DIR=Join-Path $root 'data\prism\runtime'
$env:PRISM_BACKEND_HOST='127.0.0.1'
$env:PRISM_BACKEND_PORT='17732'
$env:PRISM_BACKEND_URL='http://127.0.0.1:17732'
$env:AUTOMATION_WORKER_URL='http://127.0.0.1:17734'
$env:AUTOMATION_WORKER_HOST='127.0.0.1'
$env:AUTOMATION_WORKER_PORT='17734'
$env:PLAYWRIGHT_AUTO_INSTALL='0'
$env:PRISM_LOGIN_HEADLESS='1'
$env:PRISM_INTERNAL_BACKEND_URL=$env:PRISM_BACKEND_URL
$env:NEXT_PUBLIC_BACKEND_URL=$env:PRISM_BACKEND_URL
$env:NEXT_PUBLIC_API_BASE=$env:PRISM_BACKEND_URL
$env:PRISM_FRONTEND_PORT='17733'
$env:PRISM_PERSONA_SOURCE=Join-Path $root 'data\prism\persona'
$gateway=Join-Path $root 'tools\mihomo\mihomo.exe'
$gatewayHome=Join-Path $env:PRISM_PERSONA_SOURCE 'proxies'
$env:PRISM_CMS_URL=''
$env:PRISM_HERMES_PROXY_TARGET=''
$env:PRISM_HERMES_SOURCE=Join-Path $root 'Prism\tools\hermes-agent'
$env:PRISM_HERMES_PYTHON=Join-Path $root '.cache\hermes-venv\Scripts\python.exe'
$env:PRISM_HERMES_HOME=Join-Path $root 'data\prism\hermes-home'
$env:PRISM_HERMES_DASHBOARD_PORT='9119'
$env:PRISM_HERMES_DASHBOARD_PUBLIC_URL='http://127.0.0.1:9119/'
$env:PRISM_HERMES_AUTO_GATEWAY='0'
$env:NO_PROXY='127.0.0.1,localhost'
$env:OMP_NUM_THREADS='2'
$env:NODE_OPTIONS='--max-old-space-size=4608'
foreach ($folder in $env:TMP,$env:HOME,$env:APPDATA,$env:LOCALAPPDATA,'data') {
  New-Item -ItemType Directory -Path $folder -Force | Out-Null
}
$ui='http://127.0.0.1:17733/gameops'
function Test-GameOpsPort([int]$Port) {
  $client=New-Object System.Net.Sockets.TcpClient
  try { return $client.ConnectAsync('127.0.0.1',$Port).Wait(350) -and $client.Connected }
  catch { return $false }
  finally { $client.Dispose() }
}
function Get-GameOpsChild([string]$Name) {
  $file="$root\data\prism-$Name.process.json"
  if (!(Test-Path -LiteralPath $file)) {return $null}
  $saved=Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
  $child=Get-Process -Id $saved.id -ErrorAction SilentlyContinue
  if ($child -and $child.StartTime.ToUniversalTime().Ticks.ToString() -eq $saved.start -and $child.Path -eq $saved.path) {return $child}
  return $null
}
function Stop-GameOpsChild([string]$Name) {
  $child=Get-GameOpsChild $Name
  if ($child) {
    $items=Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$child.Id)
    foreach($item in $items) {
      if ($item.Name -eq 'python.exe' -and ($item.CommandLine -like '*local_studio.py*' -or
          ($Name -eq 'hermes' -and $item.CommandLine -like '*prism-hermes.py*') -or
          ($Name -in @('persona-api','persona-ui') -and $item.CommandLine -like '*prism-persona.py*'))) {
        Stop-Process -Id $item.ProcessId -ErrorAction SilentlyContinue
      }
    }
    if (!$child.HasExited) {Stop-Process -InputObject $child -ErrorAction SilentlyContinue}
    [void]$child.WaitForExit(5000)
  }
}
if ($Stop) {
  $managedDashboard=[bool](Get-GameOpsChild 'hermes')
  $managedModel=[bool](Get-GameOpsChild 'model')
  $managedQueue=[bool](Get-GameOpsChild 'redis')
  $managedPersona=[bool](Get-GameOpsChild 'persona-api')
  $managedPersonaUI=[bool](Get-GameOpsChild 'persona-ui')
  $managedGateway=[bool](Get-GameOpsChild 'gateway')
  Stop-GameOpsChild 'web'
  Stop-GameOpsChild 'hermes'
  Stop-GameOpsChild 'model'
  Stop-GameOpsChild 'api'
  Stop-GameOpsChild 'login'
  Stop-GameOpsChild 'publish'
  Stop-GameOpsChild 'redis'
  Stop-GameOpsChild 'persona-ui'
  Stop-GameOpsChild 'persona-api'
  Stop-GameOpsChild 'gateway'
  for ($i=0; $i -lt 20; $i++) {
    $running=(Test-GameOpsPort 17733) -or (Test-GameOpsPort 17732) -or (Test-GameOpsPort 17734) -or ($managedGateway -and (Test-GameOpsPort 9093)) -or ($managedDashboard -and (Test-GameOpsPort 9119))
    $running=$running -or ($managedModel -and (Test-GameOpsPort 17735))
    $running=$running -or ($managedQueue -and (Test-GameOpsPort 17736)) -or ($managedPersona -and (Test-GameOpsPort 8787)) -or ($managedPersonaUI -and (Test-GameOpsPort 5173))
    if (!$running) {break}
    Start-Sleep -Milliseconds 250
  }
  if ($running) {
    throw 'A Prism service is still running. No unrelated process was stopped.'
  }
  Write-Host 'Prism stopped. The original GameOps worker is independent.'
  exit 0
}
function Start-GameOpsChild([string]$Name,[int]$Port,[string]$Exe,[string]$Working,[string[]]$Flags) {
  if ($Port -eq 0 -and (Get-GameOpsChild $Name)) {return}
  if ($Port -gt 0 -and (Test-GameOpsPort $Port)) {
    if (!(Get-GameOpsChild $Name)) {throw "Port $Port is occupied by another application."}
    return
  }
  $proc=Start-Process -FilePath $Exe -WorkingDirectory $Working -ArgumentList $Flags -PassThru -WindowStyle Hidden -RedirectStandardOutput "$root\data\prism-$Name.log" -RedirectStandardError "$root\data\prism-$Name.err.log"
  @{id=$proc.Id;start=$proc.StartTime.ToUniversalTime().Ticks.ToString();path=[IO.Path]::GetFullPath($Exe)} | ConvertTo-Json | Set-Content -LiteralPath "$root\data\prism-$Name.process.json" -Encoding UTF8
  for ($i=0;$i -lt 120;$i++) {
    if ($proc.HasExited) {throw "$Name exited. See data/prism-$Name.err.log"}
    if ($Port -eq 0 -or (Test-GameOpsPort $Port)) {return}
    Start-Sleep -Milliseconds 400
  }
  throw "Timeout waiting for Prism $Name. See data/prism-$Name.err.log"
}
if ($RefreshWorkers) {
  # Maintenance on a running instance only. Never interrupt an in-flight or scheduled task.
  & $python -I -B -X utf8 "$root\tools\check-prism-idle.py"
  if ($LASTEXITCODE -ne 0) {throw 'Cannot confirm idle queues. Existing services left running.'}
  if (!(Get-GameOpsChild 'publish')) {throw 'Unexpected publish worker. No services stopped.'}
  $engine=Get-Process -Id ([int](Get-Content -LiteralPath "$root\data\service.pid" -Raw))
  $sources=Get-ChildItem -LiteralPath "$root\lib" -Recurse -File -Filter '*.mjs'
  $sources=@($sources)+(Get-Item -LiteralPath "$root\server.mjs")
  $reloadEngine=@($sources | Where-Object { $_.LastWriteTimeUtc -gt $engine.StartTime.ToUniversalTime() }).Count -gt 0
  if ($reloadEngine) {& "$root\stop.ps1"}
  Stop-GameOpsChild 'publish'
  if ($reloadEngine) {& "$root\start.ps1" -Headless}
}
if ($Refresh) {
  # Leave login, the gateway, local AI and the job runner in place during web/API updates.
  if ($Build) {Stop-GameOpsChild 'web'}
  Stop-GameOpsChild 'api'
}
if ($Build -or !(Test-Path -LiteralPath "$front\.next\BUILD_ID")) {
  if (Test-GameOpsPort 17733) {throw 'Stop Prism before rebuilding.'}
  Push-Location -LiteralPath $front
  try {
    & $node node_modules/next/dist/bin/next build
    if ($LASTEXITCODE -ne 0) {throw 'Prism build failed.'}
  } finally { Pop-Location }
}
function Initialize-PrismLoginBrowser {
  # Only the installed browser program is reused. No user profile, history or preferences.
  $src=Join-Path $env:ProgramFiles 'Google\Chrome\Application'
  $exe=Get-Item -LiteralPath (Join-Path $src 'chrome.exe')
  $version=$exe.VersionInfo.FileVersion
  if ($version -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'Unexpected Chrome program version.' }
  $dist=Join-Path $src $version
  $dest=Join-Path $env:PRISM_RUNTIME_DATA_DIR "components\browsers\local\versions\$version"
  $manifest=Join-Path $dest 'manifest.json'
  $target=Join-Path $dest 'Application'
  $bin=Join-Path $target 'chrome.exe'
  if (!(Test-Path -LiteralPath $manifest) -or !(Test-Path -LiteralPath $bin) -or !(Test-Path -LiteralPath "$target\$version\chrome.dll")) {
    Write-Host 'Preparing project-local login browser in GameOps ...'
    New-Item -ItemType Directory -Path "$target\$version" -Force | Out-Null
    Copy-Item -LiteralPath $exe.FullName -Destination $bin -Force
    foreach($part in Get-ChildItem -LiteralPath $dist) {
      if ($part.Name -eq 'Installer' -or ($part.Attributes -band [IO.FileAttributes]::ReparsePoint)) {continue}
      Copy-Item -LiteralPath $part.FullName -Destination "$target\$version" -Recurse -Force
    }
    if (!(Test-Path -LiteralPath "$target\$version\chrome.dll")) {throw 'Chrome program is incomplete.'}
    $metadata=@{provider='local';version=$version;executableRelativePath='Application/chrome.exe'}
    [IO.File]::WriteAllText($manifest,($metadata | ConvertTo-Json),[Text.UTF8Encoding]::new($false))
  }
  $env:LOCAL_CHROME_PATH=$bin
}
Initialize-PrismLoginBrowser
& "$root\start.ps1" -Headless
try {
  if ((Get-FileHash -LiteralPath $gateway -Algorithm SHA256).Hash -ne 'B52A72E207ADA0074425E75E7BDF8C0CFDF30D5DB507A6D9BC52ACD7EFA1A74B') {
    throw 'Mihomo executable differs from the verified build.'
  }
  if (!(Test-GameOpsPort 9093)) {
    & $python -B -X utf8 "$back\local_studio.py" --prepare-gateway
    if ($LASTEXITCODE -ne 0) {throw 'Cannot prepare the local gateway configuration.'}
  }
  Start-GameOpsChild 'gateway' 9093 $gateway $gatewayHome @('-d','.','-f','config.yaml')
} catch {
  if ($Check) {throw}
  Write-Warning "Gateway unavailable. $($_.Exception.Message)"
}
try {
  if ($RefreshChat) {
    Stop-GameOpsChild 'hermes'
    Stop-GameOpsChild 'model'
  }
  & $env:PRISM_HERMES_PYTHON -I -B -X utf8 -u tools\prism-hermes.py --check
  if ($LASTEXITCODE -ne 0) {throw 'Hermes chat configuration or terminal is not ready.'}
  . "$root\tools\start-prism-model.ps1"
  try {Start-PrismModel} catch {
    if ($Check) {throw}
    Write-Warning "Local model unavailable. $($_.Exception.Message)"
  }
  Start-GameOpsChild 'hermes' 9119 $env:PRISM_HERMES_PYTHON $root @('-I','-B','-X','utf8','-u','tools\prism-hermes.py')
  $dashboard=Invoke-RestMethod -UseBasicParsing -Uri 'http://127.0.0.1:9119/api/health' -TimeoutSec 15
  if (!$dashboard.ok -or !$dashboard.version) {throw 'Hermes Dashboard is not ready.'}
  Write-Host 'Hermes Dashboard  http://127.0.0.1:17733/ai-agent'
} catch {
  if ($Check) {throw}
  Write-Warning "Hermes unavailable. $($_.Exception.Message)"
}
try {
  if ($RefreshPersona) {
    $chrome=@(Get-Process -Name chrome -ErrorAction SilentlyContinue | Where-Object {$_.Path -like "$env:PRISM_RUNTIME_DATA_DIR\components\browsers\*"})
    if ($chrome.Count) {throw 'Close project browsers before refreshing Persona.'}
    Stop-GameOpsChild 'persona-ui'
    Stop-GameOpsChild 'persona-api'
  }
  $personaPython=Join-Path $root '.cache\persona-venv\Scripts\python.exe'
  if (!(Test-Path -LiteralPath "$root\tools\prism-persona.py")) {throw 'Persona runtime is missing.'}
  foreach ($app in @('api','dashboard')) {
    if ($app -eq 'api') {$name='persona-api';$port=8787} else {$name='persona-ui';$port=5173}
    Start-GameOpsChild $name $port $personaPython $root @('-I','-B','-X','utf8','-u','tools\prism-persona.py',$app)
  }
  $null=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 8
  $null=Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5173/' -TimeoutSec 8
  Write-Host 'Persona  http://127.0.0.1:17733/persona'
} catch {
  if ($Check) {throw}
  Write-Warning "Persona unavailable. $($_.Exception.Message)"
}
$env:PRISM_STUDIO_QUEUE='0'
try {
  $redis=Join-Path $root 'tools\redis\redis-server.exe'
  if (!(Test-Path -LiteralPath $redis)) {throw 'Redis runtime is missing.'}
  if ((Get-FileHash -LiteralPath $redis -Algorithm SHA256).Hash -ne '5BC44512F4FF7828F0D65E59AD712C1B66F692C4F827C966123D3ECE4EC5945C') {
    throw 'Unexpected local Redis executable.'
  }
  if (!(Test-GameOpsPort 17736)) {
    & $python -B -X utf8 "$back\local_studio.py" --prepare-queue
    if ($LASTEXITCODE -ne 0) {throw 'Cannot prepare Redis.'}
  }
  Start-GameOpsChild 'redis' 17736 $redis "$root\data\prism\queue" @('redis.conf')
  $env:PRISM_STUDIO_QUEUE='1'
  Start-GameOpsChild 'publish' 0 $python $back @('-B','-X','utf8','-u','local_studio.py','--publish-worker')
  & $python -B -X utf8 "$back\local_studio.py" --check-queue > "$root\data\prism-queue-check.log"
  if ($LASTEXITCODE -ne 0) {throw 'Publish queue did not respond. See data/prism-queue-check.log.'}
  Write-Host 'Prism task queue  127.0.0.1:17736'
} catch {
  $env:PRISM_STUDIO_QUEUE='0'
  if ($Check) {throw}
  Write-Warning "Task queue unavailable. $($_.Exception.Message)"
}
$env:PRISM_GATEWAY_PROCESS_FILE=Join-Path $root 'data\prism-gateway.process.json'
try {
  Start-GameOpsChild 'api' 17732 $python $back @('-B','-X','utf8','-u','local_studio.py')
} finally {
  Remove-Item Env:PRISM_GATEWAY_PROCESS_FILE -ErrorAction SilentlyContinue
}
Start-GameOpsChild 'login' 17734 $python $back @('-B','-X','utf8','-u','local_studio.py','--login-worker')
$login=Invoke-RestMethod -UseBasicParsing -Uri "$env:AUTOMATION_WORKER_URL/health" -TimeoutSec 15
if ($login.service -ne 'automation-worker' -or $login.status -ne 'ok' -or $login.event_loop -notlike '*Proactor*') {
  throw 'Prism Automation Worker is not ready. See data/prism-login.err.log.'
}
Start-GameOpsChild 'web' 17733 $node $front @('node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','17733')
$health=Invoke-WebRequest -UseBasicParsing -Uri "$env:PRISM_BACKEND_URL/health" -TimeoutSec 15
if ($health.Headers['X-Prism-Local-Studio'] -ne '1') {throw 'Unexpected API instance'}
$state=Invoke-RestMethod -UseBasicParsing -Uri 'http://127.0.0.1:17733/api/v1/gameops/state' -TimeoutSec 30
if (!$state.local) {throw 'Cannot reach the local worker through Prism.'}
try {
  $gatewayState=Invoke-RestMethod -UseBasicParsing -Uri "$env:PRISM_BACKEND_URL/api/v1/persona-proxy" -TimeoutSec 8
  if (!$gatewayState.result.controller_ok) {throw 'Gateway controller is offline.'}
  Write-Host 'Prism gateway  http://127.0.0.1:17733/persona-proxy'
} catch {
  if ($Check) {throw 'Gateway health check failed. Check data/prism-gateway.err.log.'}
  Write-Warning 'Prism gateway unavailable. Check data/prism-gateway.err.log and refresh the gateway page.'
}
Write-Host "Prism login worker  $env:AUTOMATION_WORKER_URL"
Write-Host "Prism  $ui"
if ($Check) {
  Write-Host 'Checking offline rendering, matrix delivery and SDK requests...'
  & $node --no-warnings --test 'tests/*.test.mjs'
  if ($LASTEXITCODE -ne 0) {throw 'GameOps worker checks failed.'}
  & $node --no-warnings --test "$front/src/app/persona-proxy/gateway.test.mjs"
  if ($LASTEXITCODE -ne 0) {throw 'Gateway page checks failed.'}
  $env:PRISM_STUDIO_QUEUE='0'
  $env:PRISM_WORKSPACE='ws-09'
  $env:PRISM_RUNTIME_DATA_DIR=Join-Path $root '.cache\prism-qa-bridge'
  $env:PRISM_DATA_DIR=Join-Path $env:PRISM_RUNTIME_DATA_DIR 'workspaces\ws-09'
  $env:PRISM_PERSONA_SOURCE=Join-Path $env:PRISM_RUNTIME_DATA_DIR 'test-persona'
  $env:DATABASE_URL=''
  $env:PYTEST_DISABLE_PLUGIN_AUTOLOAD='1'
  Push-Location -LiteralPath $back
  try {
    & $python -B -X utf8 -m pytest -q -p no:cacheprovider tests/test_gameops.py tests/test_gameops_workspace.py tests/test_studio_qr.py tests/test_login_result_delivery.py tests/test_studio_gateway.py tests/test_studio_subscription.py tests/test_studio_regions.py tests/test_studio_asr.py tests/test_studio_cover.py tests/test_studio_publish_otp.py tests/test_publish_verification_transient.py tests/test_ai_config_integration.py fastapi_app/tests/test_qr_distribution.py tests/test_studio_model.py tests/test_studio_queue.py tests/test_studio_drafts.py tests/test_studio_feishu_export.py tests/test_studio_ocean.py tests/test_studio_xurl.py tests/test_studio_cancel.py
    if ($LASTEXITCODE -ne 0) {throw 'Prism bridge checks failed.'}
  } finally {Pop-Location}
  Write-Host 'Checking Prism via Chrome, including the demo video and duplicate import...'
  & $node --no-warnings tools/check-prism.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Browser checks failed. Inspect data/prism-check.json.'}
  & $node --no-warnings tools/check-prism-library-bridge.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Real demo handoff failed. See data/prism-library-bridge-check.json.'}
  & $node --no-warnings tools/check-prism-gameops-matrix.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Matrix handoff failed. See data/prism-gameops-matrix-check.json.'}
  & $node --no-warnings tools/check-prism-services.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Gateway or Hermes failed. Inspect data/prism-services-check.json.'}
  & $node --no-warnings tools/check-prism-subscription-ui.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Mock subscription flows failed.'}
  & $node --no-warnings tools/check-prism-routes.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Some Prism pages failed. See data/prism-routes-check.json.'}
  & $python -I -B -X utf8 tools/check-prism-xurl.py
  if ($LASTEXITCODE -ne 0) {throw 'Project-local X client check failed.'}
  & $node --no-warnings tools/check-prism-xurl-ui.mjs
  if ($LASTEXITCODE -ne 0) {throw 'X account panel check failed. See data/prism-xurl-ui-check.json.'}
  & $node --no-warnings tools/check-prism-connectors.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Local connector checks failed. See data/prism-connectors-check.json.'}
  & $node --no-warnings tools/check-prism-ocean.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Ocean Engine test failed. See data/prism-ocean-ui-check.json.'}
  & $node --no-warnings tools/check-prism-cancel.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Cancel UI checks failed. See data/prism-cancel-check.json.'}
  & $node --no-warnings tools/check-prism-drafts.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Matrix draft UI failed. See data/prism-drafts-ui-check.json.'}
  & $node --no-warnings tools/check-prism-export.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Feishu and CSV checks failed. See data/prism-export-ui-check.json.'}
  & $node --no-warnings tools/check-prism-materials.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Media library checks failed.'}
  & $python -I -B -X utf8 tools/check-prism-publish.py
  if ($LASTEXITCODE -ne 0) {throw 'Isolated matrix workflow failed. See data/prism-publish-check.json.'}
  & $python -I -B -X utf8 tools/check-prism-queue.py
  if ($LASTEXITCODE -ne 0) {throw 'The local queue did not execute the test task.'}
  & $node --no-warnings tools/check-prism-inference.mjs
  if ($LASTEXITCODE -ne 0) {throw 'Local AI drafting failed. See data/prism-inference-check.json.'}
  & $node --no-warnings tools/check-prism-chat.mjs --stats
  if ($LASTEXITCODE -ne 0) {throw 'Hermes Chat or the read-only task query failed. See data/prism-chat-check.json.'}
  Write-Host 'Prism local checks passed.'
} elseif (!$Headless) {Start-Process -FilePath $ui}
