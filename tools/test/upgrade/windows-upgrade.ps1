<#
  Upgrade end-to-end on a THROWAWAY Windows machine (CI runner): it installs software, writes HKCU uninstall
  entries and shortcuts. Never run it on a machine with a real Create Your World installation.

    -Old  the v0.1.3-alpha installer built from tag v0.1.3-alpha + tools/test/upgrade/v0.1.3-alpha-test-feed.patch
    -New  the v0.2.0-alpha release-candidate installer (a normal release build: no test hooks)

  Cycles (isolated data folder; feeds are local folders signed with a throwaway key):
    A  restore: the feed offers "0.2.0-alpha" whose package is really the 0.1.3 installer → the helper must see the
       wrong version after installing and restore the backup (CYW stays 0.1.3-alpha and starts).
    B  upgrade: the feed offers the RC → installed 0.1.3-alpha detects it, downloads, verifies (SHA-256 + signature),
       stages it and applies it on exit (auto mode); 0.2.0-alpha starts and `cyw` reads the migrated data.
    C  rollback: reinstall 0.1.3-alpha over 0.2.0-alpha; the old version starts and rewrites the 0.2.0-format data.
  Evidence comes from the apps' own files (downloads.json job + verification report, update-state.json, helper.log,
  installed.json) because the runner's WebView2 does not expose a debugging port.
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
function Json($f) { if (Test-Path $f) { Get-Content $f -Raw | ConvertFrom-Json } else { $null } }
# Between steps: force-stop every CYW process and update helper. Never close gracefully here — in auto mode a graceful
# exit applies a staged update, and a restored-then-relaunched app re-stages the same (bad) offer from its feed.
function StopAll {
  Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq "create-your-world" -or $_.ProcessName -like "cyw-update-helper-*" } | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
  Start-Sleep 3
}
$mf = Join-Path $repo "tools\test\upgrade\make-feed.mjs"
$rcName = "CreateYourWorld_0.2.0-alpha_windows-x64-setup.exe"

# ---- feeds (throwaway key) ---------------------------------------------------------------------------
node $mf keygen "$root\key"
New-Item -ItemType Directory -Force "$root\bad", "$root\rc" | Out-Null
Copy-Item $Old "$root\bad\$rcName"            # a validly signed package that installs the WRONG version
Copy-Item $New "$root\rc\$rcName"
node $mf feed "$root\key\test.key" "$root\bad\$rcName" v0.2.0-alpha windows-x86_64 "$root\feedA"
node $mf feed "$root\key\test.key" "$root\rc\$rcName" v0.2.0-alpha windows-x86_64 "$root\feedB" (Join-Path $repo "docs\release-notes\v0.2.0-alpha.md")
$report.rcSha256 = (Get-FileHash $New -Algorithm SHA256).Hash.ToLower()
$report.oldTestBuildSha256 = (Get-FileHash $Old -Algorithm SHA256).Hash.ToLower()

# ---- install 0.1.3-alpha (test build) ----------------------------------------------------------------
Start-Process $Old -ArgumentList "/S", "/D=$app" -Wait
$exe = Join-Path $app "create-your-world.exe"
Check "installed 0.1.3-alpha" ((Ver $exe) -eq "0.1.3-alpha") (Ver $exe)
Check "installer layout (uninstall.exe)" (Test-Path (Join-Path $app "uninstall.exe")) $app

# ---- data written by 0.1.3: a legacy installed.json + settings (auto self-update) ----------------------
# 0.1.3 records Studio under its 0.1.x id `pikara-science-studio` (key, productId and folder). 0.2.0 keeps that id on
# disk (mapped to `PikaraScienceStudio` in memory only), so the checks below read the same key.
$sid = "pikara-science-studio"
$studio = Join-Path $data "apps\$sid\v0.3.3"
New-Item -ItemType Directory -Force $studio | Out-Null
Copy-Item $exe (Join-Path $studio "PikaraScienceStudio.exe")
function Rec($tag, $dir) { @{ tag = $tag; dir = $dir; launch = (Join-Path $dir "PikaraScienceStudio.exe"); kind = "portable"; assetName = "PikaraScienceStudio.exe"; size = 1; installedAt = 1
  verification = @{ sha256 = "00"; githubDigest = @{ status = "passed"; detail = "" }; checksumFile = @{ status = "passed"; detail = "" }; signature = @{ status = "not-configured"; detail = "" } } } }
