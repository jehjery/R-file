param([Parameter(Mandatory)][string]$StagingDirectory)
$ErrorActionPreference = 'Stop'

$output = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../Bo-cai')).Path
$staging = (Resolve-Path -LiteralPath $StagingDirectory).Path
if ($output -eq $staging) { throw 'Use a separate staging folder.' }

$debPayload = 'data.tar.zst'
$installers = [ordered]@{
    'R-File-Windows-x64-Setup.exe' = @()
    'R-File-Ubuntu-x64.deb' = @('control.tar.gz', $debPayload)
    'Android-ARM64/R-File-Android-arm64.apk' = @(
        'AndroidManifest.xml', 'lib/arm64-v8a/librclone_manager_lib.so', 'lib/arm64-v8a/librclone.so'
    )
}

foreach ($name in $installers.Keys) {
    $package = Get-Item -LiteralPath (Join-Path $staging $name)
    if ($package.PSIsContainer -or $package.LinkType) { throw "Invalid package: $name" }
    if ($name.EndsWith('.exe')) {
        if ($package.VersionInfo.ProductName -ne 'R-file' -or
            $package.VersionInfo.FileDescription -ne 'R-file Windows Setup') {
            throw "Invalid Windows installer metadata: $name"
        }
        continue
    }
    $contents = tar -tf $package.FullName
    if ($LASTEXITCODE -ne 0) { throw "Cannot read package: $name" }
    foreach ($entry in $installers[$name]) {
        if ($contents -notcontains $entry) { throw "Missing $entry in $name" }
    }
    if ($name.EndsWith('.deb')) {
        $check = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('rfile-verify-' + [guid]::NewGuid()))
        $payload = Join-Path $check.FullName $debPayload
        try {
            tar -xf $package.FullName -C $check.FullName $debPayload
            if ($LASTEXITCODE -ne 0) { throw "Cannot read payload: $name" }
            $files = tar -tf $payload
            if ($LASTEXITCODE -ne 0 -or
                $files -notcontains './opt/rclone-manager-tree/resources/app/tree-localsend.mjs' -or
                $files -notcontains './opt/rclone-manager-tree/resources/app/vendor/syncthing/syncthing' -or
                $files -notcontains './usr/share/applications/rclone-manager-tree-deb.desktop' -or
                $files -notcontains './usr/share/metainfo/com.rclone.manager.tree.metainfo.xml') {
                throw "Missing LocalSend or Syncthing in $name"
            }
        } finally {
            if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload }
            Remove-Item -LiteralPath $check.FullName
        }
    }
}

foreach ($name in $installers.Keys) {
    $pending = Join-Path $output ($name + '.next')
    Copy-Item -LiteralPath (Join-Path $staging $name) -Destination $pending -Force
    Move-Item -LiteralPath $pending -Destination (Join-Path $output $name) -Force
}

# Keep one installer for each platform and format. Recycle only previous R-file builds.
Add-Type -AssemblyName Microsoft.VisualBasic
$legacy = Get-ChildItem -LiteralPath $output -File | Where-Object {
    !$_.LinkType -and $_.DirectoryName -eq $output -and
    ($_.Name -in 'RClone-Tree-Windows-x64.zip', 'RClone-Tree-Ubuntu-x64.tar.gz',
        'R-File-Windows-x64.zip', 'R-File-Ubuntu-x64.tar.gz' -or
    $_.Name -match '^rclone-manager-tree_\d+\.\d+\.\d+-\d+_amd64\.deb$')
}
foreach ($package in $legacy) {
    [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
        $package.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException'
    )
}

$androidOutput = Join-Path $output 'Android-ARM64'
foreach ($name in 'rclone-manager-0.3.8-android-arm64.apk', 'rclone-manager-0.3.8-android-arm64.apk.idsig') {
    $old = Get-Item -LiteralPath (Join-Path $androidOutput $name) -ErrorAction SilentlyContinue
    if ($old -and !$old.LinkType -and $old.DirectoryName -eq $androidOutput) {
        [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile(
            $old.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException'
        )
    }
}

$hashPaths = @($installers.Keys) + @('R-file-Source.zip')
$hashPaths | ForEach-Object {
    $digest = (Get-FileHash -LiteralPath (Join-Path $output $_)).Hash.ToLowerInvariant()
    "$digest  $_"
} | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding ascii
