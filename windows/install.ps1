#Requires -Version 5.1
<#
.SYNOPSIS
  Installs Countersign (web app + answer engine) as a Windows service.

.DESCRIPTION
  Copies the app to -InstallDir, compiles the service host with the C# compiler that ships
  with Windows, and registers a service that runs as LocalService, starts with Windows and
  restarts Node if it exits. Settings, including the API key, go to
  %ProgramData%\Countersign\service.env, readable only by Administrators, SYSTEM and the
  service. The knowledge base lives in %ProgramData%\Countersign\kb.

  Needs Node.js 18 or later. If it is missing, the script offers to install it with winget.

  Run from an elevated PowerShell. Re-running it upgrades in place and keeps service.env
  and the knowledge base unless you pass new values. setup.cmd shows the same settings in a
  window and runs this script with them.

.EXAMPLE
  .\install.ps1
  Local use only: http://127.0.0.1:8790, prompts for the Anthropic API key.

.EXAMPLE
  .\install.ps1 -Provider gemini
  The same with Google Gemini: prompts for the Gemini API key.

.EXAMPLE
  .\install.ps1 -Listen 0.0.0.0 -Port 8790 -OpenFirewall
  For a team: listens on the network, generates a team token, opens the port.

.EXAMPLE
  .\install.ps1 -ApiKey (Read-Host 'New API key' -AsSecureString)
  Replaces the saved key for the current provider, which a plain re-run keeps.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:ProgramFiles 'Countersign'),
  [string]$Listen = '127.0.0.1',
  [ValidateRange(1, 65535)][int]$Port = 8790,
  [string]$ServiceName = 'Countersign',
  [ValidateSet('', 'claude', 'gemini')][string]$Provider = '',
  [string]$Model = '',
  [string]$Token = '',
  [SecureString]$ApiKey,
  [switch]$OpenFirewall,
  [switch]$SkipApiKey,
  [switch]$InstallNode      # install Node.js with winget if it is missing, without asking
)
$ErrorActionPreference = 'Stop'
$Source = Split-Path -Parent $PSScriptRoot
$DataDir = Join-Path $env:ProgramData 'Countersign'
$EnvFile = Join-Path $DataDir 'service.env'

function Fail([string]$msg) { Write-Host "ERROR: $msg" -ForegroundColor Red; exit 1 }
function ConvertTo-PlainText([SecureString]$secure) {
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}
# service.env is KEY=VALUE lines: a value with a line break would add settings of its own
$unsafe = '[\s\x00-\x1f]'
foreach ($pair in @(@('-Listen', $Listen), @('-Model', $Model), @('-Token', $Token))) {
  if ($pair[1] -match $unsafe) { Fail "$($pair[0]) must not contain spaces or line breaks." }
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Fail 'Run this from an elevated PowerShell (Run as administrator).'
}

# --- Node 18 or later -------------------------------------------------------------------
function Find-Node {
  $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  # installed after this window was opened, so not on its PATH yet
  $usual = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path $usual) { return $usual }
}
$node = Find-Node
if (-not $node -and (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
  if (-not $InstallNode) { $InstallNode = (Read-Host 'Node.js is not installed. Install it now with winget? [Y/n]') -notmatch '^\s*n' }
  if ($InstallNode) {
    Write-Host 'Installing Node.js LTS with winget...'
    & winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget --scope machine --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | ForEach-Object { Write-Host "  $_" }
    $node = Find-Node
  }
}
if (-not $node) { Fail 'Node.js 18 or later is required. Install it from https://nodejs.org, then run this again.' }
# parse `node -v`: Windows PowerShell strips the inner quotes of a `node -p` script
$nodeVersion = "$(& $node -v)".Trim()
if ($nodeVersion -notmatch '^v(\d+)\.') { Fail "Could not read the Node.js version from $node." }
if ([int]$Matches[1] -lt 18) { Fail "Node.js 18 or later is required; found $nodeVersion." }

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { Fail "The .NET Framework 4 C# compiler was not found at $csc." }

foreach ($f in 'index.html', 'engine.js', 'server.js', 'windows\CountersignService.cs') {
  if (-not (Test-Path (Join-Path $Source $f))) { Fail "$f is missing from $Source." }
}

$loopback = $Listen -in @('127.0.0.1', '::1', 'localhost')

# --- stop an existing install before replacing its files ---------------------------------
$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existing -and $existing.Status -ne 'Stopped') {
  Write-Host "Stopping $ServiceName..."
  Stop-Service -Name $ServiceName -Force
  $existing.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
}