@{ apps = @{ $sid = @{ productId = $sid; current = "v0.3.3"; onPath = $false; versions = @((Rec "v0.3.3" $studio)) } } } |
  ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 (Join-Path $data "installed.json")
'{"selfUpdateMode":"auto","appsUpdateMode":"manual","keepPreviousVersions":2}' | Set-Content -Encoding utf8 (Join-Path $data "settings.json")

$env:PIKARA_CYW_DATA_DIR = $data
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $root "wv2"
$helperLog = Join-Path $data "self-update\helper.log"

function Cycle($label, $feed, $expectVersion, $expectLog) {
  StopAll
  $env:PIKARA_CYW_TEST_FEED = $feed
  $before = if (Test-Path $helperLog) { (Get-Content $helperLog).Count } else { 0 }
  $t0 = Get-Date
  $since = ([DateTimeOffset]$t0).ToUnixTimeSeconds() - 5
  $p = Start-Process $exe -PassThru
  # auto mode: 0.1.3 checks the feed a few seconds after start, downloads, verifies, stages (job in downloads.json)
  do {
    Start-Sleep 3
    $job = (Json (Join-Path $data "downloads.json")).jobs | Where-Object { $_.purpose -eq "self-update" -and $_.tag -eq "0.2.0-alpha" -and $_.createdAt -ge $since } | Select-Object -Last 1
  } until (($job -and $job.state -in @("completed", "failed")) -or ((Get-Date) - $t0).TotalSeconds -gt 420)
  $job | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $Evidence "${label}-job.json")
  Copy-Item (Join-Path $data "update-state.json") (Join-Path $Evidence "${label}-update-state.json") -ErrorAction SilentlyContinue
  $v = $job.verification
  Check "${label}: 0.1.3 detected 0.2.0-alpha, downloaded and verified it (auto mode)" ($job.state -eq "completed" -and $v.githubDigest.status -eq "passed" -and $v.signature.status -eq "passed") "state=$($job.state) sha256=$($v.sha256) digest=$($v.githubDigest.status) signature=$($v.signature.status) error=$($job.error)"
  Start-Sleep 2
  # auto mode applies a staged update when the user quits: close the window like a user would
  $p.Refresh(); $closed = $p.CloseMainWindow()
  if (-not $p.WaitForExit(60000)) { Check "${label}: CYW exited after closing its window" $false "still running"; Stop-Process -Id $p.Id -Force }
  else { Check "${label}: CYW exited after closing its window" $true "CloseMainWindow=$closed" }
  $t1 = Get-Date
  do {
    Start-Sleep 3
    $lines = if (Test-Path $helperLog) { Get-Content $helperLog | Select-Object -Skip $before } else { @() }
    $done = $lines | Where-Object { $_ -match "update applied|previous version restored|ROLLBACK FAILED|aborting" }
  } until ($done -or ((Get-Date) - $t1).TotalSeconds -gt 600)
  Start-Sleep 25   # a failed apply relaunches the restored app: let it come up, then stop it before the next cycle
  $lines = if (Test-Path $helperLog) { Get-Content $helperLog | Select-Object -Skip $before } else { @() }
  $lines | Set-Content -Encoding utf8 (Join-Path $Evidence "${label}-helper.log")
  $starts = @($lines | Where-Object { $_ -match "helper start" }).Count
  Check "${label}: exactly one helper applied" ($starts -eq 1) "helper starts: $starts"
  Check "${label}: helper result" (($done | Out-String) -match $expectLog) (Short ($done | Out-String))
  StopAll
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
$row = ($li | ConvertFrom-Json).installed | Where-Object { $_.package -eq "PikaraScienceStudio" }
Check "0.2.0 reads 0.1.3 data: product + default kept" ($row -and $row.default -eq "v0.3.3") (Short $li)
$db = Json (Join-Path $data "installed.json")
Check "installed.json migrated in place (schema 2, folder unchanged)" ($db.schema -eq 2 -and $db.apps.$sid.versions[0].dir -eq $studio) "schema=$($db.schema)"
$st = Json (Join-Path $data "settings.json")
Check "settings kept" ($st.selfUpdateMode -eq "auto" -and $st.keepPreviousVersions -eq 2) "selfUpdateMode=$($st.selfUpdateMode)"
$sv = & $cyw --json versions CreateYourWorld | Out-String
Check "product commands refuse CYW itself" ($sv -match "cyw self") (Short $sv)
# the new GUI starts on the migrated data (no network self-check: manual mode)
'{"selfUpdateMode":"manual","appsUpdateMode":"manual","keepPreviousVersions":2}' | Set-Content -Encoding utf8 (Join-Path $data "settings.json")
$p = Start-Process $exe -PassThru
Start-Sleep 20
$p.Refresh()
Check "0.2.0-alpha GUI starts and keeps running" (-not $p.HasExited) "pid $($p.Id)"
StopAll
$dl2 = Json (Join-Path $data "downloads.json")
Check "0.2.0 does not keep 0.1.x self-update jobs in the product queue" (-not ($dl2.jobs | Where-Object { $_.purpose -eq "self-update" })) "jobs: $(@($dl2.jobs).Count)"

