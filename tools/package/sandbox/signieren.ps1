# Signs one file with the throwaway certificate of test-signatur.ps1; also called by Inno Setup for setup and uninstaller.
param([Parameter(Mandatory)][string]$File)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\nur-sandbox.ps1"
$cert = @(Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert)
if ($cert.Count -ne 1) { throw "Genau ein Testzertifikat erwartet, gefunden: $($cert.Count)" }
$s = Set-AuthenticodeSignature -FilePath $File -Certificate $cert[0] -HashAlgorithm SHA256
if ($s.Status -ne 'Valid') { throw "$File nicht signiert: $($s.Status) $($s.StatusMessage)" }
