<# : batch portion
@echo off
setlocal
set "BOG_SELF=%~f0"
set "BOG_ARGS=%*"
setlocal EnableDelayedExpansion
rem The batch must end on this line: cmd reads batch files incrementally, so the tool copy can be replaced while it runs.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& ([ScriptBlock]::Create([IO.File]::ReadAllText($env:BOG_SELF, [Text.Encoding]::UTF8)))" & exit /b !errorlevel!
: end batch / begin PowerShell #>
# BOG-TOOL-VERSION: 1.0.0
# BOG Helper tool: install, update, check, repair, roll back and remove (Chrome only).
# Usage: BOG-Helper.cmd [-Action Install|Check|Repair|Rollback|Remove] [-Version x.y.z] [-Yes]
# Test only (needs BOG_TEST=1): -ZipPath <zip> [-ShaPath <sha256 file>]; env BOG_RELEASES_JSON,
#   BOG_CHROME_USERDATA, BOG_NO_CLIP, BOG_NOPAUSE.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$ToolVersion = [version]'1.0.0'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

# ------------------------------------------------------------------ arguments
# Arguments arrive through an env var and are tokenized here, never spliced into code.
$tokens = @()
foreach ($m in [regex]::Matches([string]$env:BOG_ARGS, '"([^"]*)"|(\S+)')) {
  $tokens += $(if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value })
}
$Action = $null; $Version = $null; $Yes = $false; $ZipPath = $null; $ShaPath = $null; $Unknown = $null
for ($i = 0; $i -lt $tokens.Count; $i++) {
  switch -Regex ($tokens[$i]) {
    '^-Action$' { $i++; $Action = $tokens[$i] }
    '^-Version$' { $i++; $Version = $tokens[$i] }
    '^-Yes$' { $Yes = $true }
    '^-ZipPath$' { $i++; $ZipPath = $tokens[$i] }
    '^-ShaPath$' { $i++; $ShaPath = $tokens[$i] }
    default { if (-not $Unknown) { $Unknown = $tokens[$i] } }
  }
}
$TestMode = ($env:BOG_TEST -eq '1')
$argError = $null
if ($Unknown) { $argError = "Argumento desconhecido: $Unknown" }
elseif ($Action -and $Action -notin @('Install', 'Check', 'Repair', 'Rollback', 'Remove')) { $argError = "Ação desconhecida: $Action (use Install, Check, Repair, Rollback ou Remove)" }
elseif ($Version -and $Version -notmatch '^\d+\.\d+\.\d+$') { $argError = "Versão inválida: $Version (use o formato 1.2.3)" }
elseif (($ZipPath -or $ShaPath) -and -not $TestMode) { $argError = '-ZipPath e -ShaPath só funcionam em modo de teste.' }
elseif ($Action -eq 'Rollback' -and -not $Version) { $argError = 'A ação Rollback precisa de -Version x.y.z.' }
if ($argError) {
  Write-Host ''
  Write-Host "ERRO: $argError" -ForegroundColor Red
  Write-Host 'Nada foi alterado.' -ForegroundColor Red
  exit 1
}
if (-not $env:LOCALAPPDATA) { Write-Host 'ERRO: a variável LOCALAPPDATA não está definida.' -ForegroundColor Red; exit 1 }

# ------------------------------------------------------------------ paths and state
$Repo = 'ggmbrinde-stack/magento-helper-wxt'
$ExtId = 'eebpgbhafbgfielomiflmmogplbdoaeg'
$Root = Join-Path $env:LOCALAPPDATA 'BOG-Helper'
$Current = Join-Path $Root 'current'
$Versions = Join-Path $Root 'versions'
$Logs = Join-Path $Root 'logs'
$LogFile = Join-Path $Logs 'bog-helper.log'
$LockFile = Join-Path $Root 'bog-helper.lock'
$StateFile = Join-Path $Root 'state.json'
$ToolPath = Join-Path $Root 'BOG-Helper.cmd'
$Previous = Join-Path $Root 'previous'   # legacy layout, migrated into versions\
$KeepVersions = 3
$Work = Join-Path ([IO.Path]::GetTempPath()) ('bog-helper-' + [Guid]::NewGuid().ToString('N'))
$script:Touched = $false      # true while current\ may differ from the start state
$script:LockStream = $null
$script:WantPause = $true
$script:RemoteLoaded = $false
$script:Remote = $null
$script:Notes = @()           # warnings shown in the menu header
$script:Plain = $false; $script:Ansi = $false; $script:Unicode = $false
$script:NoColor = [bool]$env:NO_COLOR
$LockMsg = 'Há ficheiros em uso por outro programa (o Chrome ou o antivírus). Feche o Chrome por completo, aguarde uns segundos e volte a tentar.'

