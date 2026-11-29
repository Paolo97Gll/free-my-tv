'use strict';
/*
 * Free My TV on a Linux PC on the TV's HDMI: the web home screen (web/, built into out/linux by linux/build.py) full
 * screen, with this process as its TV: the apps it opens (launcher.js), the TV's remote over HDMI-CEC (cec.js), and
 * About this TV. The page reaches it only through preload.js (window.fmtvHost, read by web/tv.js).
 *
 *   npm start                       full screen, as on the TV
 *   npm start -- --windowed         in a window (1920 x 1080 unless --size says otherwise)
 *   npm start -- --size=2560x1440   a window of that size: the screen scales to it as on a 1440p TV
 */
const {app, BrowserWindow, dialog, ipcMain} = require('electron');
const {execFile} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const launcher = require('./launcher');
const cec = require('./cec');

const args = process.argv.slice(1);
const sizeArg = args.filter((a) => a.indexOf('--size=') === 0)[0];
const size = /^--size=(\d+)x(\d+)$/.exec(sizeArg || '');
const windowed = args.indexOf('--windowed') >= 0 || !!size;

// Packaged (electron-builder): the web app, apps.json and padkeys.py are resources. From the repository: linux/.
const LINUX = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
const WEB = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..', '..', 'out', 'linux');
const APPS = path.join(LINUX, 'apps.json');
const PADKEYS = path.join(LINUX, 'padkeys.py');

// The system's settings, opened like an app so the home screen steps aside for them.
const SETTINGS = launcher.onPath('gnome-control-center') ? {id: 'settings', exec: ['gnome-control-center']} : null;

// The GPU rasterizes the page, and the sky's canvas reaches the screen without a copy. The live sky paces its own
// frames (web/sky.js); hidden behind an app, the page draws nothing (backgroundThrottling, on by default).
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

// After an app starts, the home screen waits this long before hiding, so the desktop doesn't show while it opens.
const HIDE_AFTER = 1500;

let win = null;
let hideTimer = null;

function createWindow() {
  win = new BrowserWindow({
    width: size ? +size[1] : 1920,
    height: size ? +size[2] : 1080,
    useContentSize: true,
    fullscreen: !windowed,
    kiosk: !windowed,
    frame: windowed,
    autoHideMenuBar: true,
    backgroundColor: '#0B0B0D',
    title: 'Free My TV',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: true
    }
  });
  win.once('ready-to-show', () => { win.show(); closeOverview(); });
  // The home screen never leaves its page, and opens nothing in a window of its own.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  if (!windowed) {
    // On the TV the pointer is only in the way (the page still follows a mouse that moves).
    win.webContents.on('did-finish-load', () => win.webContents.insertCSS('* { cursor: none !important; }'));
  }
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(WEB, 'index.html'));
}

/**
 * GNOME (40 and newer) opens its Activities overview after the login, over everything: the shrunken desktop, the dash
 * and the top bar. There's no setting for it, but GNOME Shell's own D-Bus property closes it. Tried a few times in the
 * first seconds, since the overview can open after our window does; elsewhere, or without gdbus, nothing happens.
 */
function closeOverview() {
  if (windowed || !/gnome/i.test(process.env.XDG_CURRENT_DESKTOP || '') || !launcher.onPath('gdbus')) return;
  const args = ['call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell',
    '--method', 'org.freedesktop.DBus.Properties.Set', 'org.gnome.Shell', 'OverviewActive', '<false>'];
  for (const ms of [500, 1500, 3000, 6000, 10000]) {
    setTimeout(() => {
      execFile('gdbus', args, {timeout: 3000}, (err) => {
        if (err && ms === 10000) console.error('Free My TV: GNOME\'s overview: ' + err.message.trim());
      });
      if (win && !launcher.isRunning()) win.focus();
    }, ms);
  }
}

/** Back to the front: the app closed. The page catches up on its own (visibilitychange in home.js). */
function comeBack() {
  clearTimeout(hideTimer);
  if (!win) return;
  win.show();
  if (!windowed) win.setFullScreen(true);
  win.focus();
}

function open(entry) {
  return launcher.launch(entry, PADKEYS, {
    opened: () => {
      clearTimeout(hideTimer);
      // Hidden, the page reads as such (document.hidden): no screensaver behind the app, and no controller polling.
      hideTimer = setTimeout(() => { if (win && launcher.isRunning()) win.hide(); }, HIDE_AFTER);
    },
    closed: comeBack
  });
}

function readFile(file) {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch (e) { return ''; }
}

/** About this TV, for a PC: its maker and model, the kernel, the system, its address and this app's version. */
function about() {
  const vendor = readFile('/sys/class/dmi/id/sys_vendor');
  const product = readFile('/sys/class/dmi/id/product_name');
  const model = [vendor, product].filter((s) => s && !/to be filled|default string|system product name/i.test(s)).join(' ');
  const release = /^PRETTY_NAME="?([^"\n]*)"?$/m.exec(readFile('/etc/os-release'));
  let ip = '';
  const nets = os.networkInterfaces();
  // Wired first, as on the TVs.
  const names = Object.keys(nets).sort((a, b) => (/^e/.test(b) ? 1 : 0) - (/^e/.test(a) ? 1 : 0));
  for (const name of names) {
    for (const n of nets[name]) {
      if (!ip && n.family === 'IPv4' && !n.internal) ip = n.address;
    }
  }
  return {model: model || os.hostname(), firmware: 'Linux ' + os.release(), system: release ? release[1] : 'Linux',
    version: app.getVersion(), ip: ip};
}

ipcMain.on('fmtv:canOpenSettings', (e) => { e.returnValue = !!SETTINGS; });
ipcMain.handle('fmtv:apps', () => launcher.list(APPS));
// A pick opens on its page in Stremio: only that app, and only a link to a title's page, reaches its command line.
const STREMIO_LINK = /^stremio:\/\/\/detail\/(movie\/tt\d{5,10}\/tt\d{5,10}|series\/tt\d{5,10})$/;

ipcMain.handle('fmtv:launch', (e, id, link) => {
  let entry = launcher.find(APPS, String(id));
  if (entry && typeof link === 'string' && STREMIO_LINK.test(link) && /stremio/i.test(entry.id + ' ' + entry.exec.join(' '))) {
    entry = Object.assign({}, entry, {exec: entry.exec.concat([link])});
  }
  return open(entry);
});
ipcMain.handle('fmtv:settings', () => !!SETTINGS && open(SETTINGS));
ipcMain.handle('fmtv:about', () => about());

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (!launcher.isRunning()) comeBack(); });
  app.whenReady().then(() => {
    if (!fs.existsSync(path.join(WEB, 'index.html'))) {
      dialog.showErrorBox('Free My TV', 'The home screen isn\'t built yet: run python3 linux/build.py, then start again.');
      app.quit();
      return;
    }
    createWindow();
    cec.start();
  });
  app.on('window-all-closed', () => app.quit());
}