# --- program files ------------------------------------------------------------------------
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
foreach ($f in 'index.html', 'engine.js', 'server.js', 'LICENSE') {
  $from = Join-Path $Source $f
  if (Test-Path $from) { Copy-Item -Force $from $InstallDir }
}
# The page's libraries, checked against their SHA-384, go beside the program, so people who
# open Countersign need no access to a CDN. A copy in the download itself is used first.
$libDir = Join-Path $InstallDir 'lib'
if (Test-Path (Join-Path $Source 'lib')) { Copy-Item -Recurse -Force (Join-Path $Source 'lib') $InstallDir }
$env:LIB_DIR = $libDir
$ErrorActionPreference = 'Continue'      # else Windows PowerShell ends the script on the first line node writes to stderr
$fetched = & $node (Join-Path $InstallDir 'server.js') --fetch-libs 2>&1
$ErrorActionPreference = 'Stop'
if ($LASTEXITCODE -ne 0) {
  Write-Host "Some page libraries could not be fetched, so browsers will ask the CDNs for them:" -ForegroundColor Yellow
  $fetched | ForEach-Object { Write-Host "  $_" }
}
$exe = Join-Path $InstallDir 'CountersignService.exe'
$cscArgs = @('/nologo', '/optimize+', '/target:exe', "/out:$exe", '/reference:System.ServiceProcess.dll')
$icon = Join-Path $Source 'docs\brand\countersign.ico'
if (Test-Path $icon) { $cscArgs += "/win32icon:$icon" }
$out = & $csc @cscArgs (Join-Path $Source 'windows\CountersignService.cs') 2>&1
if ($LASTEXITCODE -ne 0) { Fail "Could not compile the service host:`n$out" }

# --- data folder: Administrators and SYSTEM own it, nobody else reads it. The service reads
# its settings (service.env) but cannot change them, and writes only kb\ and logs\.
$account = 'NT AUTHORITY\LocalService'
foreach ($d in $DataDir, (Join-Path $DataDir 'kb'), (Join-Path $DataDir 'logs')) { New-Item -ItemType Directory -Force -Path $d | Out-Null }
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
$none = [System.Security.AccessControl.PropagationFlags]::None
foreach ($who in 'BUILTIN\Administrators', 'NT AUTHORITY\SYSTEM') {
  $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($who, 'FullControl', $inherit, $none, 'Allow')))
}
$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($account, 'ReadAndExecute', $inherit, $none, 'Allow')))
Set-Acl -Path $DataDir -AclObject $acl
foreach ($d in Get-ChildItem -Path $DataDir -Recurse -Force) {
  $child = Get-Acl -Path $d.FullName
  $child.SetAccessRuleProtection($false, $false)
  Set-Acl -Path $d.FullName -AclObject $child
}
foreach ($d in (Join-Path $DataDir 'kb'), (Join-Path $DataDir 'logs')) {
  $writable = Get-Acl -Path $d
  $writable.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($account, 'Modify', $inherit, $none, 'Allow')))
  Set-Acl -Path $d -AclObject $writable
}

