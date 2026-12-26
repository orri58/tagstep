# Runs inside Windows Sandbox (fresh Windows, here with network): the change from the private to the public update channel
# with the very packages meant for users. The published older version, connected to the private channel, takes the signed
# files of the new one ("Heruntergeladenes Update prüfen"), installs them and restarts. Then: data kept, the old access
# gone, the public repository searched without a sign-in, a normal restart, a hard stop, the backup of before the
# update restored and undone. The older version is never asked to search: its GitHub access is made up here.
# -Old, -New: setups below C:\pkg; -Manifest: the folder below C:\pkg with the signed manifest, else the one of -New.
# C:\out = results. Started by: node tools/package/sandbox/run.mjs --kanalwechsel <old setup> <new setup> [folder]
param([Parameter(Mandatory)][string]$Old, [Parameter(Mandatory)][string]$New, [string]$Manifest)
. "$PSScriptRoot\hilfen.ps1"
trap { Write-Log ("ABBRUCH Zeile {0}: {1}" -f $_.InvocationInfo.ScriptLineNumber, $_.Exception.Message); Save-Screen 'abbruch'; Save-Logs; Stop-Computer -Force }

$Old = $Old -replace '/', '\'
$New = $New -replace '/', '\'
if (-not $Manifest) { $Manifest = Split-Path $New }
$oldVersion = ((Split-Path $Old -Leaf) -replace '\.exe$' -split '-Setup-')[1]
$newVersion = ((Split-Path $New -Leaf) -replace '\.exe$' -split '-Setup-')[1]
$text = 'Kanalwechsel: Eintrag mit Bild'
$access = "$data\updates\github-anmeldung.json"
function Restart-App([switch]$hard) {
  if ($hard) { Get-Process LernPilot, node -ErrorAction SilentlyContinue | Stop-Process -Force } else { Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait }
  Wait-Gone node | Out-Null
  Wait-Gone LernPilot | Out-Null
  Start-Process -FilePath $exe -ArgumentList '--hintergrund'
  Wait-Health | Out-Null
  Login
}

Set-Content -Path $log -Value "Tagstep Kanalwechsel $(Get-Date -Format 'yyyy-MM-dd HH:mm')" -Encoding UTF8
foreach ($f in @($Old, $New)) { Write-Log ("PAKET {0} SHA256 {1}" -f (Split-Path $f -Leaf), (Get-FileHash -Algorithm SHA256 "C:\pkg\$f").Hash.ToLower()) }
$m = [System.IO.File]::ReadAllText("C:\pkg\$Manifest\manifest-beta.json", [System.Text.Encoding]::UTF8) | ConvertFrom-Json
Write-Log ("FREIGABE {0}, Nummer {1}, gültig bis {2:yyyy-MM-dd}" -f $m.version, $m.sequence, [datetime]$m.expires)
Write-Log ("Windows {0}, Benutzer {1}" -f [Environment]::OSVersion.Version, $env:USERNAME)
Test-Step 'Die Freigabe nennt genau dieses Setup' { $m.version -eq $newVersion -and $m.windows.sha256 -eq (Get-FileHash -Algorithm SHA256 "C:\pkg\$New").Hash.ToLower() }

# 1 the older version as a tester has it: an entry with a picture and a stored access to the private channel
Test-Step "Installation $oldVersion (Exit 0)" { (Install $Old 'desktopicon,autostart') -eq 0 }
Start-Process -FilePath $exe -ArgumentList '--hintergrund'
Wait-Health | Out-Null
$script:ws = New-Object Microsoft.PowerShell.Commands.WebRequestSession
Invoke-Api POST '/api/setup' @{ password = $password } | Out-Null
Send-Picture
Save-Entry $text
Test-Step "$(Get-Version): Eintrag mit Bild gespeichert" { (Get-Version) -eq $oldVersion -and (Test-Data) }
& "$prog\runtime\node.exe" C:\test\zugang.mjs $prog $data
$stored = $LASTEXITCODE -eq 0
$s = Get-Status
Test-Step 'Mit dem privaten Kanal verbunden (erfundener Zugang)' { $stored -and (Test-Path $access) -and $s.login.offered -and $s.login.connected }

