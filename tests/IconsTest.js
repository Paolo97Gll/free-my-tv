/*
 * linux/electron/icons.js: an app's own icon, from its .desktop file or its name, in a made-up data folder.
 * Run by tools/check.sh.
 */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path');
var icons = require('../linux/electron/icons');

var root = fs.mkdtempSync(path.join(os.tmpdir(), 'fmtv-icons-'));
function put(rel, text) {
  var f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), {recursive: true});
  fs.writeFileSync(f, text || 'x');
  return f;
}
put('applications/com.stremio.Stremio.desktop', '[Desktop Entry]\nName=Stremio\nExec=/usr/bin/flatpak run com.stremio.Stremio\nIcon=com.stremio.Stremio\n');
var stremio = put('icons/hicolor/scalable/apps/com.stremio.Stremio.svg');
put('icons/hicolor/48x48/apps/moonlight.png');
var moonlight = put('icons/hicolor/256x256/apps/moonlight.png');
put('applications/firefox.desktop', '[Desktop Entry]\nExec=env MOZ_X=1 firefox %u\nIcon=firefox\n[Desktop Action new]\nIcon=other\n');
var firefox = put('pixmaps/firefox.png');
var nightjar = put('icons/hicolor/scalable/apps/io.github.ramazankara.nightjar.svg');

var failures = 0;
function expect(actual, want, label) {
  if (actual === want) return;
  failures++;
  console.error('FAIL ' + label + ': got ' + JSON.stringify(actual) + ', want ' + JSON.stringify(want));
}
var roots = [root];
expect(icons.flatpakId(['flatpak', 'run', '--branch=stable', 'org.x.App', '--kiosk']), 'org.x.App', 'flatpak id after options');
expect(icons.systemIcon({exec: ['flatpak', 'run', 'com.stremio.Stremio']}, roots), stremio, 'a Flatpak through its .desktop');
expect(icons.systemIcon({exec: ['moonlight']}, roots), moonlight, 'by its name, the largest PNG');
expect(icons.systemIcon({exec: ['firefox', '--kiosk', 'https://www.youtube.com/tv']}, roots), firefox, 'Exec after env, Icon in pixmaps');
expect(icons.systemIcon({exec: ['flatpak', 'run', 'io.github.ramazankara.nightjar']}, roots), nightjar, 'a Flatpak without a .desktop');
expect(icons.systemIcon({exec: ['kodi']}, roots), '', 'none to find');

fs.rmSync(root, {recursive: true, force: true});
if (failures) process.exit(1);
console.log('IconsTest: all checks passed.');
