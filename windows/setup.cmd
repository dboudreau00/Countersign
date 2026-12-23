@echo off
rem Opens the Countersign setup window. It asks for administrator rights.
start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0setup.ps1"
