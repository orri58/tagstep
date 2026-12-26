# Runs inside Windows Sandbox (a fresh Windows without Node, Git or network): install, first start, data, quit,
# restart, update while running, restore, interrupted setup, start error, uninstall keeping data, reinstall.
# C:\pkg = release folder (read-only), C:\out = results. Started by tools/package/sandbox/run.mjs.
param([string]$Old = 'Tagstep-Setup-0.7.0-beta.6.exe', [string]$New = 'Tagstep-Setup-0.7.0-beta.7.exe')
. "$PSScriptRoot\hilfen.ps1"
$oldName, $oldVersion = $Old -replace '\.exe$' -split '-Setup-'
$newName, $newVersion = $New -replace '\.exe$' -split '-Setup-'

trap { Write-Log ("ABBRUCH Zeile {0}: {1}" -f $_.InvocationInfo.ScriptLineNumber, $_.Exception.Message); Stop-Computer -Force }

Set-Content -Path $log -Value "Tagstep Sandbox-Test $(Get-Date -Format 'yyyy-MM-dd HH:mm')" -Encoding UTF8
# ties the result to exactly this package (checked by tools/release/freigeben.mjs)
foreach ($f in @($Old, $New)) { Write-Log ("PAKET {0} SHA256 {1}" -f $f, (Get-FileHash -Algorithm SHA256 "C:\pkg\$f").Hash.ToLower()) }
Write-Log ("Windows {0}, Benutzer {1}" -f [Environment]::OSVersion.Version, $env:USERNAME)
Test-Step 'Kein Node, kein Git, kein npm auf dem PC' { -not (Get-Command node, git, npm -ErrorAction SilentlyContinue) }
Test-Step 'Kein Netzwerk (offline)' { -not (Test-Connection 1.1.1.1 -Count 1 -Quiet -ErrorAction SilentlyContinue) }

# 1 install
Test-Step "Installation $Old ohne Adminrechte (Exit 0)" { (Install $Old) -eq 0 }
Test-Step 'Programmordner mit Starter, eigener Node-Laufzeit und Lizenzen' { (Test-Path $exe) -and (Test-Path "$prog\runtime\node.exe") -and (Test-Path "$prog\LIZENZEN\Software-Dritter.txt") -and (Test-Path "$prog\LIZENZEN\Node.js.txt") }
Test-Step 'Startmenü- und Desktop-Verknüpfung, kein Autostart' { (Get-Links $oldName) -eq 'Startmenü Desktop' }
Test-Step 'Eintrag unter Apps (HKCU, Deinstallation)' { (Get-AppEntries) -eq $oldName }
Test-Step 'Noch kein Datenordner vor dem ersten Start' { -not (Test-Path $data) }

# 2 first start with the app window
Start-Process -FilePath $exe
$h = Wait-Health
Test-Step "Erster Start: Server antwortet ($($h.version), Port $(if ($h) { Get-Port }))" { $null -ne $h }
Start-Sleep -Seconds 10
Save-Screen '01-erststart'
Test-Step 'App-Fenster: Edge im App-Modus mit eigenem Profil' { @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -match '--app=http://localhost:\d+/' -and $_.CommandLine -match 'LernPilotApp\\browser' }).Count -ge 1 }
Test-Step 'Kein sichtbares Konsolenfenster (node.exe ohne Fenster)' { @(Get-Process node | Where-Object { $_.MainWindowHandle -ne 0 }).Count -eq 0 -and @(Get-Process conhost -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 }).Count -eq 0 }
Test-Step 'Port automatisch aus 8460-8499 und gemerkt' { $p = Get-Port; $p -ge 8460 -and $p -le 8499 }
$script:ws = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$s = Invoke-Api GET '/api/session' $null
Test-Step 'Ersteinrichtung am PC selbst erlaubt, kein Einrichtungscode' { $s.setupNeeded -and $s.setupAllowed -and -not $s.setupWithCode }
Test-Step 'Passwort festlegen' { (Invoke-Api POST '/api/setup' @{ password = $password }).ok }
Save-Day 'Beta-Testeintrag Sandbox'
Test-Step 'Eintrag speichern und lesen' { (Get-DayText) -eq 'Beta-Testeintrag Sandbox' }
$r = Invoke-Api POST '/api/backups/run' $null
Test-Step 'Sicherung jetzt (lokal)' { @(Get-ChildItem "$data\backups\db" -Filter 'lernpilot-*.sqlite').Count -ge 1 }

