# Runs inside Windows Sandbox: rehearses the Windows code signature with a throwaway certificate. The certificate and its
# key are made here, trusted here only and end with the sandbox; no signed file is copied out. Real builds sign through
# LERNPILOT_SIGNTOOL (build.mjs) with the same setup script, C:\pkg\sandbox\signatur.iss.
# C:\pkg = release folder (read-only), C:\package = tools\package, C:\inno = Inno Setup, C:\out = results.
param([string]$Version)
. "$PSScriptRoot\nur-sandbox.ps1"
. "$PSScriptRoot\hilfen.ps1"
trap { Write-Log ("ABBRUCH Zeile {0}: {1}" -f $_.InvocationInfo.ScriptLineNumber, $_.Exception.Message); Stop-Computer -Force }
Set-Content -Path $log -Value "Tagstep Signatur-Probelauf $(Get-Date -Format 'yyyy-MM-dd HH:mm')" -Encoding UTF8
Test-Step 'Kein Netzwerk (offline)' { -not (Test-Connection 1.1.1.1 -Count 1 -Quiet -ErrorAction SilentlyContinue) }

$name = 'Tagstep Testzertifikat (nur Sandbox)'
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=$name" -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddDays(1)
$public = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($cert.RawData)
$root = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root', 'LocalMachine')
$root.Open('ReadWrite'); $root.Add($public); $root.Close()

# the same order as build.mjs: starter, then setup with uninstaller
$work = 'C:\work'
Copy-Item "C:\pkg\staging-$Version" "$work\staging" -Recurse
Test-Step 'Ausgangspaket: Starter ohne Windows-Signatur' { (Get-AuthenticodeSignature "$work\staging\LernPilot.exe").Status -eq 'NotSigned' }
$nodeBefore = (Get-FileHash "$work\staging\runtime\node.exe").Hash
& C:\test\signieren.ps1 "$work\staging\LernPilot.exe"
$sign = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\test\signieren.ps1 $f'
$ErrorActionPreference = 'Continue'
& C:\inno\ISCC.exe /Q "/O$work" "/Slpsign=$sign" C:\pkg\sandbox\signatur.iss 2>&1 | Out-File "$out\iscc.txt" -Encoding UTF8
$code = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
Test-Step "Setup mit Signatur gebaut (Exit $code)" { $code -eq 0 }
$setup = "$work\Tagstep-Setup-$Version.exe"

$p = Start-Process -FilePath $setup -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=$out\setup.log" -Wait -PassThru
Test-Step "Signiertes Setup installiert (Exit $($p.ExitCode))" { $p.ExitCode -eq 0 }
$programs = @($setup, $exe, "$prog\unins000.exe")
foreach ($f in $programs) {
  Write-Signature $f
  $v = (Get-Item $f).VersionInfo
  Write-Log ("ANGABEN {0} | {1} | {2} | {3}" -f (Split-Path $f -Leaf), "$($v.ProductName)".Trim(), "$($v.ProductVersion)".Trim(), "$($v.CompanyName)".Trim())
}
Test-Step 'Setup, Starter und Deinstaller: gültig mit demselben Testzertifikat signiert' { @($programs | Get-Item | ForEach-Object { Get-AuthenticodeSignature $_.FullName } | Where-Object { $_.Status -eq 'Valid' -and $_.SignerCertificate.Thumbprint -eq $cert.Thumbprint }).Count -eq 3 }
Write-Signature "$prog\runtime\node.exe"
Test-Step 'node.exe unverändert, weiter von der OpenJS Foundation signiert' { (Get-FileHash "$prog\runtime\node.exe").Hash -eq $nodeBefore -and (Get-AuthenticodeSignature "$prog\runtime\node.exe").SignerCertificate.Subject -match 'OpenJS Foundation' }

# one changed byte must show, in the setup as well as in the installed starter
foreach ($f in @($setup, $exe)) {
  $copy = "$work\geaendert.exe"
  $bytes = [System.IO.File]::ReadAllBytes($f); $at = [int]($bytes.Length / 2); $bytes[$at] = $bytes[$at] -bxor 1
  [System.IO.File]::WriteAllBytes($copy, $bytes)
  Test-Step "Ein geändertes Byte in $(Split-Path $f -Leaf) macht die Signatur ungültig" { (Get-AuthenticodeSignature $copy).Status -eq 'HashMismatch' }
}

Start-Process -FilePath $exe -ArgumentList '--hintergrund'
$h = Wait-Health
Test-Step "Signierte App startet ($($h.version))" { $h.version -eq $Version }
$u = Start-Process -FilePath "$prog\unins000.exe" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES' -Wait -PassThru
Start-Sleep -Seconds 3
Test-Step "Signierter Deinstaller entfernt das Programm (Exit $($u.ExitCode))" { $u.ExitCode -eq 0 -and -not (Test-Path $exe) }
Write-Log "FERTIG, Fehler: $script:fails"
Stop-Computer -Force