# --- settings -------------------------------------------------------------------------------
$settings = [ordered]@{}
if (Test-Path $EnvFile) {
  foreach ($line in Get-Content $EnvFile) {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') { $settings[$Matches[1]] = $Matches[2].Trim() }
  }
}
$settings['HOST'] = $Listen
$settings['PORT'] = "$Port"
$settings['KB_DIR'] = Join-Path $DataDir 'kb'
$settings['DATA_FILE'] = Join-Path $DataDir 'countersign-data.json'
$settings['LIB_DIR'] = $libDir
# a model name belongs to one provider: switching without -Model falls back to the new default
$previous = if ($settings['PROVIDER']) { $settings['PROVIDER'] } else { 'claude' }
if ($Provider -and $Provider -ne $previous) { $settings.Remove('MODEL') }
$settings['PROVIDER'] = if ($Provider) { $Provider } else { $previous }
$keyVar = if ($settings['PROVIDER'] -eq 'gemini') { 'GEMINI_API_KEY' } else { 'ANTHROPIC_API_KEY' }
$keyName = if ($keyVar -eq 'GEMINI_API_KEY') { 'Gemini' } else { 'Anthropic' }
if ($Model) { $settings['MODEL'] = $Model }
if ($Token) { $settings['COUNTERSIGN_TOKEN'] = $Token }
if (-not $loopback -and -not $settings['COUNTERSIGN_TOKEN']) {
  $bytes = New-Object byte[] 24
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $settings['COUNTERSIGN_TOKEN'] = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
  $newToken = $true
}
$plain = $null
if ($ApiKey -and $ApiKey.Length -gt 0) {
  $plain = ConvertTo-PlainText $ApiKey
} elseif (-not $settings[$keyVar] -and -not $SkipApiKey) {
  $plain = ConvertTo-PlainText (Read-Host "$keyName API key (input hidden; Enter to add it later)" -AsSecureString)
}
if ($plain) {
  $plain = $plain.Trim()
  if ($plain -match $unsafe) { Fail 'The API key must not contain spaces or line breaks.' }
  $settings[$keyVar] = $plain
}
$plain = $null
$lines = @('# Countersign service settings. Restart the service after editing:', "#   Restart-Service $ServiceName")
foreach ($k in $settings.Keys) { $lines += "$k=$($settings[$k])" }
[IO.File]::WriteAllLines($EnvFile, [string[]]$lines, (New-Object Text.UTF8Encoding($false)))

# --- the service ------------------------------------------------------------------------------
$bin = "`"$exe`" `"$node`" `"$(Join-Path $InstallDir 'server.js')`" `"$DataDir`""
if (-not $existing) {
  New-Service -Name $ServiceName -BinaryPathName $bin -DisplayName 'Countersign RFP Studio' `
    -Description 'Countersign web app and answer engine on one port.' -StartupType Automatic | Out-Null
} else {
  Set-Service -Name $ServiceName -StartupType Automatic
}
# through CIM: Windows PowerShell drops sc.exe's empty password argument and mangles the
# quotes inside binPath
$change = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'" |
  Invoke-CimMethod -MethodName Change -Arguments @{ PathName = $bin; StartName = $account; StartPassword = '' }
if ($change.ReturnValue -ne 0) { Fail "Could not set the service account to $account (error $($change.ReturnValue))." }
& sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/5000/restart/30000 | Out-Null

$rule = "Countersign ($ServiceName) TCP $Port"
Get-NetFirewallRule -DisplayName "Countersign ($ServiceName) TCP *" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if ($OpenFirewall -and -not $loopback) {
  New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Domain, Private | Out-Null
}

Start-Service -Name $ServiceName
$anyAddress = $Listen -in @('0.0.0.0', '::')
$hostForUrl = if ($loopback) { '127.0.0.1' } elseif ($anyAddress) { $env:COMPUTERNAME } else { $Listen }
# bound to one specific address, the service does not answer on 127.0.0.1
$probe = if ($loopback -or $anyAddress) { '127.0.0.1' } elseif ($Listen.Contains(':')) { "[$Listen]" } else { $Listen }
$health = $null
for ($i = 0; $i -lt 20 -and -not $health; $i++) {
  Start-Sleep -Milliseconds 500
  try { $health = Invoke-RestMethod -Uri "http://${probe}:$Port/health" -TimeoutSec 2 } catch { }
}
if (-not $health) { Fail "The service did not answer on port $Port. See $(Join-Path $DataDir 'logs\service.log')." }

Write-Host ''
Write-Host "Countersign is running: http://${hostForUrl}:$Port" -ForegroundColor Green
Write-Host "  Service:    $ServiceName (LocalService, automatic start)"
Write-Host "  Provider:   $($health.provider), model $($health.model)"
Write-Host "  Settings:   $EnvFile"
Write-Host "  Knowledge:  $(Join-Path $DataDir 'kb')"
Write-Host "  Log:        $(Join-Path $DataDir 'logs\service.log')"
if (-not $settings[$keyVar]) { Write-Host "  No API key yet: add $keyVar to service.env, then Restart-Service $ServiceName" -ForegroundColor Yellow }
if ($settings['COUNTERSIGN_TOKEN']) {
  Write-Host "  Team token: in service.env (COUNTERSIGN_TOKEN). Each user enters it once per session in Settings." -ForegroundColor Yellow
  if ($newToken) { Write-Host '              A new token was generated for this install.' }
}
if (-not $loopback -and -not $OpenFirewall) { Write-Host "  Firewall unchanged: pass -OpenFirewall, or allow TCP $Port yourself." }
