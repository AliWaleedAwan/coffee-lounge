# Where the disk space goes (owner's report, Dec 2026: "size is consuming again"). Read only:
# it measures and lists, it changes nothing. Run it in PowerShell on the shop PC:
#   powershell -ExecutionPolicy Bypass -File "<Program folder>\setup\disk-report.ps1"
# Run it twice, a day apart, and compare: the line that grows is the cause.
# Add -Save to also write the report to the Data folder (logs\disk-report-<date>.txt).
param([switch]$Save)

$ErrorActionPreference = 'SilentlyContinue'

function Get-Size([string]$Path) {
  if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $null }
  $item = Get-Item -LiteralPath $Path -Force
  if (-not $item.PSIsContainer) { return [int64]$item.Length }
  $sum = (Get-ChildItem -LiteralPath $Path -Recurse -Force -File | Measure-Object -Property Length -Sum).Sum
  if ($null -eq $sum) { return [int64]0 }
  return [int64]$sum
}

function Format-Size($Bytes) {
  if ($null -eq $Bytes) { return 'not here' }
  if ($Bytes -ge 1GB) { return '{0:N2} GB' -f ($Bytes / 1GB) }
  if ($Bytes -ge 1MB) { return '{0:N0} MB' -f ($Bytes / 1MB) }
  return '{0:N0} KB' -f ($Bytes / 1KB)
}

# Where Coffee Lounge is installed (the installer records it).
$key = 'HKLM:\SOFTWARE\CoffeeLounge'
$installDir = 'C:\Program Files\CoffeeLounge'
$dataDir = 'C:\ProgramData\CoffeeLounge'
if (Test-Path $key) {
  $p = Get-ItemProperty -Path $key
  if ($p.InstallDir) { $installDir = $p.InstallDir }
  if ($p.DataDir) { $dataDir = $p.DataDir }
}
$pgData = $null
$dbFile = Join-Path $dataDir 'config\database.json'
if (Test-Path $dbFile) {
  $db = Get-Content $dbFile -Raw | ConvertFrom-Json
  if ($db.DataDir) { $pgData = $db.DataDir }
}
if (-not $pgData) { $pgData = Join-Path $dataDir 'pgdata' }

$lines = New-Object System.Collections.Generic.List[string]
function Say([string]$Text) { $lines.Add($Text); Write-Host $Text }

Say ("Coffee Lounge disk report, {0}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm'))
Say ''
Say 'Free space on each drive:'
foreach ($d in Get-PSDrive -PSProvider FileSystem) {
  if ($null -ne $d.Free -and ($d.Used + $d.Free) -gt 0) {
    Say ('  {0}:  {1} free of {2}' -f $d.Name, (Format-Size $d.Free), (Format-Size ($d.Used + $d.Free)))
  }
}
Say ''
Say "Program: $installDir"
Say "Data:    $dataDir"
Say ''

$checks = @(
  @('Database (all of it)', $pgData, 'Grows slowly with sales. Large jumps are not normal.'),
  @('  database change log (pg_wal)', (Join-Path $pgData 'pg_wal'), 'Should stay under about 2 GB. Bigger: the backup drive is missing or the live copy is stopped.'),
  @('  database logs', (Join-Path $pgData 'log'), 'A week of logs; a few MB.'),
  @('Program', $installDir, 'About 600 MB. Changes only with updates.'),
  @('Old version kept for undo (previous-version)', (Join-Path $dataDir 'previous-version'), 'One copy of the last version; replaced at each update.'),
  @('Database copies before updates (pre-upgrade)', (Join-Path $dataDir 'pre-upgrade'), 'The last one is kept; grows with the database.'),
  @('Update downloads (update-agent)', (Join-Path $dataDir 'update-agent'), 'Emptied after each update; under 300 MB.'),
  @('App logs', (Join-Path $dataDir 'logs'), 'Should be small. Large: tell support.'),
  @('Uploaded files (photos, bills)', (Join-Path $dataDir 'files'), 'Grows with expense bills and photos.'),
  @('Counter app cache', (Join-Path $env:APPDATA 'Coffee Lounge'), 'The counter app''s browser cache.'),
  @('Counter app cache (other)', (Join-Path $env:LOCALAPPDATA 'coffee-lounge-updater'), ''),
  @('Windows temp folder', $env:TEMP, 'Safe to empty with Disk Clean-up.')
)
Say ('{0,-48} {1,12}   {2}' -f 'Folder', 'Size', 'What is normal')
Say ('{0,-48} {1,12}   {2}' -f '------', '----', '--------------')
foreach ($c in $checks) {
  Say ('{0,-48} {1,12}   {2}' -f $c[0], (Format-Size (Get-Size $c[1])), $c[2])
}

# The backup drive, if one is set: base backups and the change-log archive live there.
$envFile = Join-Path $dataDir 'config\server.env'
if (Test-Path $envFile) {
  $driveLine = Get-Content $envFile | Where-Object { $_ -like 'BACKUP_DRIVE_PATH=*' } | Select-Object -First 1
  if ($driveLine) {
    $drive = $driveLine.Substring('BACKUP_DRIVE_PATH='.Length).Trim('"')
    $root = Join-Path $drive 'CoffeeLounge'
    Say ''
    Say "Backup drive: $drive"
    Say ('  {0,-46} {1,12}' -f 'backups (all)', (Format-Size (Get-Size $root)))
    Say ('  {0,-46} {1,12}' -f 'change-log archive (wal)', (Format-Size (Get-Size (Join-Path $root 'wal'))))
    if ($drive.TrimEnd('\') -ieq $env:SystemDrive) {
      Say '  NOTE: the backup drive is the same disk as Windows. Backups then fill the PC''s own disk;'
      Say '  use a USB drive or a second disk for backups (System health, Backup drive).'
    }
  }
}

# The biggest folders in the Data folder, in case the growth is somewhere not listed above.
Say ''
Say 'Biggest folders in the Data folder:'
Get-ChildItem -LiteralPath $dataDir -Directory -Force |
  ForEach-Object { [pscustomobject]@{ Name = $_.FullName; Bytes = (Get-Size $_.FullName) } } |
  Sort-Object Bytes -Descending | Select-Object -First 8 |
  ForEach-Object { Say ('  {0,-60} {1,12}' -f $_.Name, (Format-Size $_.Bytes)) }

if ($Save) {
  $out = Join-Path $dataDir ("logs\disk-report-{0}.txt" -f (Get-Date -Format 'yyyyMMdd-HHmm'))
  $lines | Set-Content -Path $out -Encoding UTF8
  Write-Host ''
  Write-Host "Saved: $out"
}
