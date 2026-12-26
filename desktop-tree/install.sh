#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
[[ "$(uname -m)" == x86_64 ]] || { echo 'Ubuntu x86_64 required'; exit 1; }
[[ "$EUID" -ne 0 ]] || { echo 'Run as your normal user, without sudo.'; exit 1; }
target="$HOME/.local/opt/rclone-manager-tree"
mkdir -p "$target" "$HOME/.local/share/applications"
cp -R RCloneTree/. "$target/"
chmod +x "$target/electron" "$target/chrome_crashpad_handler" "$target/resources/app/rclone" "$target/resources/app/cloudflared" "$target/resources/app/rclone-manager-server/rclone-manager-server"
chmod +x "$target/resources/app/vendor/localsend/localsend_app" "$target/resources/app/vendor/syncthing/syncthing"
cat > "$HOME/.local/share/applications/rclone-manager-tree.desktop" <<DESKTOP
[Desktop Entry]
Name=R-file
Type=Application
Exec="$target/electron"
Icon=$target/resources/app/drag.png
Terminal=false
Categories=Utility;FileManager;
DESKTOP
echo "Installed in $target"
echo 'Open R-file from Applications.'