# 3 second start, quit, restart
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
Start-Sleep -Seconds 5
Test-Step 'Zweiter Start: weiter genau ein Server' { @(Get-Process node).Count -eq 1 -and @(Get-Process LernPilot).Count -eq 1 }
$q = Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait -PassThru
Test-Step 'Beenden (--beenden, Exit 0, Server und Starter weg)' { $q.ExitCode -eq 0 -and (Wait-Gone node) -and (Wait-Gone LernPilot) }
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
Test-Step 'Neustart im Hintergrund' { $null -ne (Wait-Health) }
Login
Test-Step 'Nach Neustart: angemeldet, Eintrag da' { (Get-DayText) -eq 'Beta-Testeintrag Sandbox' }

# 4 update while running
Test-Step "Update auf $New, während die App läuft (Exit 0)" { (Install $New) -eq 0 }
Test-Step 'Setup hat die laufende App vorher beendet' { (Wait-Gone node 5) -and (Wait-Gone LernPilot 5) }
Test-Step "Nach Update: Verknüpfungen heißen $newName, am selben Ort wie vorher" { (Get-Links $newName) -eq 'Startmenü Desktop' -and ($newName -eq $oldName -or (Get-Links $oldName) -eq '') }
Test-Step "Nach Update: ein Eintrag unter Apps ($((Get-AppEntries) -join ', '))" { @(Get-AppEntries).Count -eq 1 -and (Get-AppEntries) -eq $newName }
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
$h = Wait-Health
Login
Test-Step "Nach Update: neue Version ($($h.version)), Passwort und Eintrag erhalten" { $h.version -eq $newVersion -and (Get-DayText) -eq 'Beta-Testeintrag Sandbox' }
$snap = Get-ChildItem "$data\backups\db" -Filter "lernpilot-*-vor-$newVersion.sqlite" | Select-Object -First 1
Test-Step "Sicherung vor dem Update angelegt ($($snap.Name))" { $null -ne $snap }
foreach ($f in @("C:\pkg\$New", $exe, "$prog\unins000.exe")) { Write-Signature $f }
$infos = @("C:\pkg\$New", $exe) | ForEach-Object { (Get-Item $_).VersionInfo }
$shown = ($infos | ForEach-Object { '{0} {1} von {2}' -f "$($_.ProductName)".Trim(), "$($_.ProductVersion)".Trim(), "$($_.CompanyName)".Trim() }) -join ', '
Test-Step "Setup und Starter nennen Produkt, Version und Herausgeber ($shown)" { $shown -eq "$newName $newVersion von byorri., $newName $newVersion von byorri." }

# 4a by hand back to the old version and forward again: the same data, no second installation
Save-Day 'Vor dem Rückweg geändert'
Test-Step "Rückweg von Hand auf $Old, während die App läuft (Exit 0)" { (Install $Old) -eq 0 }
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
$h = Wait-Health
Login
Test-Step "Nach dem Rückweg: $($h.version) mit demselben Passwort und Eintrag" { $h.version -eq $oldVersion -and (Get-DayText) -eq 'Vor dem Rückweg geändert' }
Write-Log ("        Verknüpfungen nach dem Rückweg: {0}: {1}; {2}: {3}" -f $oldName, (Get-Links $oldName), $newName, (Get-Links $newName))
Test-Step 'Nach dem Rückweg: jede Verknüpfung startet das Programm, ein Eintrag unter Apps' { (Get-Links $oldName) -eq 'Startmenü Desktop' -and (Get-Links $newName) -notlike '*falsch*' -and @(Get-AppEntries).Count -eq 1 }
Save-Day 'Beta-Testeintrag Sandbox'
Test-Step "Wieder auf $New (Exit 0)" { (Install $New) -eq 0 }
Test-Step "Danach: nur Verknüpfungen mit dem Namen $newName" { (Get-Links $newName) -eq 'Startmenü Desktop' -and ($newName -eq $oldName -or (Get-Links $oldName) -eq '') }
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
$h = Wait-Health
Login
Test-Step "Danach: $($h.version), Eintrag da" { $h.version -eq $newVersion -and (Get-DayText) -eq 'Beta-Testeintrag Sandbox' }