# 2 the update itself
$s = Send-Manifest $Manifest
Test-Step "$oldVersion nimmt die Freigabe von $newVersion an (Signatur geprüft)" { $s.offer.version -eq $newVersion }
Send-Setup "C:\pkg\$New" | Out-Null
Test-Step 'Setup geladen und geprüft' { (Get-Status).offer.downloaded }
$since = Get-Date
Invoke-Api POST '/api/updates/install' @{ target = 'neu' } | Out-Null
$s = Wait-Result $since 300 'kanalwechsel'
Save-Screen '01-nach-dem-update'
$backup = $s.result.backup
Test-Step "Update aus der App: startet von selbst neu ($(Get-Version))" { $s -and $s.result.ok -and $s.result.from -eq $oldVersion -and $s.result.to -eq $newVersion -and (Get-Version) -eq $newVersion }
Test-Step 'Eintrag, Bild und Passwort erhalten' { Test-Data }
Test-Step 'Verknüpfungen samt Autostart wie vorher, ein Eintrag unter Apps' { (Get-Links Tagstep) -eq 'Startmenü Desktop Autostart' -and @(Get-AppEntries).Count -eq 1 }
Test-Step 'Zwei Sicherungen: vor dem Installieren und beim ersten Start' { (Test-Path "$data\backups\db\$backup") -and @(Get-ChildItem "$data\backups\db" -Filter "lernpilot-*-vor-$newVersion.sqlite").Count -eq 1 }

# 3 the public channel: no access left, none asked for, and GitHub answers without one
Test-Step 'Zugang zum privaten Kanal gelöscht, keine Anmeldung angeboten' { -not (Test-Path "$access*") -and -not $s.login.offered -and -not $s.login.connected }
$source = (Get-Content "$prog\app\product.json" -Raw -Encoding UTF8 | ConvertFrom-Json).release.releaseRepository
Test-Step "Update-Quelle im Paket: $source" { $source -eq 'byorri/tagstep' }
$u = Invoke-Api POST '/api/updates/check' $null
Test-Step "Suche im öffentlichen Kanal ohne Anmeldung ($(if ($u.error) { $u.error.message } elseif ($u.offer) { "angeboten: $($u.offer.version)" } else { 'keine neuere Version' }))" { $u.lastCheck -and -not $u.error }

# 4 restart and a hard stop (power cut)
Save-Entry "$text (nach dem Update)"
Restart-App
Test-Step 'Nach normalem Neustart: Eintrag und Bild da' { (Get-Version) -eq $newVersion -and (Test-Data "$text (nach dem Update)") }
Save-Entry "$text (vor dem harten Ende)"
Restart-App -hard
Test-Step 'Nach hartem Ende aller Prozesse: letzter Stand und Bild da' { (Get-Version) -eq $newVersion -and (Test-Data "$text (vor dem harten Ende)") }

# 5 the backup of before the update, and back again
$plan = Invoke-Api POST '/api/restore/check' @{ name = $backup }
Test-Step 'Sicherung von vor dem Update ist vollständig' { @($plan.problems).Count -eq 0 }
Invoke-Api POST '/api/restore/apply' @{ id = $plan.id; password = $password } | Out-Null
Login
Test-Step 'Sicherung von vor dem Update wiederhergestellt: Eintrag, Bild und Passwort' { Test-Data }
Invoke-Api POST '/api/restore/undo' @{ password = $password } | Out-Null
Login
Test-Step 'Wiederherstellung zurückgenommen: letzter Stand wieder da' { Test-Data "$text (vor dem harten Ende)" }
Restart-App
Test-Step 'Nach dem letzten Neustart: Eintrag und Bild da, kein Zugang gespeichert' { (Test-Data "$text (vor dem harten Ende)") -and -not (Test-Path "$access*") -and -not (Select-String -Path "$data\updates\status.json" -Pattern 'token' -Quiet) }

Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait
Save-Logs
Write-Log "FERTIG, Fehler: $script:fails"
Stop-Computer -Force
