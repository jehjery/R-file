param(
    [Parameter(Mandatory)][string]$InstallDir,
    [ValidateRange(1, 30)][int]$TimeoutSeconds = 30
)
$ErrorActionPreference = 'Stop'
$app = Join-Path $InstallDir 'RCloneTree.exe'
$resources = (Join-Path $InstallDir 'resources\app') + '\'
$sent = @{}
$clock = [Diagnostics.Stopwatch]::StartNew()
do {
    $busy = $false
    foreach ($process in Get-Process -Name RCloneTree,rclone-manager-server,syncthing,rclone,cloudflared,rfile-lan -ErrorAction SilentlyContinue) {
        $path = $process.Path
        if ($path -eq $app) {
            # Electron's close handler stops the server and its own Syncthing instance.
            $busy = $true
            if (!$sent[$process.Id] -and $process.MainWindowHandle -ne [IntPtr]::Zero) {
                $sent[$process.Id] = $process.CloseMainWindow()
            }
        } elseif ($path -and $path.StartsWith($resources, [StringComparison]::OrdinalIgnoreCase)) {
            $busy = $true
        }
    }
    if (!$busy) {
        if (!(Test-Path -LiteralPath $app)) { exit 0 }
        try {
            # Check for a lingering lock without truncating or changing the executable.
            [IO.File]::Open($app, 'Open', 'Write', 'None').Dispose()
            exit 0
        } catch [IO.IOException] {
            # Windows may still be releasing the image.
        }
    }
    Start-Sleep -Milliseconds 300
} while ($clock.Elapsed.TotalSeconds -lt $TimeoutSeconds)
exit 1