# 4b no GitHub sign-in: an access an older version left behind goes at the next start, and the search asks GitHub without
# one. Without network it ends in "offline"; "zugang" would mean that the app still wants a sign-in.
& "$prog\runtime\node.exe" C:\test\zugang.mjs $prog $data
$stored = $LASTEXITCODE -eq 0
Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait
Wait-Gone node | Out-Null
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
Wait-Health | Out-Null
Login
Test-Step 'Alter GitHub-Zugang: beim nächsten Start gelöscht' { $stored -and -not (Test-Path "$data\updates\github-anmeldung.json*") }
$u = Invoke-Api POST '/api/updates/check' $null
Test-Step "Suche ohne Anmeldung, ohne Netz ($($u.error.kind))" { -not $u.login.offered -and $u.error.kind -eq 'offline' }

# 5 restore (the same command the tray menu runs)
Save-Day 'Versehentlich überschrieben'
Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait
Wait-Gone node | Out-Null
$env:LERNPILOT_HOME = $data
$ErrorActionPreference = 'Continue'
$restore = & "$prog\runtime\node.exe" "$prog\app\scripts\restore.ts" "$data\backups" $snap.Name 2>&1 | Out-String
$restoreCode = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
Remove-Item Env:LERNPILOT_HOME
Add-Content -Path "$out\wiederherstellen.txt" -Value $restore -Encoding UTF8
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
Wait-Health | Out-Null
Login
Test-Step 'Wiederherstellen des Stands vor dem Update' { $restoreCode -eq 0 -and (Get-DayText) -eq 'Beta-Testeintrag Sandbox' }

# 5b restore in the app (settings dialog): the snapshot before the update and the backup file, each undone again
Save-Day 'Nach dem Update geändert'
$src = Invoke-Api GET '/api/restore/sources' $null
Test-Step 'In der App: Sicherung vor dem Update wird angeboten, vollständig' { @($src.local | Where-Object { $_.name -eq $snap.Name -and @($_.problems).Count -eq 0 -and $_.missingFiles -eq 0 }).Count -eq 1 }
$plan = Invoke-Api POST '/api/restore/check' @{ name = $snap.Name }
Invoke-Api POST '/api/restore/apply' @{ id = $plan.id; password = $password } | Out-Null
Test-Step 'In der App: Stand vor dem Update wiederhergestellt' { (Get-DayText) -eq 'Beta-Testeintrag Sandbox' }
Invoke-Api POST '/api/restore/undo' @{ password = $password } | Out-Null
Test-Step 'In der App: Rückgängig bringt den neueren Stand zurück' { (Get-DayText) -eq 'Nach dem Update geändert' }
$port = Get-Port
$web = @{ WebSession = $script:ws; Headers = @{ Origin = "http://127.0.0.1:$port" }; UseBasicParsing = $true }
Invoke-WebRequest @web -Uri "http://127.0.0.1:$port/api/backup.zip" -OutFile "$env:TEMP\lernpilot-sicherung.zip"
Save-Day 'Nach der Sicherungsdatei geändert'
$plan = Invoke-RestMethod @web -Uri "http://127.0.0.1:$port/api/restore/file" -Method PUT -InFile "$env:TEMP\lernpilot-sicherung.zip" -ContentType 'application/zip'
Test-Step "In der App: Sicherungsdatei geprüft ($($plan.source.version))" { @($plan.problems).Count -eq 0 -and $plan.source.version -eq $newVersion }
Invoke-Api POST '/api/restore/apply' @{ id = $plan.id; password = $password } | Out-Null
Test-Step 'In der App: Sicherungsdatei wiederhergestellt' { (Get-DayText) -eq 'Nach dem Update geändert' }
Invoke-Api POST '/api/restore/undo' @{ password = $password } | Out-Null
Save-Day 'Beta-Testeintrag Sandbox'

