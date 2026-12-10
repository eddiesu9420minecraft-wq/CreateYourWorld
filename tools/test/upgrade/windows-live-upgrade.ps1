<#
  LIVE upgrade check on a THROWAWAY Windows runner: the stock, published v0.1.3-alpha installer (no test hooks) is
  installed, then left alone in auto self-update mode against the PUBLIC feed (main/update.json). It must find
  v0.2.0-alpha, download and verify it, and apply it when the window is closed. Isolated data folder.
#>
param([string] $Evidence = "$env:RUNNER_TEMP\live-evidence")
$ErrorActionPreference = "Continue"
$root = Join-Path $env:RUNNER_TEMP "cywlive"; $app = Join-Path $root "app"; $data = Join-Path $root "data"
New-Item -ItemType Directory -Force $root, $data, $Evidence | Out-Null
$checks = @()
function Check($name, $pass, $detail) { $script:checks += [ordered]@{ name = $name; pass = [bool]$pass; detail = "$detail" }; Write-Host ("{0} {1} {2}" -f ($(if ($pass) { "ok  " } else { "FAIL" }), $name, $detail)) }
function Ver($exe) { (& $exe --pikara-version | Out-String).Trim() }
function Json($f) { if (Test-Path $f) { Get-Content $f -Raw | ConvertFrom-Json } else { $null } }

$old = Join-Path $root "old-setup.exe"
gh release download v0.1.3-alpha -R $env:GITHUB_REPOSITORY -p "*windows-x64-setup.exe" -O $old
Check "stock v0.1.3-alpha installer downloaded from the public release" (Test-Path $old) (Get-FileHash $old).Hash
Start-Process $old -ArgumentList "/S", "/D=$app" -Wait
$exe = Join-Path $app "create-your-world.exe"
Check "installed 0.1.3-alpha" ((Ver $exe) -eq "0.1.3-alpha") (Ver $exe)

'{"selfUpdateMode":"auto","appsUpdateMode":"manual","keepPreviousVersions":2}' | Set-Content -Encoding utf8 (Join-Path $data "settings.json")
$env:PIKARA_CYW_DATA_DIR = $data
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $root "wv2"
Remove-Item Env:PIKARA_CYW_TEST_FEED -ErrorAction SilentlyContinue
$t0 = Get-Date
$p = Start-Process $exe -PassThru
do {
  Start-Sleep 3
  $job = (Json (Join-Path $data "downloads.json")).jobs | Where-Object { $_.purpose -eq "self-update" -and $_.tag -eq "0.2.0-alpha" } | Select-Object -Last 1
} until (($job -and $job.state -in @("completed", "failed")) -or ((Get-Date) - $t0).TotalSeconds -gt 600)
$job | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $Evidence "job.json")
Copy-Item (Join-Path $data "update-state.json") $Evidence -ErrorAction SilentlyContinue
$v = $job.verification
Check "0.1.3 found 0.2.0-alpha on the public feed, downloaded and verified it" ($job.state -eq "completed" -and $v.githubDigest.status -eq "passed" -and $v.signature.status -eq "passed") "state=$($job.state) url=$($job.url) sha256=$($v.sha256) signature=$($v.signature.status) error=$($job.error)"
Check "downloaded package is the published one" ($v.sha256 -eq "495b556273e6b32e2bff687383b0ff5c0c0887fcd4b8230f40046db549a6f891") $v.sha256
Start-Sleep 2
$p.Refresh(); $closed = $p.CloseMainWindow()
if (-not $p.WaitForExit(60000)) { Check "CYW exited after closing its window" $false "still running"; Stop-Process -Id $p.Id -Force } else { Check "CYW exited after closing its window" $true "CloseMainWindow=$closed" }
$log = Join-Path $data "self-update\helper.log"; $t1 = Get-Date
do { Start-Sleep 3; $done = if (Test-Path $log) { Get-Content $log | Where-Object { $_ -match "update applied|previous version restored|ROLLBACK FAILED|aborting" } } } until ($done -or ((Get-Date) - $t1).TotalSeconds -gt 600)
Start-Sleep 20
Copy-Item $log $Evidence -ErrorAction SilentlyContinue
Check "update helper applied the update" (($done | Out-String) -match "update applied") (($done | Out-String).Trim())
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq "create-your-world" -or $_.ProcessName -like "cyw-update-helper-*" } | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep 3
Check "installed version is now 0.2.0-alpha" ((Ver $exe) -eq "0.2.0-alpha") (Ver $exe)
$cyw = Join-Path $app "cyw.exe"
Check "cyw CLI shipped and reports 0.2.0-alpha" ((Test-Path $cyw) -and ((Ver $cyw) -eq "0.2.0-alpha")) $cyw
'{"selfUpdateMode":"manual","appsUpdateMode":"manual","keepPreviousVersions":2}' | Set-Content -Encoding utf8 (Join-Path $data "settings.json")
$p = Start-Process $exe -PassThru; Start-Sleep 20; $p.Refresh()
Check "0.2.0-alpha GUI starts and keeps running" (-not $p.HasExited) "pid $($p.Id)"
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue

$checks | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 (Join-Path $Evidence "report.json")
$failed = @($checks | Where-Object { -not $_.pass }).Count
if ($checks.Count -ne 9) { Write-Host "FAIL only $($checks.Count) of 9 checks ran"; $failed++ }
Write-Host "$($checks.Count - $failed)/$($checks.Count) live upgrade checks passed"
if ($failed) { exit 1 }
