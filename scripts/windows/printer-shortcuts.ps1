# Narayana CRM: two desktop shortcuts so bills and barcode labels go to different printers.
#
#   Narayana Billing : bills print straight to the bill printer (Xprinter XP-80), no print box.
#                      This window refuses to print labels.
#   Narayana Labels  : opens the Barcode labels screen with the normal print box; choose the
#                      label printer (TSC) once and Chrome remembers it. Refuses to print bills.
#
# Why two windows: a web page cannot choose a printer. Chrome started with --kiosk-printing sends
# EVERY print (bills and labels) to the default printer. So each printer gets its own Chrome window,
# each with its own small Chrome profile folder.
#
# Safe to run again. It deletes nothing. It stops if the shop's database cannot be reached, because a
# new Chrome window must load the shop's data from the server (lesson from the 30 Nov incident).
param([string]$Url = 'https://narayana.grovexmarketing.com/')

$ErrorActionPreference = 'Stop'
$base = $Url.TrimEnd('/')

# 1. the shop's database must be reachable before new windows are made
Write-Host "Checking the shop database at $base ..."
try {
  $h = Invoke-RestMethod -UseBasicParsing -TimeoutSec 20 -Uri "$base/api/health"
  if (-not $h.ok) { throw 'database not ok' }
  Write-Host 'Database OK.' -ForegroundColor Green
} catch {
  Write-Host 'STOP: the shop database is not reachable, so new windows would open empty.' -ForegroundColor Red
  Write-Host 'Check the internet, open the CRM in the normal Chrome to confirm it shows "Central database - saved", then run this again.'
  pause; exit 1
}

# 2. Chrome
$chrome = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $chrome) { Write-Host 'Google Chrome was not found. Install Chrome and run this again.' -ForegroundColor Red; pause; exit 1 }

# 3. make the bill printer the Windows default, because the Billing window prints to the default printer
$printers = @(Get-CimInstance Win32_Printer | Sort-Object Name)
Write-Host ''
Write-Host 'Printers on this computer:'
for ($i = 0; $i -lt $printers.Count; $i++) {
  $mark = if ($printers[$i].Default) { '  (default now)' } else { '' }
  Write-Host ("  {0}. {1}{2}" -f ($i + 1), $printers[$i].Name, $mark)
}
$guess = $printers | Where-Object { $_.Name -match 'XP-?80|Xprinter|Rocket|POS|80mm|Receipt' } | Select-Object -First 1
$prompt = 'Type the number of the BILL printer (XP-80)'
if ($guess) { $prompt += " and press Enter, or just press Enter for: $($guess.Name)" }
$ans = Read-Host $prompt
$bill = if ($ans -match '^\d+$' -and [int]$ans -ge 1 -and [int]$ans -le $printers.Count) { $printers[[int]$ans - 1] } elseif (-not $ans -and $guess) { $guess } else { $null }
if ($bill) {
  # stop Windows from switching the default printer to "the last one used"
  Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Windows' -Name 'LegacyDefaultPrinterMode' -Value 1 -Type DWord -ErrorAction SilentlyContinue
  Invoke-CimMethod -InputObject $bill -MethodName SetDefaultPrinter | Out-Null
  Write-Host "Default printer is now: $($bill.Name)" -ForegroundColor Green
} else {
  Write-Host 'Default printer not changed. Make sure the bill printer is the Windows default printer.' -ForegroundColor Yellow
}

# 4. the two shortcuts
$desk = [Environment]::GetFolderPath('Desktop')
$sh = New-Object -ComObject WScript.Shell
function Make($name, $a) {
  $lnk = $sh.CreateShortcut((Join-Path $desk "$name.lnk"))
  $lnk.TargetPath = $chrome
  $lnk.Arguments = $a
  $lnk.WorkingDirectory = Split-Path $chrome
  $lnk.IconLocation = "$chrome,0"
  $lnk.Description = $name
  $lnk.Save()
  Write-Host "Made: $name" -ForegroundColor Green
}
$billDir  = Join-Path $env:LOCALAPPDATA 'NarayanaCRM\billing'
$labelDir = Join-Path $env:LOCALAPPDATA 'NarayanaCRM\labels'
Make 'Narayana Billing' "--kiosk-printing --user-data-dir=`"$billDir`" --app=$base/?printer=bills#/billing"
Make 'Narayana Labels'  "--user-data-dir=`"$labelDir`" --app=$base/?printer=labels#/labels"

Write-Host ''
Write-Host 'Done. Next:'
Write-Host '  1. Close every Chrome window. Delete any OLD Chrome shortcut that has --kiosk-printing.'
Write-Host '  2. Open "Narayana Billing", log in, make a test bill and print it: it must come out on the bill printer.'
Write-Host '  3. Open "Narayana Labels", log in, print one label. In the print box set Destination to the TSC label printer (once).'
pause
