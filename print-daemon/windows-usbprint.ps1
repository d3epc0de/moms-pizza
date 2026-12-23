param(
  [ValidateSet('list', 'write')]
  [string]$Action = 'list',
  [string]$FilePath = '',
  [string]$VendorId = '',
  [string]$ProductId = ''
)

$ErrorActionPreference = 'Stop'

$classKey = 'HKLM:\SYSTEM\CurrentControlSet\Control\DeviceClasses\{28d78fad-5a12-11d1-ae5b-0000f803a8c2}'

function Get-UsbPrintPaths {
  $paths = @()
  if (-not (Test-Path $classKey)) {
    return $paths
  }

  $vidFilter = $VendorId.Trim().ToLower().Replace('0x', '')
  $pidFilter = $ProductId.Trim().ToLower().Replace('0x', '')

  Get-ChildItem $classKey -ErrorAction SilentlyContinue | ForEach-Object {
    $name = $_.PSChildName
    # Registry names start with ##?# and convert to Win32 device path \\?\
    if ($name -notmatch '^##\?#') { return }
    $devicePath = '\\?\' + $name.Substring(4)
    $lower = $devicePath.ToLower()

    if ($vidFilter -and ($lower -notmatch "vid_$vidFilter")) { return }
    if ($pidFilter -and ($lower -notmatch "pid_$pidFilter")) { return }

    $paths += $devicePath
  }
  return $paths
}

Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class RawUsbPrint {
    private const uint GENERIC_WRITE = 0x40000000;
    private const uint FILE_SHARE_READ = 0x00000001;
    private const uint FILE_SHARE_WRITE = 0x00000002;
    private const uint OPEN_EXISTING = 3;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFile(
        string lpFileName,
        uint dwDesiredAccess,
        uint dwShareMode,
        IntPtr lpSecurityAttributes,
        uint dwCreationDisposition,
        uint dwFlagsAndAttributes,
        IntPtr hTemplateFile
    );

    public static bool CanOpen(string devicePath) {
        using (SafeFileHandle handle = CreateFile(devicePath, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero)) {
            return !handle.IsInvalid;
        }
    }

    public static int WriteBytes(string devicePath, byte[] data) {
        using (SafeFileHandle handle = CreateFile(devicePath, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero)) {
            if (handle.IsInvalid) {
                return Marshal.GetLastWin32Error();
            }
            using (FileStream fs = new FileStream(handle, FileAccess.Write)) {
                fs.Write(data, 0, data.Length);
                fs.Flush();
            }
            return 0;
        }
    }
}
"@

$candidates = Get-UsbPrintPaths

if ($Action -eq 'list') {
  $result = @()
  foreach ($p in $candidates) {
    $vidMatch = if ($p -match 'VID_([0-9A-Fa-f]{4})') { '0x' + $Matches[1].ToLower() } else { '' }
    $pidMatch = if ($p -match 'PID_([0-9A-Fa-f]{4})') { '0x' + $Matches[1].ToLower() } else { '' }
    $result += [pscustomobject]@{
      path = $p
      vid = $vidMatch
      pid = $pidMatch
      connected = [RawUsbPrint]::CanOpen($p)
    }
  }
  $result | ConvertTo-Json -Compress
  exit 0
}

if (-not $FilePath -or -not (Test-Path $FilePath)) {
  Write-Error "Archivo de datos ESC/POS no encontrado: $FilePath"
  exit 2
}

if ($candidates.Count -eq 0) {
  Write-Error "No se encontraron impresoras USB registradas en usbprint.sys."
  exit 3
}

$bytes = [System.IO.File]::ReadAllBytes($FilePath)
$lastErr = 0

foreach ($p in $candidates) {
  $err = [RawUsbPrint]::WriteBytes($p, $bytes)
  if ($err -eq 0) {
    Write-Output "OK:$p"
    exit 0
  }
  $lastErr = $err
}

Write-Error "No se pudo escribir en la impresora usbprint.sys (ultimo error Win32: $lastErr)."
exit 4
