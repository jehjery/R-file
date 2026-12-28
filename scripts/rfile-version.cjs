const fs = require('node:fs');
const { parseVersion, androidVersionCode } = require('./release-version.cjs');
const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
if (parseVersion(version).prerelease) throw Error('Use a stable X.Y.Z version');
androidVersionCode(version);
function update(file, pattern, value) {
  const source = fs.readFileSync(file, 'utf8');
  if (!source.match(pattern)) throw Error('Missing version in ' + file);
  fs.writeFileSync(file, source.replace(pattern, value));
}
for (const file of ['desktop-tree/package.json', 'backend/desktop/tauri.conf.json']) {
  update(file, /"version":\s*"[^"]+"/, '"version": "' + version + '"');
}
update('backend/Cargo.toml', /^version = "[^"]+"/m, 'version = "' + version + '"');
for (const suffix of ['', '-core', '-server']) {
  update(
    'backend/Cargo.lock',
    new RegExp('(name = "rclone-manager' + suffix + '"\\r?\\nversion = ")[^"]+"'),
    (_, prefix) => prefix + version + '"'
  );
}
update('desktop-tree/debian-control', /^Version: .+$/m, 'Version: ' + version + '-19');
const installer = 'desktop-tree/R-File.nsi';
update(installer, /^VIProductVersion ".+"$/m, 'VIProductVersion "' + version + '.0"');
for (const key of ['DisplayVersion', 'FileVersion']) {
  update(installer, new RegExp('"' + key + '" "[^"]+"'), '"' + key + '" "' + version + '"');
}
console.log(version);
