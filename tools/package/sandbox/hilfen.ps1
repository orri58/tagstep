# Shared by the sandbox tests (test-install.ps1, test-update.ps1, test-kanalwechsel.ps1): paths, logging, API calls, dialogs.
# Dot-sourced, so everything here lives in the calling script.
$ErrorActionPreference = 'Stop'
$out = 'C:\out'
$log = "$out\ergebnis.txt"
$prog = "$env:LOCALAPPDATA\Programs\LernPilot"
$data = "$env:LOCALAPPDATA\LernPilotApp"
$exe = "$prog\LernPilot.exe"
$password = 'beta-test-123'
$script:fails = 0

function Write-Log([string]$s) { Add-Content -Path $log -Value ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss'), $s) -Encoding UTF8 }
function Test-Step([string]$name, [scriptblock]$test) {
  try {
    $r = & $test
    if ($r) { Write-Log "OK      $name" } else { $script:fails++; Write-Log "FEHLER  $name" }
  } catch { $script:fails++; Write-Log "FEHLER  $name : $($_.Exception.Message)" }
}
function Save-Screen([string]$name) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save("$out\$name.png", [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}
function Get-ProgramFiles { , @(Get-ChildItem $prog -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }) }
# every file of the data folder with its hash; the logs may grow
function Get-DataState { , @(Get-ChildItem $data -Recurse -File -Force | Where-Object { $_.FullName -notlike "$data\logs\*" } | ForEach-Object { '{0} {1}' -f (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash, $_.FullName }) }
function Test-DataState([string[]]$expected) {
  $diff = @(Compare-Object $expected (Get-DataState))
  $diff | Select-Object -First 10 | ForEach-Object { Write-Log "        $($_.SideIndicator) $($_.InputObject)" }
  $diff.Count -eq 0
}
function Get-Port { (Get-Content "$data\config.json" -Raw | ConvertFrom-Json).port }
function Invoke-Api([string]$method, [string]$path, $body) {
  $p = Get-Port
  $req = @{ Uri = "http://127.0.0.1:$p$path"; Method = $method; WebSession = $script:ws; Headers = @{ Origin = "http://127.0.0.1:$p" }; UseBasicParsing = $true }
  # PowerShell 5.1 sends a POST without body as a form; the server takes JSON

  if ($null -eq $body -and $method -ne 'GET') { $body = @{} }

  if ($null -ne $body) { $req.ContentType = 'application/json; charset=utf-8'; $req.Body = [System.Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 20 -Compress)) }
  Invoke-RestMethod @req
}
function Wait-Health([int]$seconds = 90) {
  for ($i = 0; $i -lt $seconds; $i++) {
    if (Test-Path "$data\config.json") {
      try { $h = Invoke-RestMethod -Uri "http://127.0.0.1:$(Get-Port)/api/health" -UseBasicParsing -TimeoutSec 2; if ($h.ok) { return $h } } catch { Start-Sleep -Milliseconds 0 }
    }
    Start-Sleep -Seconds 1
  }
  return $null
}
# where shortcuts of this name start the app ("Startmenü Desktop Autostart"); those of Tagstep with their own icon file
function Get-Links([string]$name) {
  $menu = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs"
  $shell = New-Object -ComObject WScript.Shell
  $places = [ordered]@{ 'Startmenü' = $menu; 'Desktop' = "$env:USERPROFILE\Desktop"; 'Autostart' = "$menu\Startup" }
  $found = foreach ($p in $places.Keys) {
    $file = "$($places[$p])\$name.lnk"
    if (Test-Path $file) {
      $l = $shell.CreateShortcut($file)
      if ($l.TargetPath -eq $exe -and $l.Arguments -eq $(if ($p -eq 'Autostart') { '--hintergrund' } else { '' }) -and ($name -ne 'Tagstep' -or $l.IconLocation -like '*\tagstep.ico,0')) { $p } else { "$p(falsch)" }
    }
  }
  $found -join ' '
}
# the entries under "Installierte Apps"
function Get-AppEntries { @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | Where-Object { $_.PSChildName -like '{8221321B*' } | ForEach-Object { $_.GetValue('DisplayName') }) }
function Wait-Gone([string]$name, [int]$seconds = 45) {
  for ($i = 0; $i -lt $seconds; $i++) { if (-not (Get-Process $name -ErrorAction SilentlyContinue)) { return $true }; Start-Sleep -Seconds 1 }
  return $false
}
# Windows signature of a program, one line each; freigeben.mjs reads them: name | status | publisher | timestamp
function Write-Signature([string]$file) {
  $s = Get-AuthenticodeSignature -LiteralPath $file
  $by = if ($s.SignerCertificate) { $s.SignerCertificate.GetNameInfo('SimpleName', $false) } else { '-' }
  Write-Log ("SIGNATUR {0} | {1} | {2} | {3}" -f (Split-Path $file -Leaf), $s.Status, $by, $(if ($s.TimeStamperCertificate) { 'Zeitstempel' } else { '-' }))
}
function Install([string]$file, [string]$tasks = 'desktopicon') {
  $p = Start-Process -FilePath "C:\pkg\$file" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/TASKS=$tasks", "/LOG=$out\setup-$(Split-Path $file -Leaf).log" -Wait -PassThru
  return $p.ExitCode
}
# the starter's dialogs (MessageBox, file dialog) by Win32 messages: no focus needed, works without a user at the screen
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Dlg {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr d, int id);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  static string Text(IntPtr h) { var s = new StringBuilder(4096); GetWindowText(h, s, s.Capacity); return s.ToString(); }
  static string Cls(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, s.Capacity); return s.ToString(); }
  static List<IntPtr> Children(IntPtr p) { var r = new List<IntPtr>(); EnumChildWindows(p, (h, l) => { r.Add(h); return true; }, IntPtr.Zero); return r; }
  public static IntPtr Find(int[] pids, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => { uint pid; GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, (int)pid) >= 0 && IsWindowVisible(h) && Cls(h) == "#32770" && Text(h) == title) { found = h; return false; }
      return true; }, IntPtr.Zero);
    return found;
  }
  // every visible dialog, whoever shows it (also Windows itself, e.g. for a program it cannot run)
  public static List<IntPtr> All() {
    var r = new List<IntPtr>();
    EnumWindows((h, l) => { if (IsWindowVisible(h) && Cls(h) == "#32770") r.Add(h); return true; }, IntPtr.Zero);
    return r;
  }
  public static string Title(IntPtr h) { return Text(h); }
  public static bool Visible(IntPtr h) { return IsWindowVisible(h); }
  public static string Static(IntPtr d) { var sb = new StringBuilder(); foreach (var c in Children(d)) if (Cls(c) == "Static") sb.Append(Text(c)).Append(' '); return sb.ToString(); }
  // id 0: the only button (a MessageBox with OK alone)
  public static void Click(IntPtr d, int id) {
    IntPtr b = id != 0 ? GetDlgItem(d, id) : IntPtr.Zero;
    if (id == 0) foreach (var c in Children(d)) if (Cls(c) == "Button") { b = c; id = GetDlgCtrlID(c); break; }
    PostMessage(d, 0x0111, (IntPtr)id, b); // WM_COMMAND, BN_CLICKED
  }
  public static bool SetFileName(IntPtr d, string path) {
    foreach (var c in Children(d)) if (Cls(c) == "Edit" && GetDlgCtrlID(c) == 1148) { SendMessage(c, 0x000C, IntPtr.Zero, path); return true; }
    IntPtr combo = GetDlgItem(d, 1148);
    foreach (var c in Children(combo)) if (Cls(c) == "Edit") { SendMessage(c, 0x000C, IntPtr.Zero, path); return true; }
    return false;
  }
}
'@
function Find-Dialog([string]$title, [int]$seconds = 30) {
  for ($i = 0; $i -lt $seconds * 2; $i++) {
    $pids = [int[]]@(Get-Process LernPilot -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if ($pids.Count) { $h = [Dlg]::Find($pids, $title); if ($h -ne [IntPtr]::Zero) { return $h } }
    Start-Sleep -Milliseconds 500
  }
  throw "Dialog '$title' erschien nicht"
}
function Invoke-DialogButton($window, [int]$id) { [Dlg]::Click($window, $id); Start-Sleep -Seconds 2 }
function Get-DialogText($window) { [Dlg]::Static($window) }

function Login { $script:ws = New-Object Microsoft.PowerShell.Commands.WebRequestSession; Invoke-Api POST '/api/login' @{ password = $password } | Out-Null }
function Get-DayText { ((Invoke-Api GET '/api/days/2026-12-15' $null).doc | ForEach-Object { $_.content.text }) -join ' ' }
function Save-Day([string]$text) {
  $cur = Invoke-Api GET '/api/days/2026-12-15' $null
  $doc = @(@{ id = 'b1'; type = 'paragraph'; props = @{}; content = @(@{ type = 'text'; text = $text; styles = @{} }); children = @() })
  Invoke-Api PUT '/api/days/2026-12-15' @{ format = 4; baseRevision = [long]$cur.revision; doc = $doc; meta = @{} } | Out-Null
}

# for the update tests (test-update.ps1, test-kanalwechsel.ps1)
function Save-Logs {
  Copy-Item "$data\logs\server.log", "$data\logs\update-*.log", "$data\updates\status.json", "$data\updates\setup-fehler.txt" $out -ErrorAction SilentlyContinue
}
function Get-Status { Invoke-Api GET '/api/updates' $null }
function Send-Manifest([string]$dir) {
  $m = [System.IO.File]::ReadAllText("C:\pkg\$dir\manifest-beta.json", [System.Text.Encoding]::UTF8)
  $s = [System.IO.File]::ReadAllText("C:\pkg\$dir\manifest-beta.json.sig")
  Invoke-Api POST '/api/updates/manifest' @{ manifest = $m; signature = $s }
}
function Send-Setup([string]$path) {
  $p = Get-Port
  # -InFile opens the file for writing too, which the read-only C:\pkg refuses
  Invoke-RestMethod -Uri "http://127.0.0.1:$p/api/updates/setup" -Method PUT -Body ([System.IO.File]::ReadAllBytes($path)) -ContentType 'application/vnd.microsoft.portable-executable' -WebSession $script:ws -Headers @{ Origin = "http://127.0.0.1:$p" } -UseBasicParsing
}
# after an install request: the server goes away and a server comes back (the same version or the new one)
# (by the clock: a refused connection to 127.0.0.1 takes about 2 s on Windows)
function Wait-Result([datetime]$since, [int]$seconds = 300, [string]$name = 'warten') {
  $until = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $until) {
    Start-Sleep -Seconds 1
    try { $s = Get-Status } catch { try { Login } catch { Start-Sleep -Milliseconds 0 }; continue }
    if ($s.result -and ([datetime]$s.result.at) -gt $since) { return $s }
  }
  # what is left: processes, the starter's lines, a dialog on the screen; then the app again, so the rest can run
  Save-Screen "kein-ergebnis-$name"
  Write-Log ("        kein Ergebnis nach {0} s; Prozesse: {1}" -f $seconds, ((Get-Process | Where-Object { $_.ProcessName -match 'LernPilot|Tagstep|node|is-' } | ForEach-Object { $_.ProcessName }) -join ', '))
  if (Test-Path "$data\updates\setup-fehler.txt") { Write-Log ("        setup-fehler.txt: {0}" -f (Get-Content "$data\updates\setup-fehler.txt" -Raw)) }
  Get-Content "$data\logs\server.log" -Tail 12 -ErrorAction SilentlyContinue | ForEach-Object { Write-Log "        log: $_" }
  Save-Logs
  Get-Process LernPilot, node -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 2
  if (Test-Path $exe) { Start-Process -FilePath $exe -ArgumentList '--hintergrund'; Wait-Health | Out-Null; try { Login } catch { Start-Sleep -Milliseconds 0 } }
  return $null
}
function Get-Version { (Invoke-RestMethod -Uri "http://127.0.0.1:$(Get-Port)/api/health" -UseBasicParsing -TimeoutSec 5).version }
# a picture made here, stored like a pasted screenshot
function Send-Picture {
  Add-Type -AssemblyName System.Drawing
  $bmp = New-Object System.Drawing.Bitmap 64, 48
  [System.Drawing.Graphics]::FromImage($bmp).Clear([System.Drawing.Color]::SteelBlue)
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $png = $ms.ToArray()
  $script:imgSha = ([System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($png)) -replace '-', '').ToLower()
  $script:imgName = "$imgSha.png"
  $p = Get-Port
  Invoke-RestMethod -Uri "http://127.0.0.1:$p/files/$imgName" -Method PUT -Body $png -ContentType 'image/png' -WebSession $script:ws -Headers @{ Origin = "http://127.0.0.1:$p" } -UseBasicParsing | Out-Null
}
# the entry: a paragraph and the picture (Save-Day would drop the picture)
function Save-Entry([string]$t) {
  $cur = Invoke-Api GET '/api/days/2026-12-15' $null
  $doc = @(
    @{ id = 'b1'; type = 'paragraph'; props = @{}; content = @(@{ type = 'text'; text = $t; styles = @{} }); children = @() },
    @{ id = 'b2'; type = 'image'; props = @{ url = "/files/$imgName"; name = 'bild.png'; caption = 'Testbild'; showPreview = $true; previewWidth = 320 }; content = @(); children = @() }
  )
  Invoke-Api PUT '/api/days/2026-12-15' @{ format = 4; baseRevision = [long]$cur.revision; doc = $doc; meta = @{} } | Out-Null
}
# the entry of 2026-12-15 has this text, and its picture is the one sent, byte by byte
function Test-Data([string]$expected = $text) {
  $day = Invoke-Api GET '/api/days/2026-12-15' $null
  $t = $day.doc[0].content[0].text
  $img = @($day.doc | Where-Object { $_.type -eq 'image' })[0].props.url
  $p = Get-Port
  $tmp = "$env:TEMP\bild-check.png"
  Remove-Item $tmp -ErrorAction SilentlyContinue
  try { Invoke-WebRequest -Uri "http://127.0.0.1:$p/files/$imgName" -WebSession $script:ws -UseBasicParsing -OutFile $tmp } catch { Write-Log "        Bild: $($_.Exception.Message)" }
  $h = if (Test-Path $tmp) { (Get-FileHash -Algorithm SHA256 $tmp).Hash.ToLower() } else { '' }
  $ok = $t -eq $expected -and $img -eq "/files/$imgName" -and $h -eq $imgSha
  if (-not $ok) { Write-Log "        Text '$t', Bild im Eintrag '$img', Bild-SHA $h" }
  $ok
}
