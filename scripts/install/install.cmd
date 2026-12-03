<# : batch portion
@echo off
setlocal
set "BOG_SELF=%~f0"
set "BOG_ARGS=%*"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:BOG_SELF, [Text.Encoding]::UTF8)))"
set "BOG_EXIT=%ERRORLEVEL%"
if not defined BOG_NOPAUSE pause
exit /b %BOG_EXIT%
: end batch / begin PowerShell #>
# Usage: install.cmd            install or update the latest release
#        install.cmd -Rollback  swap "previous" and "current"
# Test only (needs BOG_TEST=1): -ZipPath <zip> [-ShaPath <sha256 file>]
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

# Arguments arrive through an env var and are tokenized here, never spliced into code.
$tokens = @()
foreach ($m in [regex]::Matches([string]$env:BOG_ARGS, '"([^"]*)"|(\S+)')) {
  $tokens += $(if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value })
}
$Rollback = $false; $ZipPath = $null; $ShaPath = $null; $Unknown = $null
for ($i = 0; $i -lt $tokens.Count; $i++) {
  switch -Regex ($tokens[$i]) {
    '^-Rollback$' { $Rollback = $true }
    '^-ZipPath$' { $i++; $ZipPath = $tokens[$i] }
    '^-ShaPath$' { $i++; $ShaPath = $tokens[$i] }
    default { if (-not $Unknown) { $Unknown = $tokens[$i] } }
  }
}
$TestMode = ($env:BOG_TEST -eq '1')
if (($ZipPath -or $ShaPath) -and -not $TestMode) {
  Write-Host 'ERRO: -ZipPath e -ShaPath só funcionam em modo de teste.' -ForegroundColor Red
  exit 1
}

$Repo = 'ggmbrinde-stack/magento-helper-wxt'
$Root = Join-Path $env:LOCALAPPDATA 'BOG-Helper'
$Current = Join-Path $Root 'current'
$Previous = Join-Path $Root 'previous'
$Staging = Join-Path $Root 'staging'
$Trash = Join-Path $Root 'previous.old'
$Swap = Join-Path $Root 'swap.tmp'
$Work = Join-Path ([IO.Path]::GetTempPath()) ('bog-helper-' + [Guid]::NewGuid().ToString('N'))
$script:Touched = $false   # true while the install folders may differ from the start state

function Fail([string]$msg) {
  Write-Host ''
  Write-Host "ERRO: $msg" -ForegroundColor Red
  if ($script:Touched) {
    Write-Host 'ATENÇÃO: a instalação pode estar incompleta. Os ficheiros estão em:' -ForegroundColor Red
    Write-Host "  $Root"
    Write-Host '  (pastas current, previous e, se existirem, previous.old ou swap.tmp). Fale com quem gere a extensão.' -ForegroundColor Red
  } else {
    Write-Host 'Nada foi alterado na instalação existente.' -ForegroundColor Red
  }
  exit 1
}
function Get-FolderVersion([string]$dir) {
  $m = Join-Path $dir 'manifest.json'
  if (-not (Test-Path -LiteralPath $m)) { return $null }
  try { return (Get-Content -Raw -LiteralPath $m | ConvertFrom-Json).version } catch { return $null }
}
function Remove-Quiet([string]$p) {
  if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }
}
function Is-LockError($e) {
  $x = $e.Exception
  return ($x -is [IO.IOException]) -or ($x -is [UnauthorizedAccessException]) -or ($x.InnerException -is [IO.IOException])
}
$LockMsg = 'Há ficheiros em uso por outro programa (o Chrome ou o antivírus). Feche o Chrome por completo, aguarde uns segundos e volte a executar o install.cmd.'

function Write-Footer {
  Write-Host ''
  Write-Host 'Se algo correr mal, fale com quem gere a extensão. Para voltar à versão anterior:' -ForegroundColor Cyan
  Write-Host '  na pasta onde está o install.cmd, clique com o botão direito > "Abrir no Terminal" e escreva:' -ForegroundColor Cyan
  Write-Host '  .\install.cmd -Rollback' -ForegroundColor Cyan
  Write-Host 'O Chrome deve carregar sempre a pasta "current" (nunca a "previous").'
  Write-Host 'Endereço das extensões: chrome://extensions'
  Write-Host ''
}

if ($Unknown) { Fail "Argumento desconhecido: $Unknown" }
foreach ($left in @($Swap, $Trash)) {
  if (Test-Path -LiteralPath $left) {
    Write-Host ''
    Write-Host "ATENÇÃO: existe uma pasta temporária de uma operação anterior que não terminou: $left" -ForegroundColor Red
    Write-Host 'Não foi feito nada. Fale com quem gere a extensão antes de voltar a executar o install.cmd.' -ForegroundColor Red
    exit 1
  }
}

