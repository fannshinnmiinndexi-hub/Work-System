# Work System's uninstall cleanup. The uninstaller (scripts/installer.nsh) runs it before it deletes
# the program files, after the memory system's own cleanup (memory-uninstall.py). It removes what
# Work System made outside its folder: its EasyTier, the Windows Firewall rules for it, the
# installer's caches, the apps' notification settings and its start at sign-in. With -RemoveData it also deletes the
# apps' data, and the Claude modes and commands made in Work. It never touches memory folders or the
# user's own files, and it removes a command it wrote only if that file is unchanged.
# -StopEasyTierOnly is for setup, before it replaces the files of an earlier version.
# Folders are taken from APPDATA, LOCALAPPDATA and USERPROFILE, so tests can point them elsewhere.
param(
  [Parameter(Mandatory = $true)][string]$InstallDir,
  [switch]$RemoveData,
  [switch]$StopEasyTierOnly,
  [ValidateSet('ask', 'skip')][string]$Firewall = 'skip',
  [string]$NotificationKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings',
  [string]$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
  [string]$ApprovedKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3
$script:failed = $false

function Fail([string]$what, $err) { Write-Output "Could not remove ${what}: $($err.Exception.Message)"; $script:failed = $true }
if (-not [IO.Path]::IsPathRooted($InstallDir)) { throw 'InstallDir must be an absolute path.' }
$install = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')

# EasyTier started from this installation (one left by a Work that crashed keeps its files locked).
# Another EasyTier on the PC is not ours and keeps running.
$easytier = $install + '\resources\easytier\'
foreach ($p in @(Get-Process -Name 'easytier-core' -ErrorAction SilentlyContinue)) {
  $path = $null
  try { $path = $p.Path } catch {}
  if ($path -and $path.StartsWith($easytier, [StringComparison]::OrdinalIgnoreCase)) {
    try { Stop-Process -Id $p.Id -Force; $p.WaitForExit(5000) | Out-Null; Write-Output "Stopped Work System's EasyTier (process $($p.Id))." }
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
$userHome = Folder 'USERPROFILE'
# Only .NET and the core cmdlets: a PSModulePath meant for PowerShell 7 can hide Windows PowerShell's modules.
function Hash([string]$file) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { -join ($sha.ComputeHash([IO.File]::ReadAllBytes($file)) | ForEach-Object { $_.ToString('x2') }) } finally { $sha.Dispose() }
}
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

# The installer's caches: electron-builder keeps a copy of each setup it ran, for this suite and the
# apps it replaced.
foreach ($name in 'work-suite-updater', 'work-updater', 'mini-browser-updater', 'claude-workspace-updater') {
  Remove-Folder (Join-Path $local $name) "the setup cache $name"
}

# Windows' notification settings for the three apps.
foreach ($id in 'local.claude-workspace', 'local.mini-browser', 'local.dreaming') {
  $key = Join-Path $NotificationKey $id
  if (Test-Path -LiteralPath $key) {
    try { Remove-Item -LiteralPath $key -Recurse -Force; Write-Output "Removed the notification settings for $id." } catch { Fail "the notification settings for $id" $_ }
  }
}

# Start at sign-in (work/electron/sign-in.cjs, the installer's tick): this installation's value only, and
# what Task Manager kept about it.
$signIn = '"' + $install + '\Work.exe" --sign-in'
$value = $null
try { $value = (Get-ItemProperty -LiteralPath $RunKey -Name 'MDFX03.Work' -ErrorAction Stop).'MDFX03.Work' } catch {}
if ($value -and $value -ieq $signIn) {
  try {
    Remove-ItemProperty -LiteralPath $RunKey -Name 'MDFX03.Work'
    if (Test-Path -LiteralPath $ApprovedKey) { Remove-ItemProperty -LiteralPath $ApprovedKey -Name 'MDFX03.Work' -ErrorAction SilentlyContinue }
    Write-Output 'Removed the start at sign-in.'
  } catch { Fail 'the start at sign-in' $_ }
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
      Write-Output "Removed $($mine.Count) Windows Firewall rules for Work System's EasyTier."
    }
  } catch { Fail 'the Windows Firewall rules for Work System (remove them in Windows Defender Firewall, Allowed apps)' $_ }
}

if ($RemoveData) {
  Remove-Folder (Join-Path $roaming 'WorkSpace') "Work's data"
  Remove-Folder (Join-Path $roaming 'Mini Browser') "MiniBrowser's data"
  Remove-Folder (Join-Path $roaming 'Dreaming') "Dreaming's data"
  Remove-Folder (Join-Path $local 'Dreaming') "Dreaming's window data"
  Remove-Folder (Join-Path $roaming 'Claude Workspace') "the data of Claude Workspace (Work before 1.0)"

  # The Claude manager's modes and commands (work/electron/claude-manager.cjs): the modes saved in
  # Work, the commands it recorded with their SHA-256 (only while unchanged), and its manifest.
  # Its other files in .claude\modes, and the commands made by hand, stay.
  $modes = Join-Path $userHome '.claude\modes'
  $manifest = Join-Path $modes 'manager-modes.json'
  if ([IO.File]::Exists($manifest)) {
    try {
      $index = [IO.File]::ReadAllText($manifest) | ConvertFrom-Json
      # The manager's own rule for names (checkName), so nothing here can name another folder.
      $valid = { param($n) $n -is [string] -and $n.Length -le 64 -and $n -cmatch '^[a-z0-9]+(-[a-z0-9]+)*$' }
      $commands = @(); if ($index.PSObject.Properties['commands']) { $commands = @($index.commands) }
      $saved = @(); if ($index.PSObject.Properties['saved']) { $saved = @($index.saved) }
      foreach ($c in $commands) {
        if (-not (& $valid $c.name) -or $c.hash -isnot [string]) { continue }
        $file = Join-Path $userHome ('.local\bin\' + $c.name + '.cmd')
        if ([IO.File]::Exists($file) -and (Hash $file) -eq $c.hash.ToLowerInvariant()) {
          [IO.File]::Delete($file); Write-Output "Removed the command $($c.name)."
        }
      }
      foreach ($s in $saved) { if (& $valid $s.id) { Remove-Folder (Join-Path $modes $s.id) "the mode $($s.id)" } }
      [IO.File]::Delete($manifest)
      Write-Output 'Removed the Claude manager''s list of modes and commands.'
    } catch { Fail "the Claude manager's modes ($manifest)" $_ }
  }
}

# Empty folders the memory system's receipts left (memory-uninstall.py removes the receipts).
$receipts = Join-Path $userHome '.work-system'
foreach ($dir in @(Join-Path $receipts 'registrations'), $receipts) {
  try {
    if ([IO.Directory]::Exists($dir)) {
      foreach ($sub in [IO.Directory]::GetDirectories($dir)) { if (-not [IO.Directory]::EnumerateFileSystemEntries($sub).GetEnumerator().MoveNext()) { [IO.Directory]::Delete($sub) } }
      if (-not [IO.Directory]::EnumerateFileSystemEntries($dir).GetEnumerator().MoveNext()) { [IO.Directory]::Delete($dir) }
    }
  } catch {}
}
if ($script:failed) { exit 2 }
exit 0
