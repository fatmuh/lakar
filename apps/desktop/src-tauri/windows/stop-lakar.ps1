# Stop Lakar processes whose image is inside the given directories, then wait until the executable files
# are no longer locked. Called by the NSIS installer hook (installer-hooks.nsh) before files are copied/removed.
#
# Parameters come from env (not arguments, so paths with spaces/quotes are safe):
#   LAKAR_STOP_DIRS   directories separated by '|' (e.g. $INSTDIR); only processes with an ExecutablePath inside them are touched
#   LAKAR_STOP_NAMES  image names separated by '|' (e.g. lakar.exe|lakar-node.exe)
#   LAKAR_STOP_MAIN   image name of the main app (for -Mode check)
#
# -Mode check : exit 2 when the main app is running from one of the directories, otherwise 0 (stops nothing).
# -Mode stop  : stop the targets; exit 0 when clean, 1 when still locked after the time limit (the locked files are
#               then renamed to *.old so the installer can still write the new files).
param([ValidateSet('check', 'stop')][string]$Mode = 'stop', [int]$TimeoutSec = 15, [int]$GraceSec = 2)

$ErrorActionPreference = 'Continue'
$dirs = @($env:LAKAR_STOP_DIRS -split '\|' | Where-Object { $_ } | ForEach-Object { [IO.Path]::GetFullPath($_).TrimEnd('\') + '\' })
$names = @($env:LAKAR_STOP_NAMES -split '\|' | Where-Object { $_ })
if ($dirs.Count -eq 0 -or $names.Count -eq 0) { exit 0 }

# Processes named $names whose ExecutablePath is inside $dirs. Processes owned by another user or elevated, whose
# ExecutablePath cannot be read, are skipped (they cannot be stopped from here either).
function Get-Targets([string[]]$imageNames) {
  $filter = ($imageNames | ForEach-Object { "Name='" + $_.Replace("'", "''") + "'" }) -join ' OR '
  @(Get-CimInstance -ClassName Win32_Process -Filter $filter -ErrorAction SilentlyContinue | Where-Object {
      $exe = $_.ExecutablePath
      $exe -and @($dirs | Where-Object { $exe.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }).Count -gt 0
    })
}

# Executable files that are still locked (the image of a running process cannot be opened for writing).
function Get-LockedFiles {
  foreach ($d in $dirs) {
    foreach ($n in $names) {
      $f = Join-Path $d $n
      if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { continue }
      try { [IO.File]::Open($f, 'Open', 'ReadWrite', 'None').Dispose() } catch { $f }
    }
  }
}

if ($Mode -eq 'check') {
  if ($env:LAKAR_STOP_MAIN -and (Get-Targets @($env:LAKAR_STOP_MAIN)).Count -gt 0) { exit 2 }
  exit 0
}

$start = Get-Date
while ($true) {
  $elapsed = ((Get-Date) - $start).TotalSeconds
  $targets = Get-Targets $names
  $locked = @(Get-LockedFiles)
  if ($targets.Count -eq 0 -and $locked.Count -eq 0) {
    # Leftovers renamed by an earlier upgrade.
    foreach ($d in $dirs) { Get-ChildItem -LiteralPath $d -Filter '*.old' -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*.old' } | Remove-Item -Force -ErrorAction SilentlyContinue }
    Write-Output 'Lakar: no running processes hold the install files.'
    exit 0
  }
  if ($elapsed -ge $TimeoutSec) { break }
  foreach ($t in $targets) {
    # The daemon stops on its own when the main app dies (stdin closed): give it a moment to exit cleanly.
    if ($elapsed -lt $GraceSec -and $t.CommandLine -match '[\\/]sidecar[\\/]daemon[\\/]') { continue }
    Write-Output ('Lakar: stopping PID {0} ({1})' -f $t.ProcessId, $t.ExecutablePath)
    Stop-Process -Id $t.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 250
}

# Still locked (e.g. an elevated process or another user's): Windows allows renaming a running executable,
# so move it to *.old to keep the installer's File step from failing. Cleaned up on the next upgrade/uninstall.
foreach ($f in @(Get-LockedFiles)) {
  $to = '{0}.{1}.old' -f (Split-Path -Leaf $f), [DateTime]::UtcNow.Ticks
  try {
    Rename-Item -LiteralPath $f -NewName $to -ErrorAction Stop
    Write-Output ('Lakar: {0} is still in use; renamed to {1}' -f $f, $to)
  } catch {
    Write-Output ('Lakar: {0} is still in use and could not be renamed: {1}' -f $f, $_.Exception.Message)
  }
}
exit 1
