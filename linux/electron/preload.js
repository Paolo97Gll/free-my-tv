'use strict';
/*
 * What the home screen may ask of the PC (window.fmtvHost, read by web/tv.js), with callbacks as the rest of web/
 * takes them. Nothing else of Electron or Node reaches the page.
 */
const {contextBridge, ipcRenderer} = require('electron');

function ask(channel, args, done, otherwise) {
  ipcRenderer.invoke.apply(ipcRenderer, [channel].concat(args)).then(
    (value) => { if (done) done(value); },
    () => { if (done) done(otherwise); });
}

contextBridge.exposeInMainWorld('fmtvHost', {
  canOpenSettings: ipcRenderer.sendSync('fmtv:canOpenSettings'),
  apps: (done) => ask('fmtv:apps', [], done, []),
  launch: (id, params, done) => ask('fmtv:launch', [id], done, false),
  settings: (done) => ask('fmtv:settings', [], done, false),
  about: (done) => ask('fmtv:about', [], done, null),
  // A PC can't switch the TV's inputs: the home screen shows none (CEC's remote keys work all the same).
  inputs: (done) => { setTimeout(() => done([]), 0); }
});