# 6 setup killed while it replaces the program, then the same setup again: the program is complete again, and neither run
# changes a single file in the data folder (compared by hash)
Login
Send-Picture
Save-Entry 'Vor dem abgebrochenen Setup'
Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait
Wait-Gone node | Out-Null
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force
Wait-Gone msedge | Out-Null
$program = Get-ProgramFiles
$before = Get-DataState
$p = Start-Process -FilePath "C:\pkg\$New" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=$out\setup-abgebrochen.log" -PassThru
$low = $program.Count
while (-not $p.HasExited) {
  $n = (Get-ProgramFiles).Count
  if ($n -lt $low) { $low = $n }
  # the old program is deleted and the new one is being copied: now
  if ($low -lt $program.Count / 2 -and $n -ge $low + 100) { break }
}
Get-Process | Where-Object { $_.ProcessName -like '*-Setup-0*' -or $_.ProcessName -like 'is-*' -or ($_.Path -and $_.Path -like "$env:TEMP\is-*") } | Stop-Process -Force -ErrorAction SilentlyContinue
$p.WaitForExit()
Start-Sleep -Seconds 2
$n = @($program | Where-Object { Test-Path -LiteralPath $_ }).Count
Test-Step "Setup mittendrin abgebrochen ($n von $($program.Count) Programmdateien da)" { $n -lt $program.Count }
Test-Step "Nach dem Abbruch: Datenordner unverändert ($($before.Count) Dateien verglichen)" { Test-DataState $before }
$started = $false
if (Test-Path $exe) {
  Start-Process -FilePath $exe -ArgumentList '--hintergrund'
  $started = $null -ne (Wait-Health 20)
  Save-Screen '04-nach-abgebrochenem-setup'
  Get-Process LernPilot, node -ErrorAction SilentlyContinue | Stop-Process -Force
  Wait-Gone node | Out-Null
}
Write-Log ("        Programm nach dem Abbruch: {0}" -f $(if ($started) { 'startet' } else { 'startet nicht' }))
$before = Get-DataState
Test-Step 'Dasselbe Setup noch einmal: Exit 0' { (Install $New) -eq 0 }
Test-Step 'Programm wieder vollständig' { @($program | Where-Object { -not (Test-Path -LiteralPath $_) }).Count -eq 0 }
Test-Step "Nach dem zweiten Setup: Datenordner unverändert ($($before.Count) Dateien verglichen)" { Test-DataState $before }
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
$h = Wait-Health
Login
Test-Step "Danach läuft $($h.version): Passwort, Eintrag und Bild da" { $h.version -eq $newVersion -and (Test-Data 'Vor dem abgebrochenen Setup') }
Save-Day 'Beta-Testeintrag Sandbox'

# 6b setup and uninstall stop when the app cannot be quit (simulated: this script holds the starter's mutex)
Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait
Wait-Gone node | Out-Null
$appId = (Get-Content "$prog\app\product.json" -Raw | ConvertFrom-Json).appId
$m = New-Object System.Threading.Mutex($true, "Local\$appId-starter")
$code = Install $New
Test-Step "Update, wenn sich die App nicht beenden lässt: Setup bricht ab (Exit $code)" { $code -ne 0 -and (Test-Path $exe) }
$u = Start-Process -FilePath "$prog\unins000.exe" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES' -PassThru
# a dialog waiting for a click would hang the run: limited, then counted as an error
if (-not $u.WaitForExit(120000)) { Get-Process | Where-Object { $_.ProcessName -like '_iu*' -or $_.ProcessName -like 'unins*' } | Stop-Process -Force; Write-Log 'Deinstallation hing (Dialog?)' }
Test-Step "Deinstallation, wenn sich die App nicht beenden lässt: bricht ab (Exit $($u.ExitCode))" { $u.ExitCode -ne 0 -and (Test-Path $exe) -and (Test-Path "$prog\runtime\node.exe") }
$m.ReleaseMutex(); $m.Dispose()

