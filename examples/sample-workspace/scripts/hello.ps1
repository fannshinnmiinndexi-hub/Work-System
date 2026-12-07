Write-Host "Hello from PowerShell $($PSVersionTable.PSVersion)"
Get-ChildItem ..\memory | Select-Object -First 5