# ------------------------------------------------------------------ helpers
function Say([string]$t, [string]$c = '') {
  if ($c -and -not $script:NoColor) { Write-Host $t -ForegroundColor $c } else { Write-Host $t }
}
function Write-Log([string]$msg) {
  if (-not (Test-Path -LiteralPath $Root)) { return }
  try {
    if (-not (Test-Path -LiteralPath $Logs)) { New-Item -ItemType Directory -Force -Path $Logs | Out-Null }
    if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt 262144)) {
      Move-Item -LiteralPath $LogFile -Destination ($LogFile + '.1') -Force
    }
    Add-Content -LiteralPath $LogFile -Value ((Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $msg) -Encoding UTF8
  } catch {}
}
function Fail([string]$msg) {
  $e = New-Object System.Exception $msg
  $e.Data['bog'] = 'fail'
  throw $e
}
function Stop-Attention([string]$msg) {
  $e = New-Object System.Exception $msg
  $e.Data['bog'] = 'attention'
  throw $e
}
# Only access denied (also as IOException from Directory.Move) and sharing/lock violations (0x20, 0x21) count as "file in use".
function Is-LockError($e) {
  foreach ($x in @($e.Exception, $e.Exception.InnerException)) {
    if (-not $x) { continue }
    if ($x -is [UnauthorizedAccessException]) { return $true }
    if ($x -is [IO.IOException] -and (($x.HResult -band 0xFFFF) -in @(5, 32, 33))) { return $true }
  }
  return $false
}
# A real directory rename. Move-Item would fall back to copy + delete when a folder is in use and could
# leave the source half-deleted, so it is never used for folders.
function Move-Dir([string]$from, [string]$to) {
  [IO.Directory]::Move($from, $to)
}
function Get-DigestHex($s) {
  if ($s -and ([string]$s) -match '^sha256:([0-9a-fA-F]{64})$') { return $Matches[1].ToLowerInvariant() }
  return $null
}
function Write-State([string]$ver, $tag) {
  Write-Utf8 $StateFile ([ordered]@{ version = $ver; tag = $tag; installed = (Get-Date).ToString('o') } | ConvertTo-Json)
}
function Read-State {
  if (-not (Test-Path -LiteralPath $StateFile)) { return $null }
  $o = Read-Json $StateFile
  if ($o -and $o.version -and ([string]$o.version) -match '^\d+\.\d+\.\d+$') { return $o }
  return $null
}
function Get-Sha([string]$path) { return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() }
function Read-ShaFile([string]$path) { return ((Get-Content -Raw -LiteralPath $path).Trim() -split '\s+')[0].ToLowerInvariant() }
function Read-Json([string]$path) {
  try { return (Get-Content -Raw -LiteralPath $path -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
}
function Write-Utf8([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false))
}
function Get-FolderVersion([string]$dir) {
  $m = Join-Path $dir 'manifest.json'
  if (-not (Test-Path -LiteralPath $m)) { return $null }
  $j = Read-Json $m
  if ($j -and $j.version -and ([string]$j.version) -match '^\d+\.\d+\.\d+$') { return [string]$j.version }
  return $null
}
function Test-Reparse([string]$p) {
  return [bool]((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)
}
# Reparse points (symlinks, junctions) under $dir, without following them.
function Find-Reparse([string]$dir) {
  $r = @()
  if (-not (Test-Path -LiteralPath $dir)) { return $r }
  if (-not (Get-Item -LiteralPath $dir -Force).PSIsContainer) { return $r }
  foreach ($c in (Get-ChildItem -LiteralPath $dir -Force)) {
    if ($c.Attributes -band [IO.FileAttributes]::ReparsePoint) { $r += $c.FullName }
    elseif ($c.PSIsContainer) { $r += @(Find-Reparse $c.FullName) }
  }
  return $r
}
# Deletes only inside $Root, never the root itself, refusing reparse points and junctions.
function Remove-Tree([string]$p) {
  if (-not (Test-Path -LiteralPath $p)) { return }
  $full = [IO.Path]::GetFullPath($p).TrimEnd('\')
  $rootFull = [IO.Path]::GetFullPath($Root).TrimEnd('\')
  if (-not $full.StartsWith($rootFull + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "Recusado: fora da pasta do BOG Helper: $full" }
  if (Test-Reparse $rootFull) { throw "Recusado: a pasta do BOG Helper é uma ligação simbólica ou junção: $rootFull" }
  $par = Split-Path -Parent $full
  while ($par -and $par.Length -gt $rootFull.Length) {
    if (Test-Reparse $par) { throw "Recusado: pasta intermédia é uma ligação simbólica ou junção: $par" }
    $par = Split-Path -Parent $par
  }
  if (Test-Reparse $full) { throw "Recusado: ligação simbólica ou junção: $full" }
  $bad = @(Find-Reparse $full)
  if ($bad.Count) { throw "Recusado: contém ligação simbólica ou junção: $($bad[0])" }
  Remove-Item -LiteralPath $full -Recurse -Force
}
function Get-TreeHashes([string]$dir) {
  $h = @{}
  $base = [IO.Path]::GetFullPath($dir).TrimEnd('\')
  foreach ($f in (Get-ChildItem -LiteralPath $dir -Recurse -File -Force)) {
    if (-not $f.FullName.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase)) { throw "Ficheiro fora da pasta: $($f.FullName)" }
    $rel = $f.FullName.Substring($base.Length + 1) -replace '\\', '/'
    $h[$rel] = Get-Sha $f.FullName
  }
  return $h
}
# $files: hashtable relpath -> sha256. Returns Missing, Modified and Extra lists.
function Compare-Tree([string]$dir, $files) {
  $actual = Get-TreeHashes $dir
  $missing = @(); $modified = @(); $extra = @()
  foreach ($k in $files.Keys) {
    if (-not $actual.ContainsKey($k)) { $missing += $k }
    elseif ($actual[$k] -ne $files[$k]) { $modified += $k }
  }
  foreach ($k in $actual.Keys) {
    if (-not $files.ContainsKey($k) -and $k -notlike '_metadata/*') { $extra += $k }
  }
  return @{ Missing = @($missing | Sort-Object); Modified = @($modified | Sort-Object); Extra = @($extra | Sort-Object) }
}
function ConvertTo-Hash($psobj) {
  $h = @{}
  if ($psobj) { foreach ($p in $psobj.PSObject.Properties) { $h[$p.Name] = [string]$p.Value } }
  return $h
}

# ------------------------------------------------------------------ version store
function Get-StoreMeta([string]$ver) {
  $j = Join-Path $Versions "$ver.json"
  if (-not (Test-Path -LiteralPath $j)) { return $null }
  $o = Read-Json $j
  if (-not $o -or $o.version -ne $ver) { return $null }
  return $o
}
function Test-VersionStore([string]$ver) {
  $meta = Get-StoreMeta $ver
  $dir = Join-Path $Versions $ver
  if (-not $meta -or -not (Test-Path -LiteralPath $dir)) { return $false }
  if ((Get-FolderVersion $dir) -ne $ver) { return $false }
  try {
    $c = Compare-Tree $dir (ConvertTo-Hash $meta.files)
    return (($c.Missing.Count + $c.Modified.Count + $c.Extra.Count) -eq 0)
  } catch { return $false }
}
function Get-LocalVersions {
  $r = @()
  if (Test-Path -LiteralPath $Versions) {
    foreach ($d in (Get-ChildItem -LiteralPath $Versions -Directory -Force)) {
      if ($d.Name -match '^\d+\.\d+\.\d+$' -and (Test-Path -LiteralPath (Join-Path $Versions "$($d.Name).json"))) { $r += $d.Name }
    }
  }
  return @($r | Sort-Object { [version]$_ } -Descending)
}
function Save-Version([string]$srcDir, [string]$ver, $tag, $zipSha) {
  if (Test-VersionStore $ver) { return }
  New-Item -ItemType Directory -Force -Path $Versions | Out-Null
  $tmp = Join-Path $Versions ('.tmp-' + [Guid]::NewGuid().ToString('N'))
  Copy-Item -LiteralPath $srcDir -Destination $tmp -Recurse
  $files = Get-TreeHashes $tmp
  $dest = Join-Path $Versions $ver
  Remove-Tree $dest
  Remove-Tree (Join-Path $Versions "$ver.json")
  Move-Dir $tmp $dest
  $meta = [ordered]@{ version = $ver; tag = $tag; zipSha256 = $zipSha; created = (Get-Date).ToString('o'); files = $files }
  Write-Utf8 (Join-Path $Versions "$ver.json") ($meta | ConvertTo-Json -Depth 4)
}
function Invoke-Prune([string]$currentVer) {
  $all = Get-LocalVersions
  $keep = @($all | Select-Object -First $KeepVersions)
  if ($currentVer) { $keep += $currentVer }
  foreach ($v in $all) {
    if ($keep -contains $v) { continue }
    try {
      Remove-Tree (Join-Path $Versions $v)
      Remove-Tree (Join-Path $Versions "$v.json")
      Write-Log "versão $v removida das guardadas"
    } catch { Write-Log "não foi possível podar ${v}: $($_.Exception.Message)" }
  }
}

# ------------------------------------------------------------------ remote (GitHub)
function Get-RemoteErrorMessage([string]$err) {
  switch ($err) {
    'none' { return 'Ainda não existe nenhuma versão publicada do BOG Helper. Fale com quem gere a extensão.' }
    'ratelimit' { return 'Limite de pedidos do GitHub atingido (ou acesso recusado). Tente daqui a uma hora.' }
    default { return 'Sem ligação à internet ou o GitHub não responde. Verifique a rede/VPN e volte a tentar.' }
  }
}
function ConvertTo-ReleaseInfo($r) {
  if ($r.draft -or $r.prerelease) { return $null }
  $tag = [string]$r.tag_name
  $ver = $tag -replace '^[vV]', ''
  if ($ver -notmatch '^\d+\.\d+\.\d+$') { return $null }
  $assets = @($r.assets)
  $zipName = "magento-helper-wxt-$ver-chrome.zip"
  $z = $assets | Where-Object { $_.name -eq $zipName } | Select-Object -First 1
  if (-not $z) { return $null }
  $s = $assets | Where-Object { $_.name -eq "$zipName.sha256" } | Select-Object -First 1
  $c = $assets | Where-Object { $_.name -eq 'install.cmd' } | Select-Object -First 1
  return [pscustomobject]@{
    Version = $ver; Tag = $tag; ZipName = $zipName; ZipUrl = $z.browser_download_url; Digest = (Get-DigestHex $z.digest)
    ShaUrl = $(if ($s) { $s.browser_download_url } else { $null })
    CmdUrl = $(if ($c) { $c.browser_download_url } else { $null }); CmdDigest = $(if ($c) { Get-DigestHex $c.digest } else { $null })
  }
}
function Get-Releases([int]$Timeout = 20, [bool]$Retry = $false) {
  if ($script:RemoteLoaded -and -not ($Retry -and -not $script:Remote.Ok -and $script:Remote.Error -eq 'offline')) { return $script:Remote }
  $res = @{ Ok = $false; Error = $null; Items = @() }
  try {
    $raw = $null
    if ($TestMode -and $env:BOG_RELEASES_JSON) {
      if ($env:BOG_RELEASES_JSON -eq 'offline') { throw 'offline' }
      if ($env:BOG_RELEASES_JSON -eq 'ratelimit') { throw 'ratelimit' }
      $raw = @(Get-Content -Raw -LiteralPath $env:BOG_RELEASES_JSON -Encoding UTF8 | ConvertFrom-Json | ForEach-Object { $_ })
    } elseif ($TestMode -and -not $env:BOG_RELEASES_JSON) {
      throw 'offline'
    } else {
      $headers = @{ 'User-Agent' = 'bog-helper-installer'; 'Accept' = 'application/vnd.github+json' }
      $raw = @(Invoke-RestMethod -UseBasicParsing -Uri "https://api.github.com/repos/$Repo/releases?per_page=30" -Headers $headers -TimeoutSec $Timeout | ForEach-Object { $_ })
    }
    $items = @()
    foreach ($r in $raw) { $i = ConvertTo-ReleaseInfo $r; if ($i) { $items += $i } }
    $res.Items = @($items | Sort-Object { [version]$_.Version } -Descending)
    $res.Ok = $true
    if ($res.Items.Count -eq 0) { $res.Ok = $false; $res.Error = 'none' }
  } catch {
    $code = 0
    try { $code = [int]$_.Exception.Response.StatusCode } catch {}
    if ($_.Exception.Message -eq 'ratelimit' -or $code -eq 403 -or $code -eq 429) { $res.Error = 'ratelimit' }
    elseif ($code -eq 404) { $res.Error = 'none' }
    else { $res.Error = 'offline' }
  }
  $script:Remote = $res
  $script:RemoteLoaded = $true
  Write-Log ("GitHub: ok=" + $res.Ok + " erro=" + $res.Error + $(if ($res.Error -eq 'none') { ' (nenhuma versão publicada)' } elseif ($res.Error -eq 'offline') { ' (sem ligação)' } else { '' }) + " versões=" + $res.Items.Count)
  if ($res.Ok) { Invoke-SelfUpdate $res.Items[0] }
  return $res
}
function Get-Asset([string]$url, [string]$dest) {
  if ($TestMode -and (Test-Path -LiteralPath $url)) { Copy-Item -LiteralPath $url -Destination $dest -Force; return }
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $dest -Headers @{ 'User-Agent' = 'bog-helper-installer' } -TimeoutSec 300
}

# ------------------------------------------------------------------ tool self-placement and self-update
function Get-ToolVersion([string]$path) {
  try {
    foreach ($line in (Get-Content -LiteralPath $path -Encoding UTF8 -TotalCount 30)) {
      if ($line -match '^# BOG-TOOL-VERSION:\s*(\d+\.\d+\.\d+)') { return [version]$Matches[1] }
    }
  } catch {}
  return $null
}
function Write-ToolFile([string]$src) {
  $new = $ToolPath + '.new-' + [Guid]::NewGuid().ToString('N')
  Copy-Item -LiteralPath $src -Destination $new
  try {
    if (Test-Path -LiteralPath $ToolPath) { [IO.File]::Replace($new, $ToolPath, [NullString]::Value) } else { Move-Item -LiteralPath $new -Destination $ToolPath }
  } finally { if (Test-Path -LiteralPath $new) { Remove-Item -LiteralPath $new -Force -ErrorAction SilentlyContinue } }
}
function Invoke-SelfPlacement {
  $self = $env:BOG_SELF
  if (-not $self -or -not (Test-Path -LiteralPath $self)) { return }
  if ([IO.Path]::GetFullPath($self) -ieq [IO.Path]::GetFullPath($ToolPath)) { return }
  try {
    if (Test-Path -LiteralPath $ToolPath) {
      if ((Get-Sha $self) -eq (Get-Sha $ToolPath)) { return }
      $placed = Get-ToolVersion $ToolPath
      if ($placed -and $placed -gt $ToolVersion) { Write-Log 'cópia da ferramenta mais recente mantida'; return }
    }
    Write-ToolFile $self
    Write-Log 'cópia da ferramenta atualizada em BOG-Helper.cmd'
  } catch { Write-Log "não foi possível copiar a ferramenta: $($_.Exception.Message)" }
}
function Invoke-SelfUpdate($latest) {
  if (-not $latest -or -not $latest.CmdUrl -or -not $latest.CmdDigest) { return }
  if (-not (Test-Path -LiteralPath $ToolPath)) { return }
  try {
    if ((Get-Sha $ToolPath) -eq $latest.CmdDigest) { return }
    New-Item -ItemType Directory -Force -Path $Work | Out-Null
    $dl = Join-Path $Work 'install.cmd'
    Get-Asset $latest.CmdUrl $dl
    if ((Get-Sha $dl) -ne $latest.CmdDigest) { Write-Log 'self-update: digest não confere, ignorado'; return }
    $newV = Get-ToolVersion $dl; $oldV = Get-ToolVersion $ToolPath
    if (-not $newV -or ($oldV -and $newV -le $oldV)) { Write-Log 'self-update: versão da ferramenta não é mais recente, ignorado'; return }
    Write-ToolFile $dl
    Write-Log "ferramenta atualizada $oldV -> $newV"
    $script:Notes += "A ferramenta foi atualizada para a versão $newV. Esta execução continua com a versão anterior; na próxima usa a nova."
  } catch { Write-Log "self-update falhou: $($_.Exception.Message)" }
}

# ------------------------------------------------------------------ lock, leftovers, recovery, migration
function Get-Lock {
  New-Item -ItemType Directory -Force -Path $Root | Out-Null
  try {
    $script:LockStream = [IO.File]::Open($LockFile, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  } catch [IO.IOException] {
    Write-Host ''
    Say 'O BOG Helper já está em execução (noutra janela). Feche-a e volte a tentar.' 'Red'
    exit 1
  }
}
function Get-Leftovers {
  $r = @()
  if (Test-Path -LiteralPath $Root) {
    foreach ($d in (Get-ChildItem -LiteralPath $Root -Directory -Force)) {
      if ($d.Name -like '.old-*' -or $d.Name -like 'stage-*' -or $d.Name -in @('swap.tmp', 'previous.old', 'staging')) { $r += $d.FullName }
    }
  }
  if (Test-Path -LiteralPath $Versions) {
    foreach ($d in (Get-ChildItem -LiteralPath $Versions -Directory -Force)) { if ($d.Name -like '.tmp-*') { $r += $d.FullName } }
  }
  return $r
}
function Test-OldValid([string]$dir) {
  $v = Get-FolderVersion $dir
  if (-not $v) { return $false }
  $meta = Get-StoreMeta $v
  if (-not $meta) { return $true }
  try {
    $c = Compare-Tree $dir (ConvertTo-Hash $meta.files)
    return (($c.Missing.Count + $c.Modified.Count + $c.Extra.Count) -eq 0)
  } catch { return $false }
}
function Invoke-Recovery {
  foreach ($legacy in @('swap.tmp', 'previous.old')) {
    $p = Join-Path $Root $legacy
    if ((Test-Path -LiteralPath $p) -and $Action -ne 'Check') {
      Stop-Attention "existe uma pasta temporária de uma operação anterior que não terminou: $p`nNão foi feito nada. Fale com quem gere a extensão antes de voltar a usar o BOG Helper."
    }
  }
  if (Test-Path -LiteralPath $Current) { return }
  $olds = @(Get-ChildItem -LiteralPath $Root -Directory -Force -Filter '.old-*' -ErrorAction SilentlyContinue)
  if ($olds.Count -eq 0) { return }
  $valid = @($olds | Where-Object { Test-OldValid $_.FullName })
  if ($olds.Count -eq 1 -and $valid.Count -eq 1) {
    if ($Action -eq 'Check') { $script:Notes += 'Uma instalação interrompida foi encontrada; use Reparar ou execute outra ação para a recuperar.'; return }
    Move-Dir $olds[0].FullName $Current
    Write-Log "recuperada instalação interrompida (.old-*) para current"
    Say 'Foi encontrada uma instalação interrompida e a versão anterior foi reposta.' 'Yellow'
    return
  }
  Stop-Attention "foram encontradas pastas de uma instalação interrompida em $Root e não é possível escolher com segurança (pastas .old-*).`nNão foi apagado nada. Fale com quem gere a extensão."
}
function Invoke-Migration {
  $cv = if (Test-Path -LiteralPath $Current) { Get-FolderVersion $Current } else { $null }
  if ($cv -and -not (Test-Path -LiteralPath (Join-Path $Versions "$cv.json"))) {
    try { Save-Version $Current $cv $null $null; if (-not (Read-State)) { Write-State $cv $null }; Write-Log "versão atual $cv registada em versions" } catch { Write-Log "registo da versão atual falhou: $($_.Exception.Message)" }
  }
  if (Test-Path -LiteralPath $Previous) {
    $pv = Get-FolderVersion $Previous
    if (-not $pv) { $script:Notes += "A pasta antiga 'previous' não tem um manifest válido e foi deixada como está: $Previous"; return }
    try {
      if (-not (Test-Path -LiteralPath (Join-Path $Versions "$pv.json"))) { Save-Version $Previous $pv $null $null }
      if (Test-VersionStore $pv) { Remove-Tree $Previous; Write-Log "previous ($pv) migrada para versions" }
    } catch { Write-Log "migração de previous falhou: $($_.Exception.Message)"; $script:Notes += "Não foi possível migrar a pasta antiga 'previous'." }
  }
}

# ------------------------------------------------------------------ Chrome profiles (read only)
function Open-SharedText([string]$path) {
  $fs = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
  try { $sr = New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8); return $sr.ReadToEnd() } finally { $fs.Dispose() }
}
function Get-Key($d, [string]$k) {
  if ($d -is [System.Collections.IDictionary] -and (@($d.Keys) -contains $k)) { return $d[$k] }
  return $null
}
# Reports only: profiles loading our ID (with path) and other unpacked entries that look like BOG Helper.
function Get-ChromeScan {
  $ud = if ($TestMode -and $env:BOG_CHROME_USERDATA) { $env:BOG_CHROME_USERDATA } else { Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data' }
  $res = @{ Exists = (Test-Path -LiteralPath $ud); Loaded = @(); Others = @(); Errors = 0 }
  if (-not $res.Exists) { return $res }
  try { Add-Type -AssemblyName System.Web.Extensions } catch {}
  $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
  $ser.MaxJsonLength = [int]::MaxValue
  $res.Stale = 0
  foreach ($prof in (Get-ChildItem -LiteralPath $ud -Directory -ErrorAction SilentlyContinue)) {
    # Merge both preference files per extension id, then decide what is a real unpacked install.
    $entries = @{}
    foreach ($fn in @('Preferences', 'Secure Preferences')) {
      $f = Join-Path $prof.FullName $fn
      if (-not (Test-Path -LiteralPath $f)) { continue }
      try {
        $obj = $ser.DeserializeObject((Open-SharedText $f))
        $settings = Get-Key (Get-Key $obj 'extensions') 'settings'
        if ($settings -isnot [System.Collections.IDictionary]) { continue }
        foreach ($id in @($settings.Keys)) {
          $e = $settings[$id]
          if (-not $entries.ContainsKey($id)) { $entries[$id] = @{ Path = ''; Name = ''; HasManifest = $false; InPrefs = $false; Unpacked = $false; Disabled = $false } }
          $m = $entries[$id]
          $p = [string](Get-Key $e 'path'); if ($p -and -not $m.Path) { $m.Path = $p }
          $mf = Get-Key $e 'manifest'
          if ($mf -is [System.Collections.IDictionary]) { $m.HasManifest = $true; $n = [string](Get-Key $mf 'name'); if ($n -and -not $m.Name) { $m.Name = $n } }
          if ($fn -eq 'Preferences') { $m.InPrefs = $true }
          if ((Get-Key $e 'location') -eq 4) { $m.Unpacked = $true }
          $st = Get-Key $e 'state'
          if ($null -ne $st -and ($st -is [int] -or $st -is [long]) -and $st -eq 0) { $m.Disabled = $true }
          $dr = Get-Key $e 'disable_reasons'
          if ($null -ne $dr) {
            if (($dr -is [int] -or $dr -is [long]) -and $dr -gt 0) { $m.Disabled = $true }
            elseif ($dr -isnot [string] -and $dr -is [System.Collections.IEnumerable] -and @($dr).Count -gt 0) { $m.Disabled = $true }
          }
        }
      } catch { $res.Errors++; $res.LastErr = $_.Exception.Message }
    }
    foreach ($id in $entries.Keys) {
      $m = $entries[$id]
      $isOurs = ($id -eq $ExtId)
      $looksBog = ($m.Name -match 'BOG Helper|Magento Helper') -or ($m.Unpacked -and $m.Path -match 'BOG-Helper|magento-helper|bog-studio')
      # Real unpacked install: the path is a folder that holds a manifest.json (Chrome keeps no manifest or
      # name for unpacked extensions any more, and may list them only in Secure Preferences).
      $mfPath = $null
      try { if ($m.Path -and (Test-Path -LiteralPath $m.Path -PathType Container)) { $c = Join-Path $m.Path 'manifest.json'; if (Test-Path -LiteralPath $c -PathType Leaf) { $mfPath = $c } } } catch {}
      if (-not $isOurs -and -not $looksBog) {
        # An unrelated unpacked extension: only its manifest name decides, and nothing about it is kept unless it is BOG Helper.
        if ($m.Unpacked -and $mfPath) {
          $mj = Read-Json $mfPath
          if ($mj -and ([string]$mj.name) -match 'BOG Helper|Magento Helper') { $looksBog = $true }
        }
        if (-not $looksBog) { continue }
      }
      if (-not $mfPath) { $res.Stale++; continue }
      if ($isOurs) { $res.Loaded += [pscustomobject]@{ Profile = $prof.Name; Path = $m.Path; Disabled = $m.Disabled } }
      else { $res.Others += [pscustomobject]@{ Profile = $prof.Name; Id = $id; Path = $m.Path; Disabled = $m.Disabled } }
    }
  }
  return $res
}

# ------------------------------------------------------------------ check (read only)
function Invoke-Check([bool]$Quiet = $false) {
  $issues = @()
  $ok = { param($t) if (-not $Quiet) { Say "  [OK]  $t" 'Green' } }
  $bad = { param($t) $script:__issues += $t; if (-not $Quiet) { Say "  [!!]  $t" 'Yellow' } }
  $bc = { param($t) $script:__chrome += $t; if (-not $Quiet) { Say "  [!!]  $t" 'Yellow' } }
  $script:__issues = @(); $script:__chrome = @()
  if (-not $Quiet) { Say ''; Say 'Verificação da instalação' 'Cyan' }
  $curVer = $null; $curMetaOk = $false
  if (-not (Test-Path -LiteralPath $Current)) {
    & $bad "A pasta 'current' não existe: o BOG Helper não está instalado."
  } else {
    & $ok "A pasta 'current' existe: $Current"
    $curVer = Get-FolderVersion $Current
    if (-not $curVer) { & $bad "O manifest.json não existe ou não é válido." }
    else {
      & $ok "manifest.json válido, versão $curVer"
      $key = (Read-Json (Join-Path $Current 'manifest.json')).key
      if (-not $key) { & $bad 'O manifest.json não tem o campo "key" (o identificador da extensão mudaria).' }
      $meta = Get-StoreMeta $curVer
      if (-not $meta) { & $bad "Não há dados da versão (versions\$curVer.json) para a versão $curVer." }
      else {
        & $ok "Dados da versão $curVer encontrados"
        $c = Compare-Tree $Current (ConvertTo-Hash $meta.files)
        if ($c.Missing.Count) { foreach ($f in $c.Missing) { & $bad "Ficheiro em falta: $f" } }
        if ($c.Modified.Count) { foreach ($f in $c.Modified) { & $bad "Ficheiro alterado: $f" } }
        if ($c.Extra.Count) { foreach ($f in $c.Extra) { & $bad "Ficheiro a mais: $f" } }
        if (($c.Missing.Count + $c.Modified.Count + $c.Extra.Count) -eq 0) { & $ok "Todos os ficheiros conferem ($(@($meta.files.PSObject.Properties).Count))" }
      }
    }
  }
  foreach ($l in (Get-Leftovers)) { & $bad "Resto de uma operação anterior: $l" }
  if (Test-Path -LiteralPath $Previous) { & $bad "Pasta antiga 'previous' ainda por migrar: $Previous" }
  $local = Get-LocalVersions
  if (-not $Quiet) { Say ("  Versões guardadas: " + $(if ($local.Count) { $local -join ', ' } else { 'nenhuma' })) }
  $scan = Get-ChromeScan
  if (-not $Quiet) {
    Say ''; Say 'Perfis do Chrome (só leitura)' 'Cyan'
    if (-not $scan.Exists) { Say '  Não encontrei a pasta de dados do Chrome.' }
    elseif ($scan.Loaded.Count -eq 0) { Say '  Nenhum perfil tem o BOG Helper carregado (ainda não foi carregado, ou foi removido).' 'Yellow' }
    else {
      foreach ($l in $scan.Loaded) {
        if ($l.Disabled) { Say "  [!!]  Perfil '$($l.Profile)' tem o BOG Helper instalado mas desativado (pasta: $($l.Path))" 'Yellow' }
        else { Say "  [OK]  Perfil '$($l.Profile)' carrega o BOG Helper de: $($l.Path)" 'Green' }
      }
    }
    foreach ($o in $scan.Others) { Say "  [!!]  Perfil '$($o.Profile)': outra instalação do BOG Helper (id $($o.Id)): $($o.Path)" 'Yellow' }
    if ($scan.Errors) { Say '  Alguns ficheiros de preferências não puderam ser lidos.' }
  }
  foreach ($l in $scan.Loaded) {
    if ($l.Disabled) { & $bc "O BOG Helper está desativado no perfil '$($l.Profile)': ative-o em chrome://extensions." }
    $same = $true
    try { $same = ([IO.Path]::GetFullPath($l.Path).TrimEnd('\') -ieq [IO.Path]::GetFullPath($Current).TrimEnd('\')) } catch {}
    if (-not $same) {
      & $bc "O perfil '$($l.Profile)' carrega a extensão de outra pasta ($($l.Path)); deve ser $Current"
    }
  }
  if ($scan.Others.Count) { $script:__chrome += "Há uma instalação antiga do BOG Helper (outro identificador) no Chrome." }
  $fileIssues = @($script:__issues); $chromeIssues = @($script:__chrome)
  $issues = @($fileIssues + $chromeIssues)
  if (-not $Quiet) {
    Say ''
    if ($issues.Count -eq 0) { Say 'Tudo em ordem.' 'Green' } else { Say "$($issues.Count) problema(s) encontrado(s)." 'Yellow' }
    if ($scan.Others.Count) {
      Say 'Remova a instalação antiga em chrome://extensions e deixe só a que carrega a pasta "current".'
    }
  }
  Write-Log ("verificação: " + $issues.Count + " problema(s); registos obsoletos do Chrome ignorados: " + $scan.Stale)
  return @{ Issues = $issues; FileIssues = $fileIssues; ChromeIssues = $chromeIssues; Version = $curVer; Scan = $scan }
}

# ------------------------------------------------------------------ install pipeline
function Get-VerifiedZip($rel) {
  New-Item -ItemType Directory -Force -Path $Work | Out-Null
  $zip = Join-Path $Work $rel.ZipName
  $expected = $rel.Digest
  try {
    if (-not $expected -and $rel.ShaUrl) {
      $shaFile = Join-Path $Work ($rel.ZipName + '.sha256')
      Get-Asset $rel.ShaUrl $shaFile
      $expected = Read-ShaFile $shaFile
    }
  } catch { Fail 'Falha ao descarregar a soma de verificação. Verifique a ligação à internet e volte a tentar.' }
  if (-not $expected) { Fail 'Esta versão não tem soma de verificação (SHA-256), por isso não é possível confirmar a integridade. Não foi instalado nada. Fale com quem gere a extensão.' }
  try {
    Say "A descarregar $($rel.ZipName)..."
    Get-Asset $rel.ZipUrl $zip
  } catch { Fail 'Falha ao descarregar a extensão. Verifique a ligação à internet e volte a tentar.' }
  Assert-Sha $zip $expected
  return @{ Zip = $zip; Sha = $expected }
}
function Assert-Sha([string]$zip, [string]$expected) {
  if ($expected -notmatch '^[0-9a-f]{64}$' -or $expected -ne (Get-Sha $zip)) {
    Fail 'A verificação SHA-256 falhou: o ficheiro está corrompido ou foi alterado. Não foi instalado. Tente de novo; se persistir, avise quem gere a extensão.'
  }
  Say 'SHA-256 verificado.'
}
function New-StageFromZip([string]$zip) {
  New-Item -ItemType Directory -Force -Path $Root | Out-Null
  $stage = Join-Path $Root ('stage-' + [Guid]::NewGuid().ToString('N'))
  try {
    Expand-Archive -LiteralPath $zip -DestinationPath $stage -Force
  } catch {
    $lock = Is-LockError $_
    try { Remove-Tree $stage } catch {}
    if ($lock) { Fail "Não foi possível escrever em $Root. $LockMsg" }
    Fail "Não foi possível extrair o ZIP (ficheiro inválido ou erro de disco): $($_.Exception.Message)"
  }
  return $stage
}
# $stage: extracted folder. $meta: Version, Tag, ZipSha. Swaps it in with atomic renames and verifies.
function Install-FromStage([string]$stage, $meta) {
  $ver = Get-FolderVersion $stage
  if (-not $ver) { try { Remove-Tree $stage } catch {}; Fail 'O pacote não contém um manifest.json válido.' }
  if ($meta.Version -and $meta.Version -ne $ver) { try { Remove-Tree $stage } catch {}; Fail "O pacote tem a versão $ver, mas era esperada a $($meta.Version)." }
  try { $files = Get-TreeHashes $stage } catch { try { Remove-Tree $stage } catch {}; Fail 'O pacote contém ficheiros inválidos.' }
  Save-Version $stage $ver $meta.Tag $meta.ZipSha
  $hadCur = Test-Path -LiteralPath $Current
  $old = Join-Path $Root ('.old-' + [Guid]::NewGuid().ToString('N'))
  $moved = $false
  try {
    $script:Touched = $true
    if ($hadCur) { Move-Dir $Current $old; $moved = $true }
    Move-Dir $stage $Current
    $c = Compare-Tree $Current $files
    if (($c.Missing.Count + $c.Modified.Count + $c.Extra.Count) -ne 0) { throw 'A verificação final da instalação falhou.' }
  } catch {
    $locked = Is-LockError $_; $err = $_.Exception.Message
    $restored = $true
    try {
      if ($moved) {
        if (Test-Path -LiteralPath $Current) { Remove-Tree $Current }
        Move-Dir $old $Current
      } elseif (-not $hadCur -and (Test-Path -LiteralPath $Current)) { Remove-Tree $Current }
    } catch { $restored = $false }
    try { if (Test-Path -LiteralPath $stage) { Remove-Tree $stage } } catch {}
    if ($restored) { $script:Touched = $false }
    Write-Log "instalação de $ver falhou: $err (restaurado=$restored)"
    if ($locked) { Fail $LockMsg }
    Fail "Não foi possível substituir a instalação: $err"
  }
  $script:Touched = $false
  if ($moved) { try { Remove-Tree $old } catch { $script:Notes += "Ficou uma pasta temporária por apagar: $old"; Write-Log "não foi possível apagar $old" } }
  try { Write-State $ver $meta.Tag } catch { Write-Log "estado não gravado: $($_.Exception.Message)" }
  Invoke-Prune $ver
  Write-Log "instalada a versão $ver (anterior: $(if ($hadCur) { 'sim' } else { 'nenhuma' }))"
  return $ver
}
function Install-Release($rel) {
  if (Test-VersionStore $rel.Version) { return Install-Local $rel.Version }
  $z = Get-VerifiedZip $rel
  $stage = New-StageFromZip $z.Zip
  return Install-FromStage $stage @{ Version = $rel.Version; Tag = $rel.Tag; ZipSha = $z.Sha }
}
function Install-Local([string]$ver) {
  if (-not (Test-VersionStore $ver)) { Fail "A cópia guardada da versão $ver não está íntegra." }
  $meta = Get-StoreMeta $ver
  $stage = Join-Path $Root ('stage-' + [Guid]::NewGuid().ToString('N'))
  Copy-Item -LiteralPath (Join-Path $Versions $ver) -Destination $stage -Recurse
  return Install-FromStage $stage @{ Version = $ver; Tag = $meta.tag; ZipSha = $meta.zipSha256 }
}
function Install-ZipFile([string]$zip, [string]$shaPath) {
  if (-not (Test-Path -LiteralPath $zip)) { Fail "Ficheiro de teste não encontrado: $zip" }
  if (-not $shaPath) { $shaPath = "$zip.sha256" }
  if (-not (Test-Path -LiteralPath $shaPath)) { Fail "Ficheiro .sha256 de teste não encontrado: $shaPath" }
  Say "(modo de teste) a usar $zip"
  $expected = Read-ShaFile $shaPath
  Assert-Sha $zip $expected
  $stage = New-StageFromZip $zip
  return Install-FromStage $stage @{ Version = $null; Tag = $null; ZipSha = $expected }
}

function Show-Steps([string]$ver, [bool]$first) {
  Say ''
  Say "BOG Helper: versão $ver instalada." 'Green'
  Say "Pasta: $Current"
  $local = Get-LocalVersions
  Say ("Versões guardadas: " + $(if ($local.Count) { $local -join ', ' } else { 'nenhuma' }))
  if ($first) {
    $copied = $false
    if ($env:BOG_NO_CLIP -ne '1') { try { Set-Clipboard -Value $Current; $copied = $true } catch {} }
    if ($copied) { Say 'O caminho da pasta foi copiado para a área de transferência.' }
    else { Say 'Não foi possível copiar o caminho automaticamente; copie-o da linha "Pasta" acima.' 'Yellow' }
    Say ''
    Say 'PRIMEIRA INSTALAÇÃO:' 'Cyan'
    Say '  1. No Chrome, em chrome://extensions, ative o "Modo de programador (Developer mode)" no canto superior direito.'
    Say '  2. Clique em "Carregar expandida (Load unpacked)". Na janela que abre, clique na barra de endereço no topo,'
    Say '     prima Ctrl+V (o caminho já foi copiado), prima Enter e clique em "Selecionar pasta". Pasta:'
    Say "     $Current"
  }
  Say ''
  Say 'Em chrome://extensions, clique em "Recarregar (Reload)" no BOG Helper.' 'Cyan'
  Say 'Endereço das extensões: chrome://extensions'
  Say 'O Chrome deve carregar sempre a pasta "current".'
  Say 'Da próxima vez, abra: %LOCALAPPDATA%\BOG-Helper\BOG-Helper.cmd (Windows + R)'
  Say ''
}
function Open-Chrome {
  if ($TestMode) { return }
  $chrome = $null
  foreach ($p in @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")) {
    if ($p -and (Test-Path -LiteralPath $p)) { $chrome = $p; break }
  }
  if ($chrome) { try { Start-Process -FilePath $chrome -ArgumentList 'chrome://extensions' } catch {} }
  else { Say 'Não encontrei o Chrome: abra-o e escreva na barra de endereços chrome://extensions' 'Yellow' }
}

# ------------------------------------------------------------------ prompts
function Initialize-Ui {
  if ($env:NO_COLOR) { $script:Plain = $true }
  try { if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected) { $script:Plain = $true } } catch { $script:Plain = $true }
  try { if ($Host.Name -ne 'ConsoleHost') { $script:Plain = $true } } catch { $script:Plain = $true }
  if ($script:Plain) { return }
  try {
    if (-not ('Bog.Console' -as [type])) {
      Add-Type -Namespace Bog -Name Console -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern System.IntPtr GetStdHandle(int nStdHandle);
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern bool GetConsoleMode(System.IntPtr hConsoleHandle, out uint lpMode);
[System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)]
public static extern bool SetConsoleMode(System.IntPtr hConsoleHandle, uint dwMode);
'@
    }
    $h = [Bog.Console]::GetStdHandle(-11); $mode = 0
    if ([Bog.Console]::GetConsoleMode($h, [ref]$mode)) { if ([Bog.Console]::SetConsoleMode($h, $mode -bor 0x0004)) { $script:Ansi = $true } }
  } catch { $script:Ansi = $false }
  try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
    $script:Unicode = ([int][Console]::OutputEncoding.CodePage -eq 65001)
  } catch { $script:Unicode = $false }
  if (-not $script:Ansi) { $script:Plain = $true }
}
function Confirm-Action([string]$q) {
  if ($Yes) { return $true }
  try {
    Write-Host ''
    $a = Read-Host "$q (s/N)"
    return (([string]$a).Trim().ToLowerInvariant() -in @('s', 'sim', 'y', 'yes'))
  } catch { return $false }
}
function Wait-Return {
  try {
    if ($script:Plain) { [void](Read-Host 'Prima Enter para voltar ao menu') }
    else { Say 'Prima uma tecla para voltar ao menu.' 'DarkGray'; [void][Console]::ReadKey($true) }
  } catch {}
}
# Returns the chosen index, or -1 for cancel/EOF.
function Select-FromList([string[]]$Items, [int]$Default, [scriptblock]$Header) {
  if ($script:Plain) {
    while ($true) {
      if ($Header) { & $Header }
      for ($i = 0; $i -lt $Items.Count; $i++) { Write-Host ("  {0}  {1}" -f ($i + 1), $Items[$i]) }
      try { $a = Read-Host 'Escolha um número (0 para sair)' } catch { return -1 }
      if ($null -eq $a) { return -1 }
      $n = 0
      if ([int]::TryParse(([string]$a).Trim(), [ref]$n)) {
        if ($n -eq 0) { return -1 }
        if ($n -ge 1 -and $n -le $Items.Count) { return ($n - 1) }
      }
      Write-Host 'Opção inválida.'
    }
  }
  $e = [char]27
  $sel = $Default; $lines = 0
  if ($Header) { & $Header }
  $g = if ($script:Unicode) { [string][char]0x203A } else { '>' }
  while ($true) {
    if ($lines -gt 0) { [Console]::Write("$e[${lines}A$e[J") }
    $lines = 0
    $out = New-Object Text.StringBuilder
    for ($i = 0; $i -lt $Items.Count; $i++) {
      if ($i -eq $sel) { [void]$out.Append("  $e[1m$e[38;5;173m$g $($Items[$i])$e[0m`n") } else { [void]$out.Append("    $($Items[$i])`n") }
      $lines++
    }
    $ar = if ($script:Unicode) { '↑ ↓' } else { '^ v' }; $sp = if ($script:Unicode) { '·' } else { '-' }
    [void]$out.Append("`n  $e[90m$ar escolhe $sp Enter confirma $sp números $sp Esc sai$e[0m`n"); $lines += 2
    [Console]::Write($out.ToString())
    $k = [Console]::ReadKey($true)
    switch ($k.Key) {
      'UpArrow' { $sel = ($sel - 1 + $Items.Count) % $Items.Count }
      'DownArrow' { $sel = ($sel + 1) % $Items.Count }
      'Enter' { return $sel }
      'Escape' { return -1 }
      default {
        $n = 0
        if ([int]::TryParse([string]$k.KeyChar, [ref]$n) -and $n -ge 1 -and $n -le [Math]::Min(9, $Items.Count)) { return ($n - 1) }
      }
    }
  }
}

# ------------------------------------------------------------------ actions
function Get-InstalledVersion {
  if (-not (Test-Path -LiteralPath $Current)) { return $null }
  return (Get-FolderVersion $Current)
}
function Invoke-InstallAction {
  $installed = Get-InstalledVersion
  $first = -not (Test-Path -LiteralPath $Current)
  if ($ZipPath) {
    $ver = Install-ZipFile $ZipPath $ShaPath
    Show-Steps $ver $first
    return 0
  }
  $r = Get-Releases 20 $true
  if (-not $r.Ok) { Fail (Get-RemoteErrorMessage $r.Error) }
  $latest = $r.Items[0]
  if ($installed) {
    if ([version]$installed -eq [version]$latest.Version) { Say "Já tem a versão mais recente ($installed). Nada a fazer." 'Green'; return 0 }
    if ([version]$installed -gt [version]$latest.Version) { Say "A versão instalada ($installed) é mais recente do que a última publicada ($($latest.Version)). Nada a fazer." 'Yellow'; return 0 }
  }
  Say "A instalar a versão $($latest.Version)..."
  $ver = Install-Release $latest
  Show-Steps $ver $first
  if ($first) { Open-Chrome }
  return 0
}
function Invoke-RollbackAction([string]$target) {
  $installed = Get-InstalledVersion
  $r = Get-Releases 20 $true
  $local = Get-LocalVersions
  if (-not $target) {
    $set = @{}
    foreach ($v in $local) { $set[$v] = 'guardada' }
    if ($r.Ok) { foreach ($i in $r.Items) { if (-not $set.ContainsKey($i.Version)) { $set[$i.Version] = 'remota' } } }
    $vers = @($set.Keys | Sort-Object { [version]$_ } -Descending)
    if ($vers.Count -eq 0) { Fail 'Não há versões disponíveis para recuperar.' }
    $labels = @($vers | ForEach-Object {
      $t = $_
      if ($t -eq $installed) { "$t (instalada)" } elseif ($set[$t] -eq 'guardada') { "$t (guardada)" } else { $t }
    })
    $hdr = {
      Write-Host ''
      Write-Host 'Voltar a uma versão anterior' -ForegroundColor Cyan
      if (-not $r.Ok) { Write-Host 'Sem ligação ao GitHub: só estão disponíveis as versões guardadas neste computador.' -ForegroundColor Yellow }
      Write-Host 'As versões guardadas funcionam sem internet.'
      Write-Host ''
    }
    $idx = Select-FromList $labels 0 $hdr
    if ($idx -lt 0) { Say 'Cancelado.'; return 0 }
    $target = $vers[$idx]
  }
  if ($installed -eq $target) { Say "A versão $target já está instalada. Nada a fazer." 'Green'; return 0 }
  if ($installed -and ([version]$target -lt [version]$installed)) {
    if (-not (Confirm-Action "Vai voltar da versão $installed para a $target (mais antiga). Continuar?")) { Say 'Cancelado.'; return 0 }
  }
  $ver = $null
  if (Test-VersionStore $target) {
    Say "A usar a cópia guardada da versão $target."
    $ver = Install-Local $target
  } else {
    if (-not $r.Ok) { Fail "A versão $target não está guardada neste computador e não há ligação ao GitHub. $(Get-RemoteErrorMessage $r.Error)" }
    $rel = $r.Items | Where-Object { $_.Version -eq $target } | Select-Object -First 1
    if (-not $rel) { Fail "A versão $target não existe nas versões publicadas." }
    $ver = Install-Release $rel
  }
  Show-Steps $ver $false
  return 0
}
function Invoke-RepairAction {
  $state = Read-State
  if (-not (Test-Path -LiteralPath $Current) -and -not $state -and (Get-Leftovers).Count -eq 0) { Say 'O BOG Helper não está instalado. Use "Instalar ou atualizar".' 'Yellow'; return 0 }
  $chk = Invoke-Check $false
  if ($chk.FileIssues.Count -eq 0) {
    if ($chk.ChromeIssues.Count) { Say 'Os ficheiros estão bem; os problemas encontrados são no Chrome. Corrija em chrome://extensions (remova a instalação antiga e carregue só a pasta "current"). Não é preciso reparar ficheiros.' 'Yellow' }
    else { Say 'Nada a reparar.' 'Green' }
    return 0
  }
  if (-not (Confirm-Action 'Reparar agora? (a instalação atual será substituída por uma cópia verificada)')) { Say 'Cancelado.'; return 0 }
  $ver = $chk.Version
  if (-not $ver -and $state) { $ver = [string]$state.version }
  $installedNew = $null
  if ($ver -and (Test-VersionStore $ver)) {
    Say "A repor a versão $ver a partir da cópia guardada."
    $installedNew = Install-Local $ver
  } else {
    $r = Get-Releases 20 $true
    if (-not $r.Ok) { Fail (Get-RemoteErrorMessage $r.Error) }
    $rel = if ($ver) { $r.Items | Where-Object { $_.Version -eq $ver } | Select-Object -First 1 } else { $r.Items[0] }
    if (-not $rel) { Fail "A versão $ver já não está disponível no GitHub nem guardada neste computador." }
    Say "A voltar a descarregar a versão $($rel.Version)."
    $installedNew = Install-Release $rel
  }
  foreach ($l in (Get-Leftovers)) {
    try { Remove-Tree $l; Write-Log "resto removido: $l" } catch { Say "Não foi possível apagar $l ($($_.Exception.Message))" 'Yellow' }
  }
  if (Test-Path -LiteralPath $Previous) { Invoke-Migration }
  Show-Steps $installedNew $false
  return 0
}
function Invoke-RemoveAction {
  $present = @('current', 'versions', 'state.json', 'BOG-Helper.cmd') | Where-Object { Test-Path -LiteralPath (Join-Path $Root $_) }
  if (-not (Test-Path -LiteralPath $Root) -or -not $present) { Say 'O BOG Helper não está instalado neste computador. Nada foi alterado.'; return 0 }
  $pre = Get-ChromeScan
  Say ''
  Say "Vai apagar a instalação e as versões guardadas em $Root (o ficheiro de registo (log) fica)." 'Yellow'
  if (-not (Confirm-Action 'Remover o BOG Helper deste computador?')) { Say 'Cancelado.'; return 0 }
  $script:Touched = $false
  if (Test-Reparse $Root) { Fail "Recusado: a pasta do BOG Helper é uma ligação simbólica ou junção: $Root" }
  $links = @(Find-Reparse $Root)
  if ($links.Count) { Fail "Recusado: há uma ligação simbólica ou junção dentro de $Root ($($links[0])). Não foi apagado nada; fale com quem gere a extensão." }
  $script:Touched = $true
  foreach ($d in (Get-ChildItem -LiteralPath $Root -Force)) {
    if ($d.Name -in @('logs', 'bog-helper.lock')) { continue }
    Remove-Tree $d.FullName
  }
  $script:Touched = $false
  Write-Log 'BOG Helper removido'
  Say ''
  Say 'BOG Helper removido deste computador.' 'Green'
  if ($pre.Loaded.Count) {
    $profs = @($pre.Loaded | ForEach-Object { $_.Profile } | Select-Object -Unique) -join ', '
    Say "Falta remover a extensão no Chrome (perfil: $profs): em chrome://extensions, clique em ""Remover (Remove)"" no BOG Helper."
  } else {
    Say 'O BOG Helper já não está carregado em nenhum perfil do Chrome.'
  }
  return 0
}
function Invoke-OpenFolder {
  if ($TestMode) { Say "(modo de teste) abriria $Root"; return 0 }
  try { Start-Process explorer.exe -ArgumentList ('"' + $Root + '"') } catch { Say "Pasta: $Root" }
  return 0
}

function Invoke-Action([scriptblock]$block) {
  try {
    $res = @(& $block)
    if ($res.Count -eq 0) { return 0 }
    return [int]$res[-1]
  } catch {
    $kind = $_.Exception.Data['bog']
    $msg = $_.Exception.Message
    Write-Host ''
    if ($kind -eq 'attention') {
      Say "ATENÇÃO: $msg" 'Red'
    } else {
      if ($kind -eq 'fail') { Say "ERRO: $msg" 'Red' } else { Say "ERRO inesperado: $msg" 'Red' }
      if ($script:Touched) {
        Say 'ATENÇÃO: a instalação pode estar incompleta. Os ficheiros estão em:' 'Red'
        Say "  $Root"
        Say '  Fale com quem gere a extensão.' 'Red'
      } else {
        Say 'Nada foi alterado.' 'Red'
      }
    }
    Write-Log "erro: $msg"
    Say "Ficheiro de registo (log): $LogFile"
    return 1
  }
}

# ------------------------------------------------------------------ menu
function Show-Menu {
  $script:WantPause = $false
  while ($true) {
    $installed = Get-InstalledVersion
    if (-not $script:RemoteLoaded) { Say 'A verificar o GitHub...' }
    $r = Get-Releases 8
    $latest = if ($r.Ok) { $r.Items[0].Version } else { $null }
    $update = ($installed -and $latest -and ([version]$latest -gt [version]$installed))
    $notes = @($script:Notes)
    if (@(Get-Leftovers).Count) { $notes += 'Foi encontrada uma operação interrompida (restos em disco). Use Verificar ou Reparar.' }
    $old = $null
    try { $old = Get-ChromeScan } catch {}
    if ($old -and $old.Others.Count) { $notes += 'Há uma instalação antiga do BOG Helper no Chrome (outro identificador). Use Verificar.' }
    $hdr = {
      Write-Host ''
      Write-Host '  BOG Helper' -ForegroundColor Cyan
      Write-Host ("  Versão instalada: " + $(if ($installed) { $installed } else { 'nenhuma' }))
      Write-Host ("  Última versão no GitHub: " + $(if ($latest) { $latest } elseif ($r.Error -eq 'none') { 'nenhuma versão publicada' } elseif ($r.Error -eq 'ratelimit') { 'limite de pedidos do GitHub' } else { 'sem ligação' }) + $(if ($update) { '  (há atualização)' } else { '' }))
      foreach ($n in $notes) { Write-Host "  AVISO: $n" -ForegroundColor Yellow }
      Write-Host ''
    }
    $items = @(
      ('Instalar ou atualizar' + $(if ($update) { ' (há atualização)' } else { '' })),
      'Verificar instalação', 'Reparar', 'Voltar a uma versão anterior', 'Remover', 'Abrir pasta', 'Sair')
    $default = if ($update) { 0 } else { 1 }
    $idx = Select-FromList $items $default $hdr
    if ($idx -lt 0 -or $idx -eq 6) { return 0 }
    $script:Notes = @()
    switch ($idx) {
      0 { [void](Invoke-Action { Invoke-InstallAction }) }
      1 { [void](Invoke-Action { Invoke-Check $false | Out-Null; 0 }) }
      2 { [void](Invoke-Action { Invoke-RepairAction }) }
      3 { [void](Invoke-Action { Invoke-RollbackAction $null }) }
      4 { [void](Invoke-Action { Invoke-RemoveAction }) }
      5 { [void](Invoke-Action { Invoke-OpenFolder }) }
    }
    Wait-Return
  }
}

# ------------------------------------------------------------------ main
$exitCode = 0
try {
  if ($Action -eq 'Check' -and -not (Test-Path -LiteralPath $Root)) { Say "O BOG Helper não está instalado (não existe $Root). Nada foi criado." 'Yellow'; exit 3 }
  # A newer placed copy of the tool wins: run it with the same arguments (one click, newest code).
  if ($env:BOG_SELF -and (Test-Path -LiteralPath $ToolPath) -and ([IO.Path]::GetFullPath($env:BOG_SELF) -ine [IO.Path]::GetFullPath($ToolPath))) {
    $pv = Get-ToolVersion $ToolPath
    if ($pv -and $pv -gt $ToolVersion -and $env:BOG_NO_RELAUNCH -ne '1') {
      $placedOk = $false
      try {
        $ptxt = [IO.File]::ReadAllText($ToolPath, [Text.Encoding]::UTF8)
        $cut = $ptxt.IndexOf('#>')
        if ($cut -ge 0) {
          $ptok = $null; $perr = $null
          [void][Management.Automation.Language.Parser]::ParseInput($ptxt.Substring($cut + 2), [ref]$ptok, [ref]$perr)
          $placedOk = ($perr.Count -eq 0)
        }
      } catch {}
      if (-not $placedOk) {
        Say 'AVISO: a cópia mais recente da ferramenta (BOG-Helper.cmd) está danificada e não será usada; a continuar com esta versão.' 'Yellow'
      } else {
        $child = $null
        try { $child = Start-Process -FilePath $env:ComSpec -ArgumentList ('/c ""' + $ToolPath + '" ' + $env:BOG_ARGS + '"') -PassThru -NoNewWindow } catch {}
        if ($child) {
          $null = $child.Handle
          $child.WaitForExit()
          exit $child.ExitCode
        }
      }
    }
  }
  Initialize-Ui
  Get-Lock
  Write-Log "início (ação: $(if ($Action) { $Action } else { 'menu' }))"
  try {
    Invoke-Recovery
    if ($Action -ne 'Check' -and $Action -ne 'Remove') { Invoke-Migration; Invoke-SelfPlacement }
  } catch {
    $kind = $_.Exception.Data['bog']
    Write-Host ''
    if ($kind -eq 'attention') { Say "ATENÇÃO: $($_.Exception.Message)" 'Red' } else { Say "ERRO: $($_.Exception.Message)" 'Red' }
    Write-Log "arranque: $($_.Exception.Message)"
    Say "Ficheiro de registo (log): $LogFile"
    exit 1
  }
  if ($Action) {
    switch ($Action) {
      'Install' { $exitCode = Invoke-Action { Invoke-InstallAction } }
      'Check' {
        $exitCode = Invoke-Action { $c = Invoke-Check $false; if (-not (Test-Path -LiteralPath $Current) -or $c.Issues.Count) { 3 } else { 0 } }
      }
      'Repair' { $exitCode = Invoke-Action { Invoke-RepairAction } }
      'Rollback' { $exitCode = Invoke-Action { Invoke-RollbackAction $Version } }
      'Remove' { $exitCode = Invoke-Action { Invoke-RemoveAction } }
    }
  } elseif (-not (Test-Path -LiteralPath $Current)) {
    $exitCode = Invoke-Action { Invoke-InstallAction }
  } else {
    $exitCode = [int](@(Show-Menu)[-1])
  }
} catch {
  Write-Host ''
  Say "ERRO inesperado: $($_.Exception.Message)" 'Red'
  $exitCode = 1
} finally {
  try { if (Test-Path -LiteralPath $Work) { Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue } } catch {}
  try { if ($script:LockStream) { $script:LockStream.Dispose() } } catch {}
}
if ($script:WantPause -and -not $env:BOG_NOPAUSE) {
  try {
    if (-not [Console]::IsInputRedirected) { Write-Host 'Prima uma tecla para fechar...'; [void][Console]::ReadKey($true) }
  } catch {}
}
exit ([int]$exitCode)
