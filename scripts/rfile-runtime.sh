set -euo pipefail
case "$1" in
  Windows|Ubuntu) dest="Bo-cai/$1-x64/RCloneTree" ;;
  Android) dest="backend/core/librclone/aarch64-linux-android" ;;
  *) exit 2 ;;
esac
archive="$1.tar.gz"
gh release download runtime-1 --repo "$GITHUB_REPOSITORY" --pattern "$archive"
grep -F "  $archive" desktop-tree/runtime.sha256 | sha256sum --check -
mkdir -p "$dest"
tar --exclude='resources/app/vendor/localsend' -xzf "$archive" -C "$dest"
if [[ $1 == Android ]]; then
  jni=backend/desktop/gen/android/app/src/main/jniLibs/arm64-v8a
  mkdir -p "$jni"
  mv "$dest/libsyncthing.so" "$jni/"
  touch "$dest/librclone.so"
elif [[ $1 == Windows ]]; then
  app="$dest/resources/app"
  cp desktop-tree/{package.json,main.cjs,search.cjs,preload.cjs,runtime.mjs} "$app/"
  for file in desktop-tree/tree-*.mjs; do
    if [[ $file != *.spec.mjs ]]; then cp "$file" "$app/"; fi
  done
  mkdir -p "$app/web"
  cp -r dist/rclone-manager/browser/. "$app/web/"
fi

case "$1" in
  Android) export GOOS=android GOARCH=arm64; output="$jni/librfilelan.so" ;;
  Windows) output="$dest/resources/app/rfile-lan.exe" ;;
  Ubuntu) output="$dest/resources/app/rfile-lan" ;;
esac
(cd desktop-tree/lan && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "../../$output" .)
