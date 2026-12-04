# Local tests for scripts/install/install.cmd (Windows PowerShell 5.1).
# Everything runs against a temp LOCALAPPDATA with BOG_TEST=1 and local fixture "releases"; nothing
# touches the real install, the network or the real Chrome profiles. Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/install/test-install.ps1
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$SourceCmd = Join-Path $here 'install.cmd'
$T = Join-Path ([IO.Path]::GetTempPath()) ('bog-install-test-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $T | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
$script:Fail = 0; $script:Pass = 0
$ExtId = 'eebpgbhafbgfielomiflmmogplbdoaeg'

function Check([string]$name, [bool]$cond, [string]$detail = '') {
  if ($cond) { $script:Pass++; Write-Host "PASS  $name" -ForegroundColor Green }
  else { $script:Fail++; Write-Host "FAIL  $name  $detail" -ForegroundColor Red }
}
function Sha([string]$p) { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLower() }
function Write-Text([string]$p, [string]$t) { [IO.File]::WriteAllText($p, $t, (New-Object Text.UTF8Encoding $false)) }

# --- fixtures: a tiny extension zip per version
$zips = @{}
function New-FixtureZip([string]$ver) {
  if ($zips.ContainsKey($ver)) { return $zips[$ver] }
  $d = Join-Path $T "src-$ver"; New-Item -ItemType Directory -Path "$d\sub" -Force | Out-Null
  Write-Text "$d\manifest.json" ('{"manifest_version":3,"name":"BOG Helper","version":"' + $ver + '","key":"KEY"}')
  Write-Text "$d\background.js" "console.log('bg $ver');"
  Write-Text "$d\sub\a.js" "// a $ver"
  $z = Join-Path $T "magento-helper-wxt-$ver-chrome.zip"
  [IO.Compression.ZipFile]::CreateFromDirectory($d, $z)
  $zips[$ver] = $z
  return $z
}
function New-ReleasesJson([string]$file, [string[]]$vers, $opts = @{}) {
  $list = @()
  foreach ($v in $vers) {
    $z = New-FixtureZip $v
    $digest = 'sha256:' + (Sha $z)
    if ($opts.BadDigest -eq $v) { $digest = 'sha256:' + ('0' * 64) }
    $assets = @(@{ name = "magento-helper-wxt-$v-chrome.zip"; digest = $digest; browser_download_url = $z })
    if ($opts.CmdAsset -and $v -eq $vers[0]) { $assets += @{ name = 'install.cmd'; digest = 'sha256:' + $opts.CmdDigest; browser_download_url = $opts.CmdAsset } }
    $list += @{ tag_name = "v$v"; draft = $false; prerelease = $false; assets = $assets }
  }
  $list += @{ tag_name = 'v9.9.9'; draft = $true; prerelease = $false; assets = @() }
  $list += @{ tag_name = 'v9.9.8'; draft = $false; prerelease = $true; assets = @() }
  $list += @{ tag_name = 'v0.0.1'; draft = $false; prerelease = $false; assets = @() }   # no zip asset
  Write-Text $file (ConvertTo-Json -InputObject @($list) -Depth 8)
}

# --- harness: each scenario gets its own LOCALAPPDATA and a copy of the tool in a tricky folder
$script:n = 0
function New-Env {
  $script:n++
  $e = @{}
  $e.Dir = Join-Path $T "env$($script:n)"
  $e.Lad = Join-Path $e.Dir 'lad'
  $e.Root = Join-Path $e.Lad 'BOG-Helper'
  $e.Tool = Join-Path $e.Dir "O'Brien dir\install.cmd"
  New-Item -ItemType Directory -Force -Path $e.Lad, (Split-Path $e.Tool) | Out-Null
  Copy-Item $SourceCmd $e.Tool
  $e.Rel = Join-Path $e.Dir 'releases.json'
  $e.Chrome = Join-Path $e.Dir 'chrome-ud'
  return $e
}
function Run($e, [string]$toolArgs = '', [string]$stdin = $null, [string]$releases = $null) {
  $env:LOCALAPPDATA = $e.Lad
  $env:BOG_TEST = '1'; $env:BOG_NOPAUSE = '1'; $env:BOG_NO_CLIP = '1'
  $env:BOG_RELEASES_JSON = $(if ($releases) { $releases } else { $e.Rel })
  $env:BOG_CHROME_USERDATA = $e.Chrome
  $out = Join-Path $e.Dir 'out.txt'
  $line = "`"$($e.Tool)`" $toolArgs"
  if ($stdin -ne $null) {
    $inf = Join-Path $e.Dir 'in.txt'; Write-Text $inf $stdin
    cmd /c "$line < `"$inf`" > `"$out`" 2>&1"
  } else { cmd /c "$line > `"$out`" 2>&1 < nul" }
  return @{ Code = $LASTEXITCODE; Out = [IO.File]::ReadAllText($out, [Text.Encoding]::UTF8) }
}
function CurVer($e) { $m = Join-Path $e.Root 'current\manifest.json'; if (Test-Path $m) { (Get-Content -Raw $m | ConvertFrom-Json).version } else { $null } }
function Stored($e) { $v = Join-Path $e.Root 'versions'; if (Test-Path $v) { @(Get-ChildItem $v -Directory | Where-Object { $_.Name -match '^\d' } | ForEach-Object Name | Sort-Object) } else { @() } }

try {
  # parser + encoding
  $txt = [IO.File]::ReadAllText($SourceCmd, [Text.Encoding]::UTF8)
  $tok = $null; $err = $null
  [void][Management.Automation.Language.Parser]::ParseInput($txt.Substring($txt.IndexOf('#>') + 2), [ref]$tok, [ref]$err)
  Check 'PowerShell parser: 0 errors' ($err.Count -eq 0) ($err | ForEach-Object Message | Out-String)
  $bytes = [IO.File]::ReadAllBytes($SourceCmd)
  $lf = ([regex]::Matches($txt, "(?<!\r)\n")).Count
  Check 'file is CRLF, no BOM' ($lf -eq 0 -and -not ($bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB)) "bareLF=$lf"
  Check 'batch ends on the PowerShell line (exit /b)' ($txt -match '(?m)^powershell\.exe .* & exit /b !errorlevel!\r?$')

  # 1 unknown argument / bad action: nothing created
  $e = New-Env; $r = Run $e '--bogus'
  Check 'unknown argument fails, nothing created' ($r.Code -eq 1 -and $r.Out -match 'Argumento desconhecido' -and -not (Test-Path $e.Root))
  $r = Run $e '-Action Nope'; Check 'unknown action fails' ($r.Code -eq 1 -and -not (Test-Path $e.Root))

  # 2 first install: no menu, straight install of the latest
  $e = New-Env; New-ReleasesJson $e.Rel @('0.2.1', '0.2.0')
  $r = Run $e
  Check 'first install: exit 0, 0.2.1 installed, no menu' ($r.Code -eq 0 -and (CurVer $e) -eq '0.2.1' -and $r.Out -notmatch 'Escolha um número' -and $r.Out -match 'PRIMEIRA INSTALAÇÃO') $r.Out
  Check 'first install: tool copy, version record, log' ((Test-Path "$($e.Root)\BOG-Helper.cmd") -and (Test-Path "$($e.Root)\versions\0.2.1.json") -and (Test-Path "$($e.Root)\logs\bog-helper.log"))
  Check 'first install: draft, prerelease and zip-less releases ignored' ($r.Out -notmatch '9\.9')

  # 3 update (+ prune: keep 3 newest + current)
  New-ReleasesJson $e.Rel @('0.2.2', '0.2.1', '0.2.0')
  $r = Run $e '-Action Install'
  Check 'update: 0.2.2 installed, 0.2.1 kept' ($r.Code -eq 0 -and (CurVer $e) -eq '0.2.2' -and (Stored $e) -contains '0.2.1' -and $r.Out -notmatch 'PRIMEIRA')
  Check 'update: no leftovers' (-not (Get-ChildItem $e.Root -Force -Directory | Where-Object { $_.Name -like '.old-*' -or $_.Name -like 'stage-*' }))

  # 4 no downgrade
  New-ReleasesJson $e.Rel @('0.2.1', '0.2.0')
  $r = Run $e '-Action Install'
  Check 'no downgrade: says so and keeps 0.2.2' ($r.Code -eq 0 -and (CurVer $e) -eq '0.2.2' -and $r.Out -match 'mais recente do que')
  New-ReleasesJson $e.Rel @('0.2.2', '0.2.1', '0.2.0')
  $r = Run $e '-Action Install'
  Check 'equal version: "Nada a fazer"' ($r.Code -eq 0 -and $r.Out -match 'Nada a fazer')

  # 5 rollback: local (offline) and "GitHub" fixture version
  $r = Run $e '-Action Rollback -Version 0.2.1 -Yes' $null 'offline'
  Check 'rollback to a local version works offline' ($r.Code -eq 0 -and (CurVer $e) -eq '0.2.1' -and $r.Out -match 'cópia guardada') $r.Out
  $r = Run $e '-Action Rollback -Version 0.2.0 -Yes'
  Check 'rollback to a fixture GitHub version (not stored)' ($r.Code -eq 0 -and (CurVer $e) -eq '0.2.0') $r.Out
  $r = Run $e '-Action Rollback -Version 0.2.2' $null
  Check 'forward rollback needs no confirmation' ($r.Code -eq 0 -and (CurVer $e) -eq '0.2.2')
  $r = Run $e '-Action Rollback -Version 0.1.0 -Yes' $null 'offline'
  Check 'rollback to an unknown version fails cleanly' ($r.Code -eq 1 -and (CurVer $e) -eq '0.2.2' -and $r.Out -match 'Nada foi alterado')
  $r = Run $e '-Action Rollback' $null
  Check 'Rollback without -Version fails' ($r.Code -eq 1)

  # 6 prune: 5 releases installed in order, only 3 newest + current stay
  $e2 = New-Env; New-ReleasesJson $e2.Rel @('0.3.0'); [void](Run $e2)
  foreach ($v in @('0.3.1', '0.3.2', '0.3.3', '0.3.4')) { New-ReleasesJson $e2.Rel @($v); [void](Run $e2 '-Action Install') }
  Check 'prune keeps the 3 newest' ((Stored $e2) -join ',' -eq '0.3.2,0.3.3,0.3.4') ((Stored $e2) -join ',')

  # 7 check: clean and dirty states
  $r = Run $e '-Action Check'
  Check 'check clean: exit 0, "Tudo em ordem"' ($r.Code -eq 0 -and $r.Out -match 'Tudo em ordem' -and $r.Out -match 'Todos os ficheiros conferem')
  $cur = Join-Path $e.Root 'current'
  Remove-Item "$cur\background.js"; Add-Content "$cur\sub\a.js" 'tamper'; Write-Text "$cur\extra.txt" 'x'
  $r = Run $e '-Action Check'
  Check 'check dirty: exit 3 lists missing, modified, extra' ($r.Code -eq 3 -and $r.Out -match 'em falta: background.js' -and $r.Out -match 'alterado: sub/a.js' -and $r.Out -match 'a mais: extra.txt') $r.Out

  # 8 repair: deleted + modified file
  $r = Run $e '-Action Repair -Yes'
  Check 'repair fixes deleted, modified and extra files' ($r.Code -eq 0 -and (Test-Path "$cur\background.js") -and -not (Test-Path "$cur\extra.txt") -and ((Run $e '-Action Check').Code -eq 0)) $r.Out
  Remove-Item "$cur\sub\a.js"; $r = Run $e '-Action Repair' $null; # without -Yes and no stdin: cancelled
  Check 'repair asks first (no -Yes: cancelled, nothing changed)' ($r.Code -eq 0 -and $r.Out -match 'Cancelado' -and -not (Test-Path "$cur\sub\a.js"))
  $r = Run $e '-Action Repair -Yes'; Check 'repair of a deleted file' ($r.Code -eq 0 -and (Test-Path "$cur\sub\a.js"))
  # repair when the local copy is damaged: redownload the same tag
  Add-Content "$($e.Root)\versions\0.2.2\sub\a.js" 'bad'; Remove-Item "$cur\background.js"
  $r = Run $e '-Action Repair -Yes'
  Check 'repair redownloads when the stored copy is damaged' ($r.Code -eq 0 -and $r.Out -match 'descarregar' -and (Test-Path "$cur\background.js") -and (Test-Path "$($e.Root)\versions\0.2.2\background.js")) $r.Out

  # 9 interrupted swap
  $e3 = New-Env; New-ReleasesJson $e3.Rel @('0.2.1'); [void](Run $e3)
  Move-Item "$($e3.Root)\current" "$($e3.Root)\.old-aaaa"
  $r = Run $e3 '-Action Install'
  Check 'interrupted swap: single valid .old-* put back' ($r.Code -eq 0 -and (CurVer $e3) -eq '0.2.1' -and -not (Test-Path "$($e3.Root)\.old-aaaa") -and $r.Out -match 'interrompida')
  Move-Item "$($e3.Root)\current" "$($e3.Root)\.old-aaaa"; Copy-Item "$($e3.Root)\.old-aaaa" "$($e3.Root)\.old-bbbb" -Recurse
  $r = Run $e3 '-Action Install'
  Check 'several .old-*: ATENÇÃO, nothing deleted' ($r.Code -eq 1 -and $r.Out -match 'ATENÇÃO' -and (Test-Path "$($e3.Root)\.old-aaaa") -and (Test-Path "$($e3.Root)\.old-bbbb") -and -not (Test-Path "$($e3.Root)\current"))
  Remove-Item "$($e3.Root)\.old-bbbb" -Recurse; Add-Content "$($e3.Root)\.old-aaaa\manifest.json" 'garbage'
  $r = Run $e3 '-Action Install'; Check 'invalid .old-*: ATENÇÃO' ($r.Code -eq 1 -and $r.Out -match 'ATENÇÃO')
  $e3b = New-Env; New-ReleasesJson $e3b.Rel @('0.2.1'); [void](Run $e3b); New-Item -ItemType Directory "$($e3b.Root)\swap.tmp" | Out-Null
  $r = Run $e3b '-Action Install'; Check 'legacy swap.tmp leftover: ATENÇÃO, not deleted' ($r.Code -eq 1 -and $r.Out -match 'ATENÇÃO' -and (Test-Path "$($e3b.Root)\swap.tmp"))

  # 10 two instances: second says already running
  $e4 = New-Env; New-ReleasesJson $e4.Rel @('0.2.1'); [void](Run $e4)
  $holder = Start-Process powershell -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-Command', "`$f=[IO.File]::Open('$($e4.Root)\bog-helper.lock','OpenOrCreate','ReadWrite','None'); Start-Sleep 25"
  Start-Sleep -Seconds 2
  $r = Run $e4 '-Action Check'
  Check 'lock: second instance says "já está em execução"' ($r.Code -eq 1 -and $r.Out -match 'já está em execução') $r.Out
  Stop-Process -Id $holder.Id -Force; Start-Sleep -Milliseconds 500
  $r = Run $e4 '-Action Check'; Check 'lock released after the first instance ends' ($r.Code -eq 0)

  # 11 migration from the old current + previous layout
  $e5 = New-Env; New-Item -ItemType Directory -Force "$($e5.Root)\current", "$($e5.Root)\previous" | Out-Null
  foreach ($p in @(@('current', '0.2.1'), @('previous', '0.2.0'))) {
    [void](New-FixtureZip $p[1])
    Copy-Item (Join-Path $T "src-$($p[1])\*") (Join-Path $e5.Root $p[0]) -Recurse
  }
  New-ReleasesJson $e5.Rel @('0.2.1', '0.2.0')
  $r = Run $e5 '-Action Check'
  Check 'check changes nothing: no migration, no tool copy, no new files' ($r.Code -eq 3 -and (Test-Path "$($e5.Root)\previous") -and (Stored $e5).Count -eq 0 -and -not (Test-Path "$($e5.Root)\BOG-Helper.cmd") -and $r.Out -match 'ainda por migrar')
  $r = Run $e5 '-Action Install'
  $r = Run $e5 '-Action Check'
  Check 'migration (on another action): previous moved into versions, current registered' ($r.Code -eq 0 -and (Stored $e5) -join ',' -eq '0.2.0,0.2.1' -and -not (Test-Path "$($e5.Root)\previous")) "$($r.Out)"
  Check 'wording: "Dados da versão" in check output' ($r.Out -match 'Dados da versão 0\.2\.1 encontrados')
  $e5b = New-Env; $r = Run $e5b '-Action Check'
  Check 'check on a machine without BOG Helper creates nothing' ($r.Code -eq 3 -and -not (Test-Path $e5b.Root))
  $r = Run $e5 '-Action Rollback -Version 0.2.0 -Yes' $null 'offline'
  Check 'migrated previous can be rolled back to' ($r.Code -eq 0 -and (CurVer $e5) -eq '0.2.0')

  # 12 remove
  $r = Run $e5 '-Action Remove -Yes'
  Check 'remove: current and versions gone, logs kept' ($r.Code -eq 0 -and -not (Test-Path "$($e5.Root)\current") -and -not (Test-Path "$($e5.Root)\versions") -and (Test-Path "$($e5.Root)\logs\bog-helper.log") -and ($r.Out -match 'Remover \(Remove\)' -or $r.Out -match 'já não está carregado'))
  # remove refuses junctions
  $e6 = New-Env; New-ReleasesJson $e6.Rel @('0.2.1'); [void](Run $e6)
  $outside = Join-Path $e6.Dir 'outside'; New-Item -ItemType Directory $outside | Out-Null; Write-Text "$outside\keep.txt" 'keep'
  cmd /c "mklink /J `"$($e6.Root)\versions\junction`" `"$outside`"" | Out-Null
  $r = Run $e6 '-Action Remove -Yes'
  Check 'remove refuses a junction: nothing deleted anywhere, outside files untouched' ($r.Code -eq 1 -and $r.Out -match 'Recusado' -and (Test-Path "$outside\keep.txt") -and (Test-Path "$($e6.Root)\current\manifest.json") -and (Test-Path "$($e6.Root)\versions\0.2.1") -and (Test-Path "$($e6.Root)\state.json") -and $r.Out -match 'Nada foi alterado') $r.Out
  cmd /c "rmdir `"$($e6.Root)\versions\junction`"" | Out-Null
  Check 'junction removal left the target alone' (Test-Path "$outside\keep.txt")
  $r = Run $e6 '-Action Remove -Yes'
  Check 'remove works once the junction is gone' ($r.Code -eq 0 -and -not (Test-Path "$($e6.Root)\current"))
  # a junction in the middle of the path (versions itself) is refused too
  $e6b = New-Env; New-ReleasesJson $e6b.Rel @('0.2.1'); [void](Run $e6b)
  $out2 = Join-Path $e6b.Dir 'outside2'; New-Item -ItemType Directory "$out2\0.9.9" -Force | Out-Null; Write-Text "$out2\0.9.9\keep.txt" 'keep'
  cmd /c "rmdir /s /q `"$($e6b.Root)\versions`"" | Out-Null; cmd /c "mklink /J `"$($e6b.Root)\versions`" `"$out2`"" | Out-Null
  $r = Run $e6b '-Action Remove -Yes'
  Check 'remove refuses when a top-level folder is a junction' ($r.Code -eq 1 -and (Test-Path "$out2\0.9.9\keep.txt") -and (Test-Path "$($e6b.Root)\current\manifest.json")) $r.Out

  # 13 self-update and self-placement
  $e7 = New-Env; New-ReleasesJson $e7.Rel @('0.2.1')
  $newTool = Join-Path $e7.Dir 'asset-install.cmd'
  $c = [IO.File]::ReadAllText($SourceCmd, [Text.Encoding]::UTF8).Replace('# BOG-TOOL-VERSION: 1.0.0', '# BOG-TOOL-VERSION: 1.0.1')
  [IO.File]::WriteAllText($newTool, $c, (New-Object Text.UTF8Encoding $false))
  New-ReleasesJson $e7.Rel @('0.2.1') @{ CmdAsset = $newTool; CmdDigest = (Sha $newTool) }
  $r = Run $e7
  Check 'self-placement + self-update: placed copy replaced by the verified asset' ($r.Code -eq 0 -and (Sha "$($e7.Root)\BOG-Helper.cmd") -eq (Sha $newTool)) $r.Out
  Check 'self-update leaves no temp files' (-not (Get-ChildItem $e7.Root -Filter 'BOG-Helper.cmd.new-*'))
  $placed = Sha "$($e7.Root)\BOG-Helper.cmd"
  $r = Run $e7 '-Action Check'   # older tool run again must not downgrade the placed copy
  Check 'an older tool does not overwrite a newer placed copy' ((Sha "$($e7.Root)\BOG-Helper.cmd") -eq $placed)
  $e8 = New-Env; New-ReleasesJson $e8.Rel @('0.2.1') @{ CmdAsset = $newTool; CmdDigest = ('0' * 64) }
  $r = Run $e8; Check 'self-update with a wrong digest is ignored' ($r.Code -eq 0 -and (Sha "$($e8.Root)\BOG-Helper.cmd") -eq (Sha $e8.Tool))
  # the batch ends right after PowerShell: replacing the running file mid-run must not break the exit code
  Check 'running tool survived its own replacement (exit code intact)' ($r.Code -eq 0)

  # 14 bad checksum, offline, rate limit
  $e9 = New-Env; New-ReleasesJson $e9.Rel @('0.2.1') @{ BadDigest = '0.2.1' }
  $r = Run $e9
  Check 'bad checksum: aborts, nothing installed' ($r.Code -eq 1 -and $r.Out -match 'SHA-256 falhou' -and -not (Test-Path "$($e9.Root)\current") -and -not (Get-ChildItem $e9.Root -Directory -Force | Where-Object { $_.Name -like 'stage-*' }))
  $r = Run $e9 '' $null 'offline'; Check 'offline message' ($r.Code -eq 1 -and $r.Out -match 'Sem ligação')
  $r = Run $e9 '' $null 'ratelimit'; Check 'rate limit message' ($r.Code -eq 1 -and $r.Out -match 'Limite de pedidos')
  $empty = Join-Path $e9.Dir 'empty.json'; Write-Text $empty '[]'
  $r = Run $e9 '' $null $empty; Check 'no release message' ($r.Code -eq 1 -and $r.Out -match 'Ainda não existe nenhuma versão')

  # 15 plain mode (redirected input and output): numbered menu
  $r = Run $e '' "2`n`n0`n"
  Check 'plain menu: numbered items, check runs, exits' ($r.Code -eq 0 -and $r.Out -match '1  Instalar ou atualizar' -and $r.Out -match '7  Sair' -and $r.Out -match 'Verificação da instalação' -and $r.Out -match 'Versão instalada: 0\.2\.2' -and $r.Out -notmatch "\x1b\[")
  $r = Run $e '' "7`n"; Check 'plain menu: option 7 (Sair) exits 0' ($r.Code -eq 0)
  $r = Run $e '' "1`n`n7`n"; Check 'plain menu: install item reports up to date' ($r.Code -eq 0 -and $r.Out -match 'Nada a fazer')
  $r = Run $e '' "4`n2`n`n7`n"
  Check 'plain menu: rollback list shows (instalada)/(guardada)' ($r.Out -match '\(instalada\)' -and $r.Out -match '\(guardada\)') $r.Out
  New-ReleasesJson $e.Rel @('0.3.9', '0.2.2')
  $r = Run $e '' "7`n"; Check 'menu header shows installed and latest versions, update flagged' ($r.Out -match 'Última versão no GitHub: 0\.3\.9' -and $r.Out -match 'há atualização')
  $r = Run $e '' "7`n" 'offline'; Check 'menu header offline: "sem ligação"' ($r.Out -match 'sem ligação')

  # 16 Chrome profile read (fake User Data)
  $e10 = New-Env; New-ReleasesJson $e10.Rel @('0.2.1'); [void](Run $e10)
  $cur10 = Join-Path $e10.Root 'current'
  New-Item -ItemType Directory -Force "$($e10.Chrome)\Default", "$($e10.Chrome)\Profile 1", "$($e10.Chrome)\Profile 2", "$($e10.Chrome)\Profile 7", "$($e10.Dir)\elsewhere\BOG-Helper\current", "$($e10.Dir)\oldbuild\BOG-Helper\old" | Out-Null
  foreach ($d in @("$($e10.Dir)\elsewhere\BOG-Helper\current", "$($e10.Dir)\oldbuild\BOG-Helper\old")) { Write-Text "$d\manifest.json" '{"manifest_version":3,"name":"BOG Helper","version":"0.1.0"}' }
  $prefs = @{ extensions = @{ settings = [ordered]@{
        $ExtId = @{ path = $cur10; location = 4; manifest = @{ name = 'BOG Helper' } }
        'oldoldoldoldoldoldoldoldoldoldol' = @{ path = "$($e10.Dir)\oldbuild\BOG-Helper\old"; location = 4; manifest = @{ name = 'BOG Helper' } }
        'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' = @{ path = 'C:\Secret\OtherExt'; location = 4; manifest = @{ name = 'SecretOtherExtension' } }
      } } }
  Write-Text "$($e10.Chrome)\Default\Preferences" (ConvertTo-Json $prefs -Depth 8)
  $sec = @{ extensions = @{ settings = @{ $ExtId = @{ path = "$($e10.Dir)\elsewhere\BOG-Helper\current"; location = 4; manifest = @{ name = 'BOG Helper' } } } } }
  Write-Text "$($e10.Chrome)\Profile 1\Secure Preferences" (ConvertTo-Json $sec -Depth 8)
  Write-Text "$($e10.Chrome)\Profile 2\Preferences" '{"extensions":{"settings":{}}}'
  # a stale record as on the real PC: old ID, Secure Preferences only, no name, path missing
  Write-Text "$($e10.Chrome)\Profile 7\Secure Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{ 'staleoldstaleoldstaleoldstaleol' = @{ path = "$($e10.Dir)\gone\bog-studio\.output\chrome-mv3"; location = 4 } } } } -Depth 8)
  # hold the file open with shared access as Chrome would
  $hold = [IO.File]::Open("$($e10.Chrome)\Default\Preferences", 'Open', 'Read', 'ReadWrite')
  $r = Run $e10 '-Action Check'
  $hold.Dispose()
  Check 'chrome scan: profile loading our ID reported with its path' ($r.Out -match "Perfil 'Default' carrega o BOG Helper de: .*current")
  Check 'chrome scan: other path in another profile flagged' ($r.Out -match "Perfil 'Profile 1' carrega a extensão de outra pasta" -or $r.Out -match "Profile 1.*elsewhere")
  Check 'chrome scan: old BOG Helper with another ID flagged' ($r.Out -match 'oldoldoldold' -and $r.Code -eq 3)
  Check 'chrome scan: stale Secure Preferences record with a missing path is ignored' ($r.Out -notmatch 'staleold' -and $r.Out -notmatch 'Profile 7' -and ((Get-Content -Raw "$($e10.Root)\logs\bog-helper.log") -match 'obsoletos do Chrome ignorados: [1-9]'))
  Check 'chrome scan: nothing about other extensions printed or logged' ($r.Out -notmatch 'Secret' -and ((Get-Content -Raw "$($e10.Root)\logs\bog-helper.log") -notmatch 'Secret'))
  $r = Run $e10 '' "0`n"; Check 'menu warns about the old install' ($r.Out -match 'AVISO: Há uma instalação antiga')

  # 24 chrome rule: a real entry vs stale ones; Secure-Preferences-only needs a name/manifest and an existing path
  $e19 = New-Env; New-ReleasesJson $e19.Rel @('0.2.1'); [void](Run $e19)
  New-Item -ItemType Directory -Force "$($e19.Chrome)\Profile 7", "$($e19.Chrome)\Profile 8", "$($e19.Chrome)\Profile 9" | Out-Null
  $c19 = "$($e19.Root)\current"
  Write-Text "$($e19.Chrome)\Profile 7\Secure Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{ $ExtId = @{ path = "$($e19.Dir)\gone"; location = 4 } } } } -Depth 8)
  Write-Text "$($e19.Chrome)\Profile 8\Secure Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{ $ExtId = @{ path = $c19; location = 4 } } } } -Depth 8)
  Write-Text "$($e19.Chrome)\Profile 9\Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{ $ExtId = @{ path = $c19; location = 4; manifest = @{ name = 'BOG Helper' } } } } } -Depth 8)
  $r = Run $e19 '-Action Check'
  Check 'chrome: stale (missing path) entry of our own ID ignored; real ones (Secure-only or Preferences) reported' ($r.Out -notmatch "Profile 7" -and $r.Out -match "Perfil 'Profile 9' carrega" -and $r.Out -match "Perfil 'Profile 8' carrega")
  Remove-Item "$($e19.Chrome)\Profile 8\Secure Preferences", "$($e19.Chrome)\Profile 9\Preferences" -Force
  $r = Run $e19 '' "0`n"
  Check 'menu header: no warning when only a stale record exists' ($r.Out -notmatch 'AVISO')
  # remove: names the profile that really loads it, otherwise says it is not loaded
  New-Item -ItemType Directory -Force "$($e19.Chrome)\Profile 3" | Out-Null
  Write-Text "$($e19.Chrome)\Profile 3\Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{ $ExtId = @{ path = $c19; location = 4; manifest = @{ name = 'BOG Helper' } } } } } -Depth 8)
  $r = Run $e19 '-Action Remove -Yes'
  Check 'remove names the profile that loads the extension' ($r.Code -eq 0 -and $r.Out -match 'Falta remover a extensão no Chrome \(perfil: Profile 3\)')
  $r = Run $e19 '-Action Remove -Yes'
  Check 'second remove: not installed, nothing changed, no "removido"' ($r.Code -eq 0 -and $r.Out -match 'não está instalado neste computador\. Nada foi alterado' -and $r.Out -notmatch 'removido deste computador' -and -not (Test-Path "$($e19.Root)\BOG-Helper.cmd"))
  $e20 = New-Env; New-ReleasesJson $e20.Rel @('0.2.1'); [void](Run $e20)
  New-Item -ItemType Directory -Force "$($e20.Chrome)\Profile 7" | Out-Null
  Write-Text "$($e20.Chrome)\Profile 7\Secure Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{ 'staleoldstaleoldstaleoldstaleol' = @{ path = "$($e20.Dir)\gone"; location = 4 } } } } -Depth 8)
  $r = Run $e20 '-Action Remove -Yes'
  Check 'remove with no profile loading it: says it is no longer loaded, no "Falta remover"' ($r.Code -eq 0 -and $r.Out -match 'já não está carregado em nenhum perfil' -and $r.Out -notmatch 'Falta remover')

  # 24b real Chrome format: unpacked entries only in Secure Preferences, no manifest or name
  $e22 = New-Env; New-ReleasesJson $e22.Rel @('0.2.1'); [void](Run $e22)
  $c22 = "$($e22.Root)\current"
  New-Item -ItemType Directory -Force "$($e22.Chrome)\Profile 11", "$($e22.Chrome)\Profile 12", "$($e22.Chrome)\Profile 13", "$($e22.Dir)\oldbuild\random\old", "$($e22.Dir)\other\ext" | Out-Null
  Write-Text "$($e22.Dir)\oldbuild\random\old\manifest.json" '{"manifest_version":3,"name":"BOG Helper","version":"0.1.0"}'
  Write-Text "$($e22.Dir)\other\ext\manifest.json" '{"manifest_version":3,"name":"SecretOtherExtension","version":"1.0"}'
  Write-Text "$($e22.Chrome)\Profile 11\Secure Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{ $ExtId = @{ path = $c22; location = 4 } } } } -Depth 8)
  Write-Text "$($e22.Chrome)\Profile 12\Secure Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{
          'oldnameoldnameoldnameoldnameoldn' = @{ path = "$($e22.Dir)\oldbuild\random\old"; location = 4 }
          'otherotherotherotherotherotherot' = @{ path = "$($e22.Dir)\other\ext"; location = 4 } } } } -Depth 8)
  Write-Text "$($e22.Chrome)\Profile 13\Secure Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{ $ExtId = @{ path = $c22; location = 4; disable_reasons = @(1); state = 0 } } } } -Depth 8)
  $r = Run $e22 '-Action Check'
  Check 'chrome: Secure-only, name-less entry with an existing path and manifest.json is a real install' ($r.Out -match "Perfil 'Profile 11' carrega o BOG Helper de: .*current")
  Check 'chrome: old-ID look-alike found by the name in manifest.json on disk' ($r.Out -match "Perfil 'Profile 12': outra instalação do BOG Helper \(id oldnameold")
  Check 'chrome: unrelated unpacked extension never printed or logged' ($r.Out -notmatch 'Secret|otherother' -and (Get-Content -Raw "$($e22.Root)\logs\bog-helper.log") -notmatch 'Secret|otherother')
  Check 'chrome: disabled entry reported as disabled, not as not loaded' ($r.Out -match "Perfil 'Profile 13' tem o BOG Helper instalado mas desativado" -and $r.Out -match 'está desativado no perfil')
  Remove-Item "$($e22.Dir)\oldbuild\random\old\manifest.json" -Force
  $r = Run $e22 '-Action Check'
  Check 'chrome: same entry with its manifest.json missing is not reported' ($r.Out -notmatch 'Profile 12')
  Remove-Item "$($e22.Chrome)\Profile 13" -Recurse -Force
  $r = Run $e22 '-Action Remove -Yes'
  Check 'remove names Profile 11 for a Secure-only entry' ($r.Code -eq 0 -and $r.Out -match 'Falta remover a extensão no Chrome \(perfil: Profile 11\)' -and $r.Out -notmatch 'já não está carregado')
  $e23 = New-Env; New-ReleasesJson $e23.Rel @('0.2.1'); [void](Run $e23); [void](Run $e23 '-Action Remove -Yes')
  $empty23 = Join-Path $e23.Dir 'empty.json'; Write-Text $empty23 '[]'
  $r = Run $e23 '-Action Install' $null $empty23
  Check 'error footer without an installation says just "Nada foi alterado."' ($r.Code -eq 1 -and $r.Out -match 'Nada foi alterado\.' -and $r.Out -notmatch 'instalação existente')

  # 25 GitHub answers with zero usable releases: "nenhuma versão publicada", not "sem ligação"
  $e21 = New-Env; New-ReleasesJson $e21.Rel @('0.2.1'); [void](Run $e21)
  $empty21 = Join-Path $e21.Dir 'empty.json'; Write-Text $empty21 '[]'
  $r = Run $e21 '' "0`n" $empty21
  Check 'empty release list: header says "nenhuma versão publicada", not "sem ligação"' ($r.Out -match 'Última versão no GitHub: nenhuma versão publicada' -and $r.Out -notmatch 'sem ligação')
  Check 'empty release list: logged with the same wording' ((Get-Content -Raw "$($e21.Root)\logs\bog-helper.log") -match 'erro=none \(nenhuma versão publicada\)')
  $r = Run $e21 '-Action Install' $null $empty21
  Check 'empty release list: install path says no version published' ($r.Code -eq 1 -and $r.Out -match 'Ainda não existe nenhuma versão publicada' -and $r.Out -notmatch 'Sem ligação')

  # 17 test-only inputs need BOG_TEST=1
  $e11 = New-Env; $z = New-FixtureZip '0.2.1'; "$(Sha $z)  x" | Set-Content "$($e11.Dir)\z.sha256" -Encoding ascii
  $r = Run $e11 "-ZipPath `"$z`" -ShaPath `"$($e11.Dir)\z.sha256`""
  Check 'test mode: -ZipPath/-ShaPath install a local zip' ($r.Code -eq 0 -and (CurVer $e11) -eq '0.2.1')
  $env:BOG_TEST = '0'; $env:LOCALAPPDATA = $e11.Lad
  cmd /c "`"$($e11.Tool)`" -ZipPath `"$z`" > `"$($e11.Dir)\o.txt`" 2>&1 < nul"
  Check '-ZipPath is rejected without BOG_TEST=1' ($LASTEXITCODE -eq 1 -and ([IO.File]::ReadAllText("$($e11.Dir)\o.txt") -match 'modo de teste'))

  # 19 a failed first rename must leave current untouched (a process holds a handle inside it)
  $e13 = New-Env; New-ReleasesJson $e13.Rel @('0.2.1'); [void](Run $e13)
  New-ReleasesJson $e13.Rel @('0.2.2', '0.2.1')
  $cur13 = Join-Path $e13.Root 'current'
  $holder = Start-Process powershell -PassThru -WindowStyle Hidden -WorkingDirectory "$cur13\sub" -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 40'
  Start-Sleep -Seconds 2
  $r = Run $e13 '-Action Install'
  $left = @(Get-ChildItem $e13.Root -Directory -Force | Where-Object { $_.Name -like '.old-*' -or $_.Name -like 'stage-*' })
  Check 'locked current: install fails, current survives intact, "Nada foi alterado"' ($r.Code -eq 1 -and (CurVer $e13) -eq '0.2.1' -and (Test-Path "$cur13\sub\a.js") -and (Test-Path "$cur13\background.js") -and $r.Out -match 'Nada foi alterado' -and $r.Out -match 'em uso' -and $r.Out -notmatch 'incompleta') $r.Out
  Check 'locked current: no leftovers' ($left.Count -eq 0) ($left.Name -join ',')
  Check 'locked current: check still clean' ((Run $e13 '-Action Check').Code -eq 0)
  Stop-Process -Id $holder.Id -Force; Start-Sleep -Milliseconds 800
  $r = Run $e13 '-Action Install'
  Check 'after the lock is gone the update works' ($r.Code -eq 0 -and (CurVer $e13) -eq '0.2.2')

  # 20 repair: Chrome-only issues need no swap; with current missing restore the LAST installed, not the highest
  $e10b = New-Env; New-ReleasesJson $e10b.Rel @('0.2.1'); [void](Run $e10b)
  New-Item -ItemType Directory -Force "$($e10b.Chrome)\Default", "$($e10b.Dir)\oldbuild\BOG-Helper\old" | Out-Null
  Write-Text "$($e10b.Chrome)\Default\Preferences" (ConvertTo-Json @{ extensions = @{ settings = @{ 'oldoldoldoldoldoldoldoldoldoldol' = @{ path = "$($e10b.Dir)\oldbuild\BOG-Helper\old"; location = 4; manifest = @{ name = 'BOG Helper' } } } } } -Depth 8)
  Write-Text "$($e10b.Dir)\oldbuild\BOG-Helper\old\manifest.json" '{"manifest_version":3,"name":"BOG Helper","version":"0.1.0"}'
  $stamp = (Get-Item "$($e10b.Root)\current\manifest.json").LastWriteTimeUtc
  $r = Run $e10b '-Action Repair -Yes'
  Check 'repair with Chrome-only issues: hint, no swap' ($r.Code -eq 0 -and $r.Out -match 'problemas encontrados são no Chrome' -and $r.Out -notmatch 'A repor' -and $r.Out -notmatch 'descarregar' -and (Get-Item "$($e10b.Root)\current\manifest.json").LastWriteTimeUtc -eq $stamp -and -not (Test-Path "$($e10b.Root)\state.json.new")) $r.Out
  $e14 = New-Env; New-ReleasesJson $e14.Rel @('0.2.2', '0.2.1'); [void](Run $e14 '-Action Install')
  [void](Run $e14 '-Action Rollback -Version 0.2.1 -Yes')
  Check 'state record written outside current' ((Get-Content -Raw "$($e14.Root)\state.json" | ConvertFrom-Json).version -eq '0.2.1' -and -not (Test-Path "$($e14.Root)\current\state.json"))
  Remove-Item "$($e14.Root)\current" -Recurse -Force
  $r = Run $e14 '-Action Repair -Yes'
  Check 'repair with current missing restores the last installed (0.2.1), not the highest (0.2.2)' ($r.Code -eq 0 -and (CurVer $e14) -eq '0.2.1') $r.Out

  # 21 a newer placed copy is re-launched with the same arguments
  $e15 = New-Env; New-ReleasesJson $e15.Rel @('0.2.1'); [void](Run $e15)
  $placed15 = "$($e15.Root)\BOG-Helper.cmd"
  $pt = [IO.File]::ReadAllText($placed15, [Text.Encoding]::UTF8).Replace('# BOG-TOOL-VERSION: 1.0.0', '# BOG-TOOL-VERSION: 1.0.9').Replace('$ToolVersion = [version]''1.0.0''', '$ToolVersion = [version]''1.0.9''; Write-Host ''PLACED-COPY-RAN''')
  [IO.File]::WriteAllText($placed15, $pt, (New-Object Text.UTF8Encoding $false))
  $r = Run $e15 '-Action Check'
  Check 'placed newer copy is re-launched: runs once, exit code passed on' ($r.Code -eq 0 -and ([regex]::Matches($r.Out, 'PLACED-COPY-RAN')).Count -eq 1 -and $r.Out -match 'Tudo em ordem') $r.Out
  $r = Run $e15 '-Action Rollback -Version 7.7.7 -Yes' $null 'offline'
  Check 're-launch keeps the arguments and the failure exit code' ($r.Code -eq 1 -and $r.Out -match 'PLACED-COPY-RAN' -and $r.Out -match 'Nada foi alterado')
  $r = Run $e15 "--bogus"
  Check 'argument errors still fail before any re-launch' ($r.Code -eq 1 -and $r.Out -notmatch 'PLACED-COPY-RAN')
  $e16 = New-Env; New-ReleasesJson $e16.Rel @('0.2.1'); $r = Run $e16
  Check 'next-time hint printed after the first install' ($r.Out -match [regex]::Escape('Da próxima vez, abra: %LOCALAPPDATA%\BOG-Helper\BOG-Helper.cmd (Windows + R)'))
  $src = [IO.File]::ReadAllText($SourceCmd, [Text.Encoding]::UTF8)
  Check 'help line has an ASCII fallback; log wording' ($src.Contains("'^ v'") -and $src.Contains('Ficheiro de registo (log)'))

  # 22 broken placed copy with a newer marker is not re-launched; BOG_NO_RELAUNCH=1 skips the re-launch
  $e17 = New-Env; New-ReleasesJson $e17.Rel @('0.2.1'); [void](Run $e17)
  $placed17 = "$($e17.Root)\BOG-Helper.cmd"
  $good = [IO.File]::ReadAllText($placed17, [Text.Encoding]::UTF8).Replace('# BOG-TOOL-VERSION: 1.0.0', '# BOG-TOOL-VERSION: 1.0.9').Replace('$ToolVersion = [version]''1.0.0''', '$ToolVersion = [version]''1.0.9''; Write-Host ''PLACED-COPY-RAN''')
  [IO.File]::WriteAllText($placed17, ($good + "`r`n$broken = (`r`n"), (New-Object Text.UTF8Encoding $false))
  $r = Run $e17 '-Action Check'
  Check 'broken newer placed copy: warned, not re-launched, running code continues' ($r.Code -eq 0 -and $r.Out -match 'danificada' -and $r.Out -notmatch 'PLACED-COPY-RAN' -and $r.Out -match 'Tudo em ordem') $r.Out
  [IO.File]::WriteAllText($placed17, $good, (New-Object Text.UTF8Encoding $false))
  $r = Run $e17 '-Action Check'
  Check 'same copy, intact: re-launched' ($r.Code -eq 0 -and $r.Out -match 'PLACED-COPY-RAN')
  $env:BOG_NO_RELAUNCH = '1'; $r = Run $e17 '-Action Check'; Remove-Item Env:BOG_NO_RELAUNCH
  Check 'BOG_NO_RELAUNCH=1: no re-launch' ($r.Code -eq 0 -and $r.Out -notmatch 'PLACED-COPY-RAN' -and $r.Out -notmatch 'danificada')

  # 23 remove with a partial failure must not claim nothing changed
  $e18 = New-Env; New-ReleasesJson $e18.Rel @('0.2.1'); [void](Run $e18)
  $fh = [IO.File]::Open("$($e18.Root)\current\background.js", 'Open', 'Read', 'None')
  $r = Run $e18 '-Action Remove -Yes'
  $fh.Dispose()
  Check 'remove with a locked file: partial failure says the install may be incomplete' ($r.Code -eq 1 -and $r.Out -match 'incompleta' -and $r.Out -notmatch 'Nada foi alterado') $r.Out

  # 18 real npm zip (if present): key is in the manifest and the tool installs it
  $real = Get-ChildItem (Join-Path $here '..\..\.output') -Filter 'magento-helper-wxt-*-chrome.zip' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($real) {
    $e12 = New-Env; "$(Sha $real.FullName)  $($real.Name)" | Set-Content "$($e12.Dir)\r.sha256" -Encoding ascii
    $r = Run $e12 "-ZipPath `"$($real.FullName)`" -ShaPath `"$($e12.Dir)\r.sha256`""
    $m = Get-Content -Raw "$($e12.Root)\current\manifest.json" | ConvertFrom-Json
    Check 'real npm zip installs and keeps the manifest key' ($r.Code -eq 0 -and $m.key.Length -gt 300 -and ((Run $e12 '-Action Check').Code -eq 0))
  } else { Write-Host 'SKIP  real npm zip (run npm run zip first)' -ForegroundColor Yellow }
}
finally {
  Remove-Item Env:BOG_NO_RELAUNCH, Env:BOG_TEST, Env:BOG_NOPAUSE, Env:BOG_NO_CLIP, Env:BOG_RELEASES_JSON, Env:BOG_CHROME_USERDATA -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $T -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host ''
Write-Host "install tests: $($script:Pass) passed, $($script:Fail) failed"
if ($script:Fail -gt 0) { exit 1 }
exit 0