try {
  # ---------- Rollback ----------
  if ($Rollback) {
    if (-not (Test-Path -LiteralPath $Previous)) { Fail 'Não existe versão anterior guardada para recuperar.' }
    $vCur = Get-FolderVersion $Current; $vPrev = Get-FolderVersion $Previous
    $hadCur = Test-Path -LiteralPath $Current
    $step = 0
    try {
      $script:Touched = $true
      if ($hadCur) { Move-Item -LiteralPath $Current -Destination $Swap; $step = 1 }
      Move-Item -LiteralPath $Previous -Destination $Current; $step = 2
      if ($hadCur) { Move-Item -LiteralPath $Swap -Destination $Previous; $step = 3 }
    } catch {
      $locked = Is-LockError $_; $err = $_.Exception.Message
      try {
        if ($step -eq 2 -and $hadCur) { Move-Item -LiteralPath $Current -Destination $Previous; $step = 1 }
        if ($step -eq 1) { Move-Item -LiteralPath $Swap -Destination $Current; $step = 0 }
        if ($step -eq 0) { $script:Touched = $false }
      } catch {}
      if ($locked) { Fail $LockMsg }
      Fail "Não foi possível recuperar a versão anterior: $err"
    }
    $script:Touched = $false
    Write-Host ''
    Write-Host "Recuperação concluída. Versão ativa: $(Get-FolderVersion $Current)" -ForegroundColor Green
    Write-Host ("Versão guardada em 'previous': " + $(if ($hadCur) { Get-FolderVersion $Previous } else { 'nenhuma' }))
    Write-Host "Pasta: $Current"
    Write-Host ''
    Write-Host 'Em chrome://extensions, clique no botão de recarregar (Reload) do BOG Helper.' -ForegroundColor Cyan
    Write-Footer
    exit 0
  }

  New-Item -ItemType Directory -Force -Path $Work | Out-Null
  $zip = $null; $expected = $null

  if ($ZipPath) {
    if (-not (Test-Path -LiteralPath $ZipPath)) { Fail "Ficheiro de teste não encontrado: $ZipPath" }
    if (-not $ShaPath) { $ShaPath = "$ZipPath.sha256" }
    if (-not (Test-Path -LiteralPath $ShaPath)) { Fail "Ficheiro .sha256 de teste não encontrado: $ShaPath" }
    $zip = $ZipPath
    $expected = ((Get-Content -Raw -LiteralPath $ShaPath).Trim() -split '\s+')[0].ToLowerInvariant()
    Write-Host "(modo de teste) a usar $zip"
  } else {
    Write-Host 'A procurar a versão mais recente do BOG Helper...'
    $headers = @{ 'User-Agent' = 'bog-helper-installer'; 'Accept' = 'application/vnd.github+json' }
    try {
      $rel = Invoke-RestMethod -UseBasicParsing -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers $headers -TimeoutSec 30
    } catch {
      $code = 0
      try { $code = [int]$_.Exception.Response.StatusCode } catch {}
      if ($code -eq 404) { Fail 'Ainda não existe nenhuma versão publicada do BOG Helper. Fale com quem gere a extensão.' }
      if ($code -eq 403 -or $code -eq 429) { Fail 'Limite de pedidos do GitHub atingido. Tente daqui a uma hora.' }
      Fail 'Sem ligação à internet ou o GitHub não responde. Verifique a rede/VPN e volte a executar o install.cmd.'
    }
    $zipAsset = $rel.assets | Where-Object { $_.name -match '^magento-helper-wxt-.+-chrome\.zip$' } | Select-Object -First 1
    if (-not $zipAsset) { Fail 'A versão mais recente não tem o ficheiro ZIP do Chrome. Fale com quem gere a extensão.' }
    $zip = Join-Path $Work $zipAsset.name
    try {
      if ($zipAsset.digest -and ([string]$zipAsset.digest) -match '^sha256:([0-9a-fA-F]{64})$') {
        $expected = $Matches[1].ToLowerInvariant()
      } else {
        $shaAsset = $rel.assets | Where-Object { $_.name -eq ($zipAsset.name + '.sha256') } | Select-Object -First 1
        if ($shaAsset) {
          $shaFile = Join-Path $Work $shaAsset.name
          Invoke-WebRequest -UseBasicParsing -Uri $shaAsset.browser_download_url -OutFile $shaFile -Headers @{ 'User-Agent' = 'bog-helper-installer' } -TimeoutSec 60
          $expected = ((Get-Content -Raw -LiteralPath $shaFile).Trim() -split '\s+')[0].ToLowerInvariant()
        }
      }
      if (-not $expected) { Fail 'A versão mais recente não tem soma de verificação (SHA-256), por isso não é possível confirmar a integridade. Não foi instalado nada. Fale com quem gere a extensão.' }
      Write-Host "A descarregar $($zipAsset.name)..."
      Invoke-WebRequest -UseBasicParsing -Uri $zipAsset.browser_download_url -OutFile $zip -Headers @{ 'User-Agent' = 'bog-helper-installer' } -TimeoutSec 300
    } catch {
      Fail 'Falha ao descarregar a extensão. Verifique a ligação à internet e volte a executar o install.cmd.'
    }
  }

  # Verify SHA-256 before touching anything.
  $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($expected -notmatch '^[0-9a-f]{64}$' -or $expected -ne $actual) {
    Fail 'A verificação SHA-256 falhou: o ficheiro está corrompido ou foi alterado. Não foi instalado. Tente de novo; se persistir, avise quem gere a extensão.'
  }
  Write-Host 'SHA-256 verificado.'

  # Extract to staging and sanity-check.
  New-Item -ItemType Directory -Force -Path $Root | Out-Null
  try {
    Remove-Quiet $Staging
    Expand-Archive -LiteralPath $zip -DestinationPath $Staging -Force
  } catch {
    $lock = Is-LockError $_
    try { Remove-Quiet $Staging } catch {}
    if ($lock) { Fail "Não foi possível escrever em $Root. $LockMsg" }
    Fail 'Não foi possível extrair o ZIP (ficheiro inválido).'
  }
  $newVersion = Get-FolderVersion $Staging
  if (-not $newVersion) { Remove-Quiet $Staging; Fail 'O ZIP não contém um manifest.json válido.' }

  $hadCurrent = Test-Path -LiteralPath $Current

  # Swap with rollback: previous -> previous.old, current -> previous, staging -> current.
  $movedOldPrev = $false; $movedCurrent = $false
  try {
    $script:Touched = $true
    if (Test-Path -LiteralPath $Previous) { Move-Item -LiteralPath $Previous -Destination $Trash; $movedOldPrev = $true }
    if ($hadCurrent) { Move-Item -LiteralPath $Current -Destination $Previous; $movedCurrent = $true }
    Move-Item -LiteralPath $Staging -Destination $Current
  } catch {
    $locked = Is-LockError $_
    $err = $_.Exception.Message
    $restored = $true
    try {
      if ($movedCurrent -and -not (Test-Path -LiteralPath $Current)) { Move-Item -LiteralPath $Previous -Destination $Current }
      if ($movedOldPrev -and -not (Test-Path -LiteralPath $Previous)) { Move-Item -LiteralPath $Trash -Destination $Previous }
    } catch { $restored = $false }
    try { Remove-Quiet $Staging } catch {}
    if ($restored) { $script:Touched = $false }
    if ($locked) { Fail $LockMsg }
    Fail "Não foi possível substituir a instalação: $err"
  }
  $script:Touched = $false
  try { Remove-Quiet $Trash } catch {}

  $prevVersion = Get-FolderVersion $Previous
  Write-Host ''
  Write-Host "BOG Helper instalado: versão $newVersion" -ForegroundColor Green
  Write-Host ("Versão anterior guardada: " + $(if ($prevVersion) { $prevVersion } else { 'nenhuma' }))
  Write-Host "Pasta: $Current"
  $copied = $false
  try { Set-Clipboard -Value $Current; $copied = $true } catch {}
  if ($copied) { Write-Host 'O caminho da pasta foi copiado para a área de transferência.' }
  else { Write-Host 'Não foi possível copiar o caminho automaticamente; copie-o da linha "Pasta" acima.' -ForegroundColor Yellow }
  Write-Host ''
  if (-not $hadCurrent) {
    Write-Host 'PRIMEIRA INSTALAÇÃO:' -ForegroundColor Cyan
    Write-Host '  1. No Chrome, em chrome://extensions, ative o "Modo de programador (Developer mode)" no canto superior direito.'
    Write-Host '  2. Clique em "Carregar expandida (Load unpacked)". Na janela que abre, clique na barra de endereço no topo,'
    Write-Host '     prima Ctrl+V (o caminho já foi copiado), prima Enter e clique em "Selecionar pasta". Pasta:'
    Write-Host "     $Current"
  } else {
    Write-Host 'ATUALIZAÇÃO:' -ForegroundColor Cyan
    Write-Host '  Em chrome://extensions, clique no botão de recarregar (Reload) do BOG Helper.'
  }
  Write-Footer

  if (-not $TestMode) {
    $chrome = $null
    foreach ($p in @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")) {
      if ($p -and (Test-Path -LiteralPath $p)) { $chrome = $p; break }
    }
    if ($chrome) {
      try { Start-Process -FilePath $chrome -ArgumentList 'chrome://extensions' } catch {}
    } else {
      Write-Host 'Não encontrei o Chrome: abra-o e escreva na barra de endereços chrome://extensions' -ForegroundColor Yellow
    }
  }
  exit 0
} catch {
  Write-Host ''
  Write-Host "ERRO inesperado: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  try { Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue } catch {}
}
