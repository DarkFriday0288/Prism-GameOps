# Build both Ocean Engine adapters from local source. No downloads or API calls.
[CmdletBinding()]
param(
    [string]$GoExecutable,
    [switch]$RunTests,
    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$ocean = Join-Path $root 'ocean'
$sdk = Join-Path $root 'vendor\ad_open_sdk_go'
$revision = 'c344b34a9bce5f65dea9490e0e273ddfc4d8a4c8'
if ($env:OS -ne 'Windows_NT' -or ![Environment]::Is64BitOperatingSystem) {
    throw 'This build targets Windows x64. See docs/setup.md.'
}
foreach ($file in @("$ocean\go.mod", "$ocean\main.go", "$ocean\live\main.go", "$sdk\go.mod")) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) {
        throw "Missing source: $file. Restore the pinned dependency as described in docs/setup.md."
    }
}
if (!$GoExecutable) {
    $GoExecutable = Join-Path $root 'tools\go\bin\go.exe'
    if (!(Test-Path -LiteralPath $GoExecutable -PathType Leaf)) {
        $command = Get-Command go.exe -CommandType Application -ErrorAction SilentlyContinue
        if (!$command) { throw 'Go not found. Add go.exe to PATH or specify -GoExecutable.' }
        $GoExecutable = $command.Source
    }
}
$go = (Get-Item -LiteralPath $GoExecutable).FullName
$cache = Join-Path $root '.cache\sdk'
$dirs = @{
    TEMP = 'tmp'; TMP = 'tmp'; TMPDIR = 'tmp'; GOTMPDIR = 'tmp'
    HOME = 'home'; USERPROFILE = 'home'; APPDATA = 'home\AppData\Roaming'
    LOCALAPPDATA = 'home\AppData\Local'; XDG_CACHE_HOME = 'xdg'; XDG_CONFIG_HOME = 'config'
    GOCACHE = 'build'; GOPATH = 'gopath'; GOMODCACHE = 'gopath\pkg\mod'
}
$vars = @{
    GOWORK = 'off'; GOENV = 'off'; GOTOOLCHAIN = 'local'; GOTELEMETRY = 'off'
    GOFLAGS = '-mod=readonly'; GOPROXY = 'off'; GOSUMDB = 'off'; GOVCS = '*:off'
    GOOS = 'windows'; GOARCH = 'amd64'; GOAMD64 = 'v1'; CGO_ENABLED = '0'
    GOMAXPROCS = '3'; GOMEMLIMIT = '3500MiB'; GIT_OPTIONAL_LOCKS = '0'
}
$goRoot = Split-Path -Parent (Split-Path -Parent $go)
if (Test-Path -LiteralPath "$goRoot\src\runtime" -PathType Container) {
    $vars['GOROOT'] = $goRoot
}
foreach ($key in $dirs.Keys) {
    $vars[$key] = [IO.Directory]::CreateDirectory((Join-Path $cache $dirs[$key])).FullName
}
$saved = @{}
Push-Location -LiteralPath $ocean
try {
    foreach ($key in $vars.Keys) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $vars[$key])
    }
    if (Test-Path -LiteralPath (Join-Path $sdk '.git')) {
        $head = & git.exe -C $sdk rev-parse --verify HEAD
        if ($LASTEXITCODE -ne 0 -or $head -ne $revision) {
            throw "Unexpected SDK revision. Check out $revision in vendor/ad_open_sdk_go."
        }
    } else {
        Write-Host 'Using extracted SDK source. Use tools/restore-vendor.ps1 -CheckOnly to verify source files.'
    }
    $version = & $go version
    if ($LASTEXITCODE -ne 0 -or $version -notmatch 'go1\.(\d+)' -or [int]$Matches[1] -lt 21) {
        throw 'A supported Go 1.21+ installation is required.'
    }
    Write-Host $version
    if ($RunTests) {
        & $go test -count=1 -trimpath -buildvcs=false ./live
        if ($LASTEXITCODE -ne 0) { throw 'Offline connector tests failed.' }
    }
    $stage = [IO.Directory]::CreateDirectory((Join-Path $cache 'bin')).FullName
    $targets = [ordered]@{ 'ocean-local.exe' = '.'; 'ocean-connect.exe' = './live' }
    foreach ($file in $targets.Keys) {
        Write-Host "Building $file"
        $target = $targets[$file]
        & $go build -trimpath -buildvcs=false -ldflags '-s -w' -o (Join-Path $stage $file) $target
        if ($LASTEXITCODE -ne 0) { throw "Build failed: $file" }
    }
    if ($VerifyOnly) {
        Write-Host "Verified both binaries in $stage. No installation performed."
    } else {
        foreach ($file in $targets.Keys) {
            Copy-Item -LiteralPath (Join-Path $stage $file) -Destination (Join-Path $ocean $file) -Force
        }
        Write-Host 'Built ocean/ocean-local.exe and ocean/ocean-connect.exe.'
    }
} finally {
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
    Pop-Location
}
