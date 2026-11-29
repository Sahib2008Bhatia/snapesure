# Creates "Snapesure" and "Stop Snapesure" shortcuts in this folder (copy them to your desktop).
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pyw = Join-Path $dir '.venv\Scripts\pythonw.exe'
$ws = New-Object -ComObject WScript.Shell
foreach ($s in @(
    @{ name = 'Snapesure';      args = '';        desc = 'Open Snapesure (starts the server if needed)' },
    @{ name = 'Stop Snapesure'; args = ' --stop'; desc = 'Stop the Snapesure server and free the GPU' })) {
  $lnk = $ws.CreateShortcut((Join-Path $dir "$($s.name).lnk"))
  $lnk.TargetPath = $pyw
  $lnk.Arguments = '"' + (Join-Path $dir 'launch.pyw') + '"' + $s.args
  $lnk.WorkingDirectory = $dir
  $lnk.IconLocation = (Join-Path $dir 'logo.ico') + ',0'
  $lnk.Description = $s.desc
  $lnk.Save()
}
Write-Host "Shortcuts created in $dir"