# 7 a start error offers restoring a backup (database from a newer version)
& "$prog\runtime\node.exe" -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);d.exec('PRAGMA user_version=99');d.close()" "$data\lernpilot.db"
Start-Process -FilePath $exe
$d = Find-Dialog $newName
$msg = Get-DialogText $d
Add-Content -Path "$out\startfehler-neuer.txt" -Value $msg -Encoding UTF8
Save-Screen '03-startfehler-wiederherstellen'
Test-Step 'Startfehler (Datenbank neuer): Meldung bietet Wiederherstellen an' { $msg -like '*neuer*' -and $msg -like '*wiederherstellen*' }
Invoke-DialogButton $d 6
$f = Find-Dialog 'Sicherung wiederherstellen'
Test-Step 'Dateiauswahl: Name eingetragen' { [Dlg]::SetFileName($f, $snap.FullName) }
Invoke-DialogButton $f 1
Invoke-DialogButton (Find-Dialog $newName) 1
Start-Sleep -Seconds 1
$done = Find-Dialog $newName 60
Add-Content -Path "$out\startfehler-neuer.txt" -Value (Get-DialogText $done) -Encoding UTF8
Invoke-DialogButton $done 0
$h = Wait-Health
Login
Test-Step 'Aus dem Startfehler wiederhergestellt: Server läuft, Eintrag da' { $null -ne $h -and (Get-DayText) -eq 'Beta-Testeintrag Sandbox' }
Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait
Wait-Gone node | Out-Null
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force

# 7b a start error shows an understandable dialog (node.exe missing)
Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait
Wait-Gone node | Out-Null
Rename-Item "$prog\runtime\node.exe" 'node.exe.weg'
Start-Process -FilePath $exe
Start-Sleep -Seconds 6
Save-Screen '02-startfehler'
Test-Step 'Startfehler: Meldung statt stillem Absturz' { @(Get-Process LernPilot -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -eq $newName }).Count -ge 1 }
Get-Process LernPilot -ErrorAction SilentlyContinue | Stop-Process -Force
Rename-Item "$prog\runtime\node.exe.weg" 'node.exe'

# 8 uninstall while running keeps the data, reinstall uses them
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
Test-Step 'Vor der Deinstallation läuft die App' { $null -ne (Wait-Health) }
$u = Start-Process -FilePath "$prog\unins000.exe" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES' -Wait -PassThru
Start-Sleep -Seconds 3
Test-Step 'Deinstallation (Exit 0): App beendet, Programm und Verknüpfungen weg' { $u.ExitCode -eq 0 -and (Wait-Gone node 5) -and -not (Test-Path $exe) -and "$(Get-Links $oldName)$(Get-Links $newName)" -eq '' -and @(Get-AppEntries).Count -eq 0 }
Test-Step 'Deinstallation: Daten bleiben' { (Test-Path "$data\lernpilot.db") -and @(Get-ChildItem "$data\backups\db").Count -ge 2 }
Test-Step 'Neuinstallation mit Autostart (Exit 0)' { (Install $New 'desktopicon,autostart') -eq 0 }
Test-Step 'Autostart-Verknüpfung mit --hintergrund' { (Get-Links $newName) -eq 'Startmenü Desktop Autostart' }
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
Wait-Health | Out-Null
Login
Test-Step 'Nach Neuinstallation: altes Passwort, Eintrag da' { (Get-DayText) -eq 'Beta-Testeintrag Sandbox' }
Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait

Copy-Item "$data\logs\server.log" "$out\server.log" -ErrorAction SilentlyContinue
Get-ChildItem $prog -Recurse -Depth 1 | Select-Object FullName | Out-File "$out\programmordner.txt" -Encoding UTF8
Get-ChildItem $data -Recurse -Depth 2 | Where-Object { $_.FullName -notlike "$data\browser*" } | Select-Object FullName, Length | Out-File "$out\datenordner.txt" -Encoding UTF8
Write-Log "FERTIG, Fehler: $script:fails"
Stop-Computer -Force
