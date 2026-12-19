@echo off
rem Double-click this on the shop computer. Makes the "Narayana Billing" and "Narayana Labels" shortcuts.
rem For another address:  printer-shortcuts.bat https://narayana-crm-source.vercel.app/
if "%~1"=="" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0printer-shortcuts.ps1"
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0printer-shortcuts.ps1" -Url "%~1"
)
