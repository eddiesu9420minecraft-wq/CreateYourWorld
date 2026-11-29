<#
  Upgrade end-to-end on a THROWAWAY Windows machine (CI runner): it installs software, writes HKCU uninstall
  entries and shortcuts. Never run it on a machine with a real Create Your World installation.

    -Old  the v0.1.3-alpha installer built from tag v0.1.3-alpha + tools/test/upgrade/v0.1.3-alpha-test-feed.patch
    -New  the v0.2.0-alpha release-candidate installer (a normal release build: no test hooks)

  Cycles (isolated data folder; feeds are local folders signed with a throwaway key):
    A  restore: the feed offers "0.2.0-alpha" whose package is really the 0.1.3 installer → the helper must see the
       wrong version after installing and restore the backup (CYW stays 0.1.3-alpha and starts).
    B  upgrade: the feed offers the RC → installed 0.1.3-alpha detects it, downloads, verifies (SHA-256 + signature),
       stages it and applies it on exit (auto mode); 0.2.0-alpha GUI + cyw run with the migrated data.
    C  rollback: reinstall 0.1.3-alpha over 0.2.0-alpha; the old version still starts and reads the data.
  Evidence: $Evidence (report.json, helper logs, statuses).
#>
param([Parameter(Mandatory)] [string] $Old, [Parameter(Mandatory)] [string] $New, [string] $Evidence = "$env:RUNNER_TEMP\upgrade-evidence")
# Continue: native tools write progress to stderr; every outcome is asserted with Check instead
$ErrorActionPreference = "Continue"
$repo = Resolve-Path "$PSScriptRoot\..\..\.."
$root = Join-Path $env:RUNNER_TEMP "cywup"
$app = Join-Path $root "app"
$data = Join-Path $root "data"
Remove-Item -Recurse -Force $root, $Evidence -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $root, $data, $Evidence | Out-Null
$report = [ordered]@{ checks = @(); started = (Get-Date).ToUniversalTime().ToString("o") }
function Check($name, $pass, $detail) {
  $script:report.checks += [ordered]@{ name = $name; pass = [bool]$pass; detail = "$detail" }
  Write-Host ("{0} {1} {2}" -f ($(if ($pass) { "ok  " } else { "FAIL" }), $name, $detail))
}
function Short($s) { $t = ("$s" -replace "\s+", " ").Trim(); if ($t.Length -gt 300) { $t.Substring(0, 300) } else { $t } }
function Ver($exe) { (& $exe --pikara-version | Out-String).Trim() }
function Save { $report | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $Evidence "report.json") }
$mf = Join-Path $repo "tools\test\upgrade\make-feed.mjs"
$cdp = Join-Path $repo "tools\test\upgrade\cdp-self.mjs"
$rcName = "CreateYourWorld_0.2.0-alpha_windows-x64-setup.exe"

# ---- feeds (throwaway key) ---------------------------------------------------------------------------
node $mf keygen "$root\key"
New-Item -ItemType Directory -Force "$root\bad", "$root\rc" | Out-Null
Copy-Item $Old "$root\bad\$rcName"            # a validly signed package that installs the WRONG version
Copy-Item $New "$root\rc\$rcName"
node $mf feed "$root\key\test.key" "$root\bad\$rcName" v0.2.0-alpha windows-x86_64 "$root\feedA"
node $mf feed "$root\key\test.key" "$root\rc\$rcName" v0.2.0-alpha windows-x86_64 "$root\feedB" (Join-Path $repo "docs\release-notes\v0.2.0-alpha.md")
$report.rcSha256 = (Get-FileHash $New -Algorithm SHA256).Hash.ToLower()
$report.oldSha256 = (Get-FileHash $Old -Algorithm SHA256).Hash.ToLower()

# ---- install 0.1.3-alpha (test build) ----------------------------------------------------------------
Start-Process $Old -ArgumentList "/S", "/D=$app" -Wait
$exe = Join-Path $app "create-your-world.exe"
Check "installed 0.1.3-alpha" ((Ver $exe) -eq "0.1.3-alpha") (Ver $exe)
Check "installer layout (uninstall.exe)" (Test-Path (Join-Path $app "uninstall.exe")) $app

# ---- data written by 0.1.3: a legacy installed.json + settings (auto self-update) ----------------------
$studio = Join-Path $data "apps\PikaraScienceStudio\v0.3.3"
New-Item -ItemType Directory -Force $studio | Out-Null
Copy-Item $exe (Join-Path $studio "PikaraScienceStudio.exe")
$legacy = @{ apps = @{ PikaraScienceStudio = @{ productId = "PikaraScienceStudio"; current = "v0.3.3"; onPath = $false; versions = @(@{
  tag = "v0.3.3"; dir = $studio; launch = (Join-Path $studio "PikaraScienceStudio.exe"); kind = "portable"; assetName = "PikaraScienceStudio.exe"; size = 1; installedAt = 1
  verification = @{ sha256 = "00"; githubDigest = @{ status = "passed"; detail = "" }; checksumFile = @{ status = "passed"; detail = "" }; signature = @{ status = "not-configured"; detail = "" } } }) } } }
$legacy | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 (Join-Path $data "installed.json")
'{"selfUpdateMode":"auto","appsUpdateMode":"manual","keepPreviousVersions":2}' | Set-Content -Encoding utf8 (Join-Path $data "settings.json")

$env:PIKARA_CYW_DATA_DIR = $data
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $root "wv2"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"
$helperLog = Join-Path $data "self-update\helper.log"

