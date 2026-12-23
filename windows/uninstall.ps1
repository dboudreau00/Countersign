#Requires -Version 5.1
<#
.SYNOPSIS
  Removes the Countersign Windows service and its program files.

.DESCRIPTION
  Keeps %ProgramData%\Countersign (settings, API key, knowledge base, logs) unless you pass
  -RemoveData, so a reinstall picks up where this one left off.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:ProgramFiles 'Countersign'),
  [string]$ServiceName = 'Countersign',
  [switch]$RemoveData
)
$ErrorActionPreference = 'Stop'
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'ERROR: Run this from an elevated PowerShell (Run as administrator).' -ForegroundColor Red; exit 1
}

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svc) {
  if ($svc.Status -ne 'Stopped') { Stop-Service -Name $ServiceName -Force; $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30)) }
  & sc.exe delete $ServiceName | Out-Null
  Write-Host "Removed service $ServiceName."
}
Get-NetFirewallRule -DisplayName "Countersign ($ServiceName) TCP *" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if (Test-Path $InstallDir) { Remove-Item -Recurse -Force $InstallDir; Write-Host "Removed $InstallDir." }

$data = Join-Path $env:ProgramData 'Countersign'
if ($RemoveData) {
  if (Test-Path $data) { Remove-Item -Recurse -Force $data; Write-Host "Removed $data (settings, API key, knowledge base, logs)." }
} elseif (Test-Path $data) {
  Write-Host "Kept $data (settings, API key, knowledge base, logs). Pass -RemoveData to delete it."
}
