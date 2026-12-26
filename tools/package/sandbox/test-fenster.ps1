# Runs inside Windows Sandbox: the setup clicked through page by page in Windows' light and dark design with pictures of
# every page, the app started from the last page, then the window of the installed app with hung scripts (fenster.mjs).
# C:\pkg = release folder (read-only), C:\out = results. Started by: node tools/package/sandbox/run.mjs --fenster <setup>
param([string]$New = 'Tagstep-Setup-0.7.0-beta.7.exe')
. "$PSScriptRoot\hilfen.ps1"
trap { Write-Log ("ABBRUCH Zeile {0}: {1}" -f $_.InvocationInfo.ScriptLineNumber, $_.Exception.Message); Save-Screen 'abbruch'; Stop-Computer -Force }

# the wizard's own controls, by the text a reader sees
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Wiz {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  static string Text(IntPtr h) { var s = new StringBuilder(4096); GetWindowText(h, s, s.Capacity); return s.ToString(); }
  static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, s.Capacity); return s.ToString(); }
  public static IntPtr Window() {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { if (IsWindowVisible(h) && Cls(h) == "TWizardForm") { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  static List<IntPtr> Seen(IntPtr p) { var r = new List<IntPtr>(); EnumChildWindows(p, (h, l) => { if (IsWindowVisible(h)) r.Add(h); return true; }, IntPtr.Zero); return r; }
  public static string Texts(IntPtr p) { var s = new StringBuilder(); foreach (var h in Seen(p)) s.Append(Text(h)).Append('\n'); return s.ToString(); }
  public static bool Press(IntPtr p, string label) {
    foreach (var h in Seen(p)) if (Cls(h) == "TNewButton" && Text(h).Replace("&", "").StartsWith(label)) { PostMessage(h, 0x00F5, IntPtr.Zero, IntPtr.Zero); return true; }
    return false;
  }
}
'@
function Wait-Page([string]$has, [int]$seconds = 60) {
  for ($i = 0; $i -lt $seconds * 2; $i++) {
    $w = [Wiz]::Window()
    if ($w -ne [IntPtr]::Zero -and [Wiz]::Texts($w).Replace('&', '') -like "*$has*") { [Wiz]::SetForegroundWindow($w) | Out-Null; Start-Sleep -Milliseconds 900; return $w }
    Start-Sleep -Milliseconds 500
  }
  throw "Setup-Seite mit '$has' erschien nicht"
}
# the app's own Edge window, once it shows the app (its title is the page's); the first start in a sandbox is slow
function Wait-Window {
  for ($i = 0; $i -lt 90; $i++) {
    if (Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like 'Tagstep*' }) { Start-Sleep -Seconds 4; return $i }
    Start-Sleep -Seconds 1
  }
  throw 'kein Fenster nach 90 s'
}
function Set-Design([bool]$light) {
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
  if (-not (Test-Path $key)) { New-Item $key -Force | Out-Null }
  foreach ($n in 'AppsUseLightTheme', 'SystemUsesLightTheme') { Set-ItemProperty $key $n ([int]$light) -Type DWord }
}
# clicks through the whole setup as a user does; returns the texts of the last page
function Install-ByHand([string]$design) {
  Start-Process -FilePath "C:\pkg\$New" -ArgumentList "/LOG=$out\setup-$design.log"
  $w = Wait-Page 'Willkommen'
  Save-Screen "setup-$design-1-erste"
  [Wiz]::Press($w, 'Weiter') | Out-Null
  # by its heading: the list with the two tasks draws its own text, no window text to find
  $w = Wait-Page 'Zusätzliche Aufgaben'
  Save-Screen "setup-$design-2-aufgaben"
  [Wiz]::Press($w, 'Weiter') | Out-Null
  $w = Wait-Page 'Installieren'
  Save-Screen "setup-$design-3-bereit"
  [Wiz]::Press($w, 'Installieren') | Out-Null
  $w = Wait-Page 'Fertigstellen' 180
  Save-Screen "setup-$design-4-letzte"
  $t = [Wiz]::Texts($w)
  [Wiz]::Press($w, 'Fertigstellen') | Out-Null
  $t
}

Set-Content -Path $log -Value "Tagstep Fenster-Test $(Get-Date -Format 'yyyy-MM-dd HH:mm')" -Encoding UTF8
Write-Log ("PAKET {0} SHA256 {1}" -f $New, (Get-FileHash -Algorithm SHA256 "C:\pkg\$New").Hash.ToLower())
Write-Log ("Windows {0}" -f [Environment]::OSVersion.Version)

Set-Design $true
$last = Install-ByHand 'hell'
Test-Step 'Setup im hellen Design von Hand bis zur letzten Seite' { $last -like '*Tagstep*' -and (Test-Path $exe) }
$h = Wait-Health
Test-Step "Von der letzten Seite gestartet: Server antwortet ($($h.version))" { $null -ne $h }
Test-Step 'Von der letzten Seite gestartet: Fenster zeigt die App' { (Wait-Window) -ge 0 }
Save-Screen 'app-hell'
$script:ws = New-Object Microsoft.PowerShell.Commands.WebRequestSession
Test-Step 'Passwort festlegen' { (Invoke-Api POST '/api/setup' @{ password = $password }).ok }

# the same window as the starter opens, only with a debug port
$edge = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -match '--app=' -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1
$arguments = $edge.CommandLine -replace '^"[^"]+"\s*', ''
Write-Log "        Fenster des Starters: $arguments"
Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
Start-Process -FilePath $edge.ExecutablePath -ArgumentList "$arguments --remote-debugging-port=9333"
Start-Sleep -Seconds 6
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
& "$prog\runtime\node.exe" C:\test\fenster.mjs "http://localhost:$(Get-Port)" $password 9333 $out 2>&1 | ForEach-Object {
  Write-Log "$_"
  if ("$_" -like 'FEHLER*') { $script:fails++ }
}
$code = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
Test-Step "App-Fenster: Durchlauf vollständig (Exit $code)" { $code -eq 0 }
Save-Screen 'app-angehalten'
Login
Test-Step 'Danach: Server antwortet, Tag lesbar' { @((Invoke-Api GET '/api/days/2026-10-05' $null).doc).Count -ge 9 }

# the same setup over the running app, now in the dark design
Set-Design $false
$last = Install-ByHand 'dunkel'
Test-Step 'Setup im dunklen Design über die laufende App bis zur letzten Seite' { $last -like '*Tagstep*' }
Test-Step 'Danach wieder gestartet, Tag noch da' { $null -ne (Wait-Health) -and $(Login; @((Invoke-Api GET '/api/days/2026-10-05' $null).doc).Count -ge 9) }
Test-Step 'Danach wieder ein Fenster mit der App' { (Wait-Window) -ge 0 }
Save-Screen 'app-dunkel'
Start-Process -FilePath $exe -ArgumentList '--beenden' -Wait
Copy-Item "$data\logs\server.log" "$out\server.log" -ErrorAction SilentlyContinue
Write-Log "FERTIG, Fehler: $script:fails"
Stop-Computer -Force
