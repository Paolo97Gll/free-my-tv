'use strict';
/*
 * An installed app's own icon, for its tile when apps.json names none: the Icon of its .desktop file (Flatpak's
 * exports first, then the person's and the system's applications), or an icon named after the app, found in the
 * hicolor theme (SVG first, then the largest PNG) or in pixmaps. Moonlight, Stremio, Kodi, a browser... all ship one.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = os.homedir();
const ROOTS = [
  path.join(HOME, '.local/share/flatpak/exports/share'),
  '/var/lib/flatpak/exports/share',
  process.env.XDG_DATA_HOME || path.join(HOME, '.local/share')
].concat((process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')).filter(Boolean);
const SIZES = ['scalable', '512x512', '256x256', '192x192', '128x128', '96x96', '64x64', '48x48'];
const KEEP = 60000;   // ms a scan of the .desktop files is reused: an app installed meanwhile shows within a minute

let scanned = {at: 0, roots: null, list: []};

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch (e) { return false; }
}

/** The Flatpak app id of a `flatpak run [options] <id> [args]` command, or ''. */
function flatpakId(exec) {
  if (exec[0] !== 'flatpak' || exec[1] !== 'run') return '';
  for (let i = 2; i < exec.length; i++) if (exec[i].charAt(0) !== '-') return exec[i];
  return '';
}

/** A .desktop file's [Desktop Entry]: the program its Exec runs (by name) and its Icon. */
function readDesktop(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
  let inEntry = false, exec = '', icon = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.charAt(0) === '[') { inEntry = line === '[Desktop Entry]'; continue; }
    if (!inEntry) continue;
    if (!exec && line.indexOf('Exec=') === 0) {
      const words = line.slice(5).trim().split(/\s+/).map((w) => w.replace(/^"|"$/g, ''));
      while (words.length > 1 && (words[0] === 'env' || /^[A-Z_][A-Z0-9_]*=/.test(words[0]))) words.shift();
      exec = path.basename(words[0] || '');
    }
    if (!icon && line.indexOf('Icon=') === 0) icon = line.slice(5).trim();
  }
  return {file: file, name: path.basename(file, '.desktop'), exec: exec, icon: icon};
}

function desktops(roots) {
  if (scanned.roots === roots && Date.now() - scanned.at < KEEP) return scanned.list;
  const list = [];
  for (const root of roots) {
    const dir = path.join(root, 'applications');
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { continue; }
    for (const n of names) {
      if (!n.endsWith('.desktop')) continue;
      const d = readDesktop(path.join(dir, n));
      if (d) list.push(d);
    }
  }
  scanned = {at: Date.now(), roots: roots, list: list};
  return list;
}

/** An icon name (or a full path) as a file: hicolor's scalable SVG, else its largest PNG, else pixmaps. */
function iconFile(name, roots) {
  if (!name) return '';
  if (name.charAt(0) === '/') return isFile(name) ? name : '';
  if (name.indexOf('/') >= 0) return '';
  for (const size of SIZES) {
    for (const root of roots) {
      for (const ext of size === 'scalable' ? ['.svg'] : ['.png']) {
        const f = path.join(root, 'icons', 'hicolor', size, 'apps', name + ext);
        if (isFile(f)) return f;
      }
    }
  }
  for (const root of roots) {
    for (const ext of ['.svg', '.png']) {
      const f = path.join(root, 'pixmaps', name + ext);
      if (isFile(f)) return f;
    }
  }
  return '';
}

/** The app's own icon file ({exec: [...]} from apps.json), or ''. `roots` is for the tests. */
function systemIcon(app, roots) {
  roots = roots || ROOTS;
  const exec = app.exec || [];
  if (!exec.length) return '';
  const id = flatpakId(exec), program = id ? '' : path.basename(exec[0]);
  const all = desktops(roots);
  const own = all.filter((d) => (id ? d.name === id : d.exec === program));
  for (const d of own) {
    const f = iconFile(d.icon, roots);
    if (f) return f;
  }
  return iconFile(id || program, roots);
}

module.exports = {systemIcon, flatpakId};
