# The Work Remote app's PATH entry (scripts/remote-installer.nsh). The same as work-path.ps1 (the full Work System's), but its marker is
# its own, so installing or removing one of the two never changes the other's entry.
param(
  [Parameter(Mandatory=$true)][ValidateSet('Install','Uninstall')][string]$Action,
  [Parameter(Mandatory=$true)][string]$InstallDir
)
$ErrorActionPreference = 'Stop'
$envKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
if (-not $envKey) { throw 'Cannot open the user environment registry key.' }
try {
  $rawPath = $envKey.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $parts = @($rawPath -split ';' | Where-Object { $_ -ne '' })
  $markerKey = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Software\MDFX03\WorkRemote\Installer')
  try {
    $added = $markerKey.GetValue('PathAdded', '')
    if ($Action -eq 'Install') {
      $exists = @($parts | Where-Object { $_.TrimEnd('\') -ieq $InstallDir.TrimEnd('\') }).Count -gt 0
      if (-not $exists) {
        $parts += $InstallDir
        $envKey.SetValue('Path', ($parts -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
        $markerKey.SetValue('PathAdded', $InstallDir)
      }
    } elseif ($added -and $added.TrimEnd('\') -ieq $InstallDir.TrimEnd('\')) {
      $parts = @($parts | Where-Object { $_.TrimEnd('\') -ine $InstallDir.TrimEnd('\') })
      $envKey.SetValue('Path', ($parts -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
      $markerKey.DeleteValue('PathAdded', $false)
    }
  } finally { $markerKey.Close() }
  # Uninstalled: its marker key goes too once empty, and each parent with nothing else in it (3.0).
  if ($Action -eq 'Uninstall') {
    foreach ($k in @('Software\MDFX03\WorkRemote\Installer', 'Software\MDFX03\WorkRemote', 'Software\MDFX03')) {
      $sub = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($k)
      if (-not $sub) { continue }
      $empty = $sub.ValueCount -eq 0 -and $sub.SubKeyCount -eq 0
      $sub.Close()
      if ($empty) { [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($k, $false) }
    }
  }
} finally { $envKey.Close() }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WorkEnvironmentNotify {
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, UIntPtr w, string l, uint flags, uint timeout, out UIntPtr result);
}
'@
$result = [UIntPtr]::Zero
[void][WorkEnvironmentNotify]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
