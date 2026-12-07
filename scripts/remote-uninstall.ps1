# The Work Remote app's uninstall cleanup (scripts/remote-installer.nsh runs it before it deletes the
# program files). A small cousin of work-uninstall.ps1, and it touches nothing of the full Work System:
# only this installation's EasyTier, the Windows Firewall rules for programs under this install
# folder, Work Remote's setup cache and notification settings, and, with -RemoveData, its own data
# folder (%APPDATA%\Work Remote). -StopEasyTierOnly is for setup, before it replaces the files.
# Folders are taken from APPDATA and LOCALAPPDATA, so tests can point them elsewhere.
param(
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [switch]$RemoveData,
  [switch]$StopEasyTierOnly,
  [ValidateSet('ask', 'skip')][string]$Firewall = 'skip',
  [string]$NotificationKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3
$script:failed = $false

function Fail([string]$what, $err) { Write-Output "Could not remove ${what}: $($err.Exception.Message)"; $script:failed = $true }
if (-not [IO.Path]::IsPathRooted($InstallDir)) { throw 'InstallDir must be an absolute path.' }
$install = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')

# EasyTier started from this installation (one left by a Work Remote that crashed keeps its files
# locked). Another EasyTier on the PC, the full Work System's included, is not ours and keeps running.
$easytier = $install + '\resources\easytier\'
foreach ($p in @(Get-Process -Name 'easytier-core' -ErrorAction SilentlyContinue)) {
  $path = $null
  try { $path = $p.Path } catch {}
  if ($path -and $path.StartsWith($easytier, [StringComparison]::OrdinalIgnoreCase)) {
    try { Stop-Process -Id $p.Id -Force; $p.WaitForExit(5000) | Out-Null; Write-Output "Stopped Work Remote's EasyTier (process $($p.Id))." }
    catch { Fail "EasyTier process $($p.Id)" $_ }
  }
}
if ($StopEasyTierOnly) { exit 0 }

function Folder([string]$name) {
  $value = [Environment]::GetEnvironmentVariable($name)
  if (-not $value -or -not [IO.Path]::IsPathRooted($value) -or -not [IO.Directory]::Exists($value)) { throw "$name does not name a folder." }
  [IO.Path]::GetFullPath($value).TrimEnd('\')
}
$roaming = Folder 'APPDATA'
$local = Folder 'LOCALAPPDATA'
$long = { param($p) if ($p.StartsWith('\\?\')) { $p } elseif ($p.StartsWith('\\')) { '\\?\UNC\' + $p.Substring(2) } else { '\\?\' + $p } }

# Deletes a folder and what is in it. A link inside (junction or symbolic link) is removed itself;
# what it points to is never entered. Read-only files are deleted too.
function Remove-Tree([string]$path) {
  $dir = New-Object IO.DirectoryInfo (& $long $path)
  if (-not $dir.Exists) { return }
  if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { $dir.Delete(); return }
  foreach ($entry in $dir.EnumerateFileSystemInfos()) {
    if ($entry -is [IO.DirectoryInfo]) { Remove-Tree $entry.FullName }
    else { $entry.Attributes = [IO.FileAttributes]::Normal; $entry.Delete() }
  }
  $dir.Attributes = [IO.FileAttributes]::Directory
  $dir.Delete()
}
function Remove-Folder([string]$path, [string]$what) {
  if (-not [IO.Directory]::Exists($path)) { return }
  try { Remove-Tree $path; Write-Output "Removed $what ($path)." } catch { Fail "$what ($path)" $_ }
}

# The installer's copy of its setup (electron-builder keeps one under the package name).
Remove-Folder (Join-Path $local 'work-remote-updater') 'the setup cache work-remote-updater'

# Windows' notification settings for Work Remote.
$key = Join-Path $NotificationKey 'local.mdfx03.work-remote'
if (Test-Path -LiteralPath $key) {
  try { Remove-Item -LiteralPath $key -Recurse -Force; Write-Output 'Removed the notification settings for Work Remote.' } catch { Fail 'the notification settings for Work Remote' $_ }
}

# Firewall rules Windows made when someone allowed this installation's EasyTier. Removing them needs
# administrator rights, so Windows asks; declining leaves them, and says so.
if ($Firewall -eq 'ask') {
  try {
    Import-Module (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules\NetSecurity\NetSecurity.psd1')
    $mine = @(Get-NetFirewallApplicationFilter -ErrorAction Stop | Where-Object { $_.Program -and $_.Program.StartsWith($install + '\', [StringComparison]::OrdinalIgnoreCase) })
    if ($mine.Count) {
      $quoted = "'" + ($install + '\').Replace("'", "''") + "'"
      $command = "Import-Module (Join-Path `$env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules\NetSecurity\NetSecurity.psd1'); " +
        "Get-NetFirewallApplicationFilter | Where-Object { `$_.Program -and `$_.Program.StartsWith($quoted, [StringComparison]::OrdinalIgnoreCase) } | Get-NetFirewallRule | Remove-NetFirewallRule"
      $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
      $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
      Start-Process -FilePath $shell -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded -Verb RunAs -WindowStyle Hidden -Wait
      $left = @(Get-NetFirewallApplicationFilter -ErrorAction Stop | Where-Object { $_.Program -and $_.Program.StartsWith($install + '\', [StringComparison]::OrdinalIgnoreCase) })
      if ($left.Count) { throw "$($left.Count) rules are still there" }
      Write-Output "Removed $($mine.Count) Windows Firewall rules for Work Remote's EasyTier."
    }
  } catch { Fail 'the Windows Firewall rules for Work Remote (remove them in Windows Defender Firewall, Allowed apps)' $_ }
}

# Work Remote's own data: its saved logins, its Work network and its window settings. The full Work
# System's folders (WorkSpace, Mini Browser, Dreaming) are never touched here.
if ($RemoveData) { Remove-Folder (Join-Path $roaming 'Work Remote') "Work Remote's data" }
if ($script:failed) { exit 2 }
exit 0
