# Puts entries back from the Recycle Bin to where they were deleted from (Work's undo of Delete).
# Paths are joined with "|", which no Windows path can contain.
param([Parameter(Mandatory = $true)][string]$Paths)
$ErrorActionPreference = 'Stop'
$items = @((New-Object -ComObject Shell.Application).Namespace(10).Items())
foreach ($p in ($Paths -split '\|')) {
  if (-not $p -or (Test-Path -LiteralPath $p)) { continue }
  $dir = Split-Path $p -Parent; $name = Split-Path $p -Leaf
  # The newest entry with that name from that folder, in case it was deleted more than once.
  $hit = $items | Where-Object { $_.ExtendedProperty('System.Recycle.DeletedFrom') -eq $dir -and $_.ExtendedProperty('System.FileName') -eq $name } |
    Sort-Object { $_.ExtendedProperty('System.Recycle.DateDeleted') } -Descending | Select-Object -First 1
  if ($hit) { $hit.InvokeVerb('undelete') }
}
