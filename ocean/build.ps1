param([switch]$Live, [switch]$TestLive)

$ErrorActionPreference = 'Stop'
$gameOps = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$goRoot = Join-Path $gameOps 'tools/go'
$go = Join-Path $goRoot 'bin/go.exe'
if (-not (Test-Path -LiteralPath $go)) { throw 'Missing GameOps/tools/go/bin/go.exe' }
$work = Join-Path $gameOps 'tools/go-work'
$vars = @{
    HOME=(Join-Path $work 'home')
    USERPROFILE=(Join-Path $work 'home')
    APPDATA=(Join-Path $work 'home/AppData/Roaming')
    LOCALAPPDATA=(Join-Path $work 'home/AppData/Local')
    TEMP=(Join-Path $work 'tmp')
    TMP=(Join-Path $work 'tmp')
    GOTMPDIR=(Join-Path $work 'tmp')
    GOCACHE=(Join-Path $gameOps 'tools/go-cache')
    GOPATH=(Join-Path $gameOps 'tools/gopath')
    GOMODCACHE=(Join-Path $gameOps 'tools/gopath/pkg/mod')
}
foreach ($target in $vars.Values) {
    [System.IO.Directory]::CreateDirectory($target) | Out-Null
}
$vars += @{
    GOROOT=$goRoot
    GOENV='off'
    GOFLAGS='-mod=readonly'
    GOWORK='off'
    GOTOOLCHAIN='local'
    GOTELEMETRY='off'
    GOPROXY='off'
    GOSUMDB='off'
    CGO_ENABLED='0'
    GOMAXPROCS='3'
    GOMEMLIMIT='3500MiB'
}
$saved = @{}
Push-Location -LiteralPath $PSScriptRoot
try {
    foreach ($key in $vars.Keys) {
        $saved[$key] = [System.Environment]::GetEnvironmentVariable($key)
        [System.Environment]::SetEnvironmentVariable($key, $vars[$key])
    }
    if ($TestLive) {
        & $go test -trimpath -buildvcs=false -count=1 ./live
        if ($LASTEXITCODE -ne 0) { throw 'Offline connector tests failed.' }
    }
    if ($Live) {
        & $go build -trimpath -buildvcs=false -ldflags '-s -w' -o ocean-connect.exe ./live
        if ($LASTEXITCODE -ne 0) { throw 'Connector build failed.' }
    } elseif (-not $TestLive) {
        & $go build -trimpath -buildvcs=false -ldflags '-s -w' -o ocean-local.exe .
        if ($LASTEXITCODE -ne 0) { throw 'Offline Go build failed.' }
    }
} finally {
    foreach ($key in $saved.Keys) { [System.Environment]::SetEnvironmentVariable($key, $saved[$key]) }
    Pop-Location
}