function Cycle($label, $feed, $expectVersion, $expectLog) {
  $env:PIKARA_CYW_TEST_FEED = $feed
  $before = if (Test-Path $helperLog) { (Get-Content $helperLog).Count } else { 0 }
  $p = Start-Process $exe -PassThru
  $ready = node $cdp wait ready 420 2>&1 | Out-String
  $ready | Set-Content -Encoding utf8 (Join-Path $Evidence "${label}-status.json")
  Check "${label}: 0.1.3 found, downloaded and verified 0.2.0-alpha (auto mode)" ($LASTEXITCODE -eq 0) (Short $ready)
  # auto mode applies a staged update when the user quits: close the window like a user would
  $p.Refresh(); $closed = $p.CloseMainWindow()
  if (-not $p.WaitForExit(60000)) { Check "${label}: CYW exited after closing its window" $false "still running"; Stop-Process -Id $p.Id -Force }
  else { Check "${label}: CYW exited after closing its window" $true "CloseMainWindow=$closed" }
  $t0 = Get-Date
  do {
    Start-Sleep 3
    $lines = if (Test-Path $helperLog) { Get-Content $helperLog | Select-Object -Skip $before } else { @() }
    $done = $lines | Where-Object { $_ -match "update applied|previous version restored|ROLLBACK FAILED|aborting" }
  } until ($done -or ((Get-Date) - $t0).TotalSeconds -gt 600)
  $lines | Set-Content -Encoding utf8 (Join-Path $Evidence "${label}-helper.log")
  Check "${label}: helper result" (($done | Out-String) -match $expectLog) (($done | Out-String).Trim())
  Start-Sleep 5
  Check "${label}: installed version is $expectVersion" ((Ver $exe) -eq $expectVersion) (Ver $exe)
}

# A: a package that installs the wrong version → restored
Cycle "A-restore" "$root\feedA" "0.1.3-alpha" "previous version restored"
# B: the real RC
Cycle "B-upgrade" "$root\feedB" "0.2.0-alpha" "update applied"
Remove-Item Env:PIKARA_CYW_TEST_FEED

# ---- 0.2.0-alpha on the migrated data ------------------------------------------------------------------
$cyw = Join-Path $app "cyw.exe"
Check "cyw CLI shipped and reports 0.2.0-alpha" ((Test-Path $cyw) -and ((Ver $cyw) -eq "0.2.0-alpha")) $cyw
$li = & $cyw --json list installed | Out-String
$li | Set-Content -Encoding utf8 (Join-Path $Evidence "B-list-installed.json")
$lj = $li | ConvertFrom-Json
$row = $lj.installed | Where-Object { $_.package -eq "PikaraScienceStudio" }
Check "0.2.0 reads 0.1.3 data: product + default kept" ($row -and $row.default -eq "v0.3.3") (Short $li)
$db = Get-Content (Join-Path $data "installed.json") -Raw | ConvertFrom-Json
Check "installed.json migrated in place (schema 2, folder unchanged)" ($db.schema -eq 2 -and $db.apps.PikaraScienceStudio.versions[0].dir -eq $studio) "schema=$($db.schema)"
$st = Get-Content (Join-Path $data "settings.json") -Raw | ConvertFrom-Json
Check "settings kept" ($st.selfUpdateMode -eq "auto" -and $st.keepPreviousVersions -eq 2) "selfUpdateMode=$($st.selfUpdateMode)"
$sv = & $cyw --json versions CreateYourWorld | Out-String
Check "product commands refuse CYW itself" ($sv -match "cyw self") (Short $sv)
# the new GUI starts on the migrated data; its product job list never holds a self-update job
'{"selfUpdateMode":"manual","appsUpdateMode":"manual","keepPreviousVersions":2}' | Set-Content -Encoding utf8 (Join-Path $data "settings.json")
$p = Start-Process $exe -PassThru
$info = node $cdp invoke app_info 2>&1 | Out-String
$jobs = node $cdp invoke list_jobs 2>&1 | Out-String
($info + $jobs) | Set-Content -Encoding utf8 (Join-Path $Evidence "B-gui.json")
Check "0.2.0-alpha GUI starts" ($info -match '"version": "0.2.0-alpha"') (Short $info)
Check "product download list has no CYW self-update job" (-not ($jobs -match "self-update")) (Short $jobs)
$null = $p.CloseMainWindow(); if (-not $p.WaitForExit(30000)) { Stop-Process -Id $p.Id -Force }
Start-Sleep 3

# ---- C: roll back by reinstalling 0.1.3-alpha over 0.2.0-alpha ------------------------------------------
Start-Process $Old -ArgumentList "/S", "/D=$app" -Wait
Check "C-rollback: reinstalled 0.1.3-alpha" ((Ver $exe) -eq "0.1.3-alpha") (Ver $exe)
$p = Start-Process $exe -PassThru
$s = node $cdp invoke get_settings 2>&1 | Out-String
$pr = node $cdp invoke get_products '{"force":false}' 2>&1 | Out-String
($s + $pr) | Set-Content -Encoding utf8 (Join-Path $Evidence "C-old-gui.json")
$prj = ($pr | ConvertFrom-Json).ok
$studioView = $prj | Where-Object { $_.id -eq "PikaraScienceStudio" }
Check "C-rollback: 0.1.3 starts and reads the 0.2.0-migrated data" ($studioView.installed.current -eq "v0.3.3") "installed.current=$($studioView.installed.current)"
$null = $p.CloseMainWindow(); if (-not $p.WaitForExit(30000)) { Stop-Process -Id $p.Id -Force }

$report.finished = (Get-Date).ToUniversalTime().ToString("o")
Save
$failed = @($report.checks | Where-Object { -not $_.pass }).Count
Write-Host "$($report.checks.Count - $failed)/$($report.checks.Count) upgrade checks passed"
if ($failed) { exit 1 }
