# Called from prism.ps1 after it redirects temporary files and profiles.
function Start-PrismModel {
  $file = '.cache\llm\Qwen3-4B-Q4_K_M.gguf'
  $model = Join-Path $root $file
  if (!(Test-Path -LiteralPath $model)) {
    throw 'Missing Qwen3-4B. Run .cache\hermes-venv\Scripts\python.exe -I -B tools\prepare-prism-model.py'
  }
  if (!(Test-GameOpsPort 17735)) {
    if ((Get-FileHash -LiteralPath $model -Algorithm SHA256).Hash -ne '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5') {
      throw 'Unexpected Qwen3 model checksum.'
    }
  }
  $llama = Join-Path $root 'tools\llama\llama-server.exe'
  if (!(Test-Path -LiteralPath $llama)) {
    $ollama = (Get-Command ollama.exe -ErrorAction Stop).Source
    $llama = Join-Path (Split-Path -Parent $ollama) 'lib\ollama\llama-server.exe'
  }
  $lib = Split-Path -Parent $llama
  $cuda = Join-Path $lib 'cuda_v12'
  $backup = @{}
  foreach ($key in @('PATH','CUDA_CACHE_DISABLE','CUDA_CACHE_PATH','LLAMA_CACHE','HF_HOME','GGML_BACKEND_PATH','LLAMA_API_KEY')) {
    $backup[$key] = [Environment]::GetEnvironmentVariable($key)
  }
  try {
    $env:CUDA_CACHE_DISABLE='1'
    $env:CUDA_CACHE_PATH=Join-Path $root '.cache\llm\cuda'
    $env:HF_HOME=$env:LLAMA_CACHE=Join-Path $root '.cache\llm'
    $env:LLAMA_API_KEY=$null
    $env:GGML_BACKEND_PATH=$null
    if ((Test-Path -LiteralPath "$cuda\ggml-cuda.dll") -and (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue)) {
      $env:PATH="$lib;$cuda;$env:PATH"
      $env:GGML_BACKEND_PATH="$cuda\ggml-cuda.dll"
    }
    $flags = @('--model',$file,'--alias','Qwen3-4B','--host','127.0.0.1','--port','17735',
      '--api-key-file','.cache\llm\inference.key','--offline','--no-webui','--no-slots',
      '--reasoning','off','--ctx-size','65536','--parallel','1','--threads','8',
      '--rope-scaling','yarn','--rope-scale','2','--yarn-orig-ctx','32768',
      '--flash-attn','on','--cache-type-k','q8_0','--cache-type-v','q8_0',
      '--sleep-idle-seconds','180','--verbosity','2')
    Start-GameOpsChild 'model' 17735 $llama $root $flags
  } finally {
    foreach ($key in $backup.Keys) {
      [Environment]::SetEnvironmentVariable($key,$backup[$key])
    }
  }
  $ready=$false
  for ($t=0; $t -lt 50; $t++) {
    if (!(Get-GameOpsChild 'model')) {break}
    try {
      $info=Invoke-RestMethod -UseBasicParsing -Uri 'http://127.0.0.1:17735/health' -TimeoutSec 2
      if ($info.status -eq 'ok') {$ready=$true; break}
    } catch {}
    Start-Sleep -Milliseconds 500
  }
  if (!$ready) {throw 'Qwen3-4B is not ready. See data/prism-model.err.log.'}
  Write-Host 'Hermes local inference  Qwen3-4B (127.0.0.1:17735)'
}
