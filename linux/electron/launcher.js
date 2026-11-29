'use strict';
/*
 * The PC's apps: the list (linux/apps.json, or the person's own ~/.config/freemytv/apps.json), and opening one.
 * One app at a time: while it runs the home screen hides behind it, and when it closes the home screen comes back.
 * While it runs, padkeys.py watches the controller: a long press of its Home (Guide) button closes the app, and for
 * apps marked "keys" (Stremio) the controller also types the arrows, Enter and Escape those apps understand.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const {spawn} = require('child_process');
const icons = require('./icons');

const CONFIG_HOME = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
const USER_APPS = path.join(CONFIG_HOME, 'freemytv', 'apps.json');

let running = null;   // {id, child, keys}

/** The first apps.json there is: the person's own, then the one shipped with the app. */
function readList(shipped) {
  for (const file of [USER_APPS, shipped]) {
    try {
      const list = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(list)) return list;
    } catch (e) {
      if (e.code !== 'ENOENT') console.error('Free My TV: ' + file + ': ' + e.message);
    }
  }
  return [];
}

function onPath(name) {
  if (name.indexOf('/') >= 0) return isFile(name);
  return (process.env.PATH || '').split(':').some((dir) => dir && isFile(path.join(dir, name)));
}

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch (e) { return false; }
}

/** A Flatpak app, installed for this user or for everyone. */
function flatpak(id) {
  const dirs = [path.join(os.homedir(), '.local', 'share', 'flatpak', 'app', id), path.join('/var/lib/flatpak/app', id)];
  return dirs.some((dir) => fs.existsSync(dir));
}

function installed(app) {
  const exec = app.exec || [];
  if (!exec.length) return false;
  if (exec[0] === 'flatpak' && exec[1] === 'run') return onPath('flatpak') && flatpak(exec[exec.length - 1]);
  return onPath(exec[0]);
}

/** The home screen's list: [{id, title, icon, color}], the installed ones only, one per title (the first listed). */
function list(shipped) {
  const seen = {};
  const out = [];
  for (const app of readList(shipped)) {
    if (!app || !app.id || !app.title || seen[app.title] || !installed(app)) continue;
    seen[app.title] = true;
    // A picture of the person's own (a full path) or one in web/icons; else the one the app ships with.
    let icon = app.icon || icons.systemIcon(app);
    if (icon.charAt(0) === '/') icon = 'file://' + encodeURI(icon);
    out.push({id: app.id, title: app.title, icon: icon, color: app.color || ''});
  }
  return out;
}

function find(shipped, id) {
  return readList(shipped).filter((a) => a && a.id === id && installed(a))[0] || null;
}

/**
 * Opens an app ({id, exec, keys}, from find). events.opened() once it started, events.closed() once it's gone (and its
 * controller helper with it). False when it can't: none given, or another one still running.
 */
function launch(app, padkeys, events) {
  if (running || !app) return false;
  const id = app.id;
  let child;
  try {
    // Its own process group, so closing it also closes what it started (flatpak run starts bwrap and the app).
    child = spawn(app.exec[0], app.exec.slice(1), {detached: true, stdio: 'ignore'});
  } catch (e) {
    console.error('Free My TV: ' + app.exec.join(' ') + ': ' + e.message);
    return false;
  }
  const current = {id: id, child: child, helper: null};
  running = current;
  let over = false;
  function gone() {
    if (over) return;
    over = true;
    if (current.helper) current.helper.kill();
    if (running === current) running = null;
    events.closed();
  }
  child.on('error', (e) => { console.error('Free My TV: ' + app.exec.join(' ') + ': ' + e.message); gone(); });
  child.on('exit', gone);
  current.helper = helper(padkeys, !!app.keys);
  events.opened();
  return true;
}

/** padkeys.py for the app now open: "home" on its stdout closes the app. Null where it can't run (no python3-evdev). */
function helper(padkeys, keys) {
  if (!padkeys || !isFile(padkeys) || !onPath('python3')) return null;
  let child;
  try {
    child = spawn('python3', ['-I', padkeys].concat(keys ? ['--keys'] : []), {stdio: ['ignore', 'pipe', 'inherit']});
  } catch (e) {
    return null;
  }
  child.on('error', () => {});
  let line = '';
  child.stdout.on('data', (data) => {
    line += data.toString();
    let at;
    while ((at = line.indexOf('\n')) >= 0) {
      if (line.slice(0, at).trim() === 'home') close();
      line = line.slice(at + 1);
    }
  });
  return child;
}

/** Closes the app that's open: asked first, then made to after 3 s. */
function close() {
  if (!running) return;
  const child = running.child;
  signal(child, 'SIGTERM');
  setTimeout(() => { if (child.exitCode === null && child.signalCode === null) signal(child, 'SIGKILL'); }, 3000);
}

function signal(child, name) {
  try { process.kill(-child.pid, name); } catch (e) {
    try { child.kill(name); } catch (e2) { /* already gone */ }
  }
}

module.exports = {list, find, launch, close, onPath, isRunning: () => !!running};