# ---- C: roll back by reinstalling 0.1.3-alpha over 0.2.0-alpha ------------------------------------------
Start-Process $Old -ArgumentList "/S", "/D=$app" -Wait
Check "C-rollback: reinstalled 0.1.3-alpha" ((Ver $exe) -eq "0.1.3-alpha") (Ver $exe)
# a record whose program is missing: 0.1.3 drops it and rewrites installed.json at startup — only possible if it parsed
# the 0.2.0-format file (a parse failure would load an empty list and write that instead)
$db = Json (Join-Path $data "installed.json")
$db.apps.$sid.versions = @($db.apps.$sid.versions) + @((Rec "v0.0.1" (Join-Path $data "apps\$sid\missing")))
$db | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 (Join-Path $data "installed.json")
$p = Start-Process $exe -PassThru
$t0 = Get-Date
do { Start-Sleep 2; $after = Json (Join-Path $data "installed.json") } until (-not ($after.apps.$sid.versions | Where-Object { $_.tag -eq "v0.0.1" }) -or ((Get-Date) - $t0).TotalSeconds -gt 90)
$p.Refresh()
Copy-Item (Join-Path $data "installed.json") (Join-Path $Evidence "C-installed-after-0.1.3.json")
$kept = $after.apps.$sid
Check "C-rollback: 0.1.3 starts and reads the 0.2.0-format data" ((-not $p.HasExited) -and $kept.current -eq "v0.3.3" -and @($kept.versions).Count -eq 1) "running=$(-not $p.HasExited) current=$($kept.current) versions=$(@($kept.versions).Count)"
StopAll

$report.finished = (Get-Date).ToUniversalTime().ToString("o")
$report | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $Evidence "report.json")
$failed = @($report.checks | Where-Object { -not $_.pass }).Count
# a check whose expression throws (e.g. a missing key) never reaches Check: count them so none can vanish silently
$expected = 21
if ($report.checks.Count -ne $expected) { Write-Host "FAIL only $($report.checks.Count) of $expected checks ran"; $failed++ }
Write-Host "$($report.checks.Count - $failed)/$($report.checks.Count) upgrade checks passed"
if ($failed) { exit 1 }
