/*
 * The PC's side of the home screen: its apps, opening one, its settings, About, its time zone.
 *  - In the Electron shell of linux/electron (its preload gives window.fmtvHost): the apps from linux/apps.json, opened
 *    as programs.
 *  - In a desktop browser: a stand-in with sample apps, so the screen can be previewed on a computer.
 */
var TV = (function () {
  'use strict';

  var host = window.fmtvHost || null;

  var SAMPLE = [
    ['steam', 'Steam', '#1B2838', 'icons/steam.svg'], ['jellyfin', 'Jellyfin', '#00A4DC', 'icons/jellyfin.svg'],
    ['plex', 'Plex', '#E5A00D', 'icons/plex.svg'], ['spotify', 'Spotify', '#1DB954', 'icons/spotify.svg'],
    ['stremio', 'Stremio', '#7B5BF5', ''], ['moonlight', 'Moonlight', '#3C3F46', ''], ['retroarch', 'RetroArch', '#2B2B2B', ''],
    ['browser', 'Web Browser', '#3A7BD5', '']
  ];

  function later(done, value) {
    if (done) setTimeout(function () { done(value); }, 0);
  }

  return {
    name: host ? 'linux' : 'browser',

    /** Whether the system's settings can be opened (gnome-control-center on the PC). */
    canOpenSettings: host ? !!host.canOpenSettings : true,

    /** Installed apps: [{id, title, icon, color}]. */
    apps: function (done) {
      if (host) { host.apps(done); return; }
      later(done, SAMPLE.map(function (s) { return {id: s[0], title: s[1], icon: s[3], color: s[2]}; }));
    },

    /** Opens an app; done(ok). */
    launch: function (id, params, done) {
      if (host) { host.launch(id, params || null, function (ok) { if (done) done(!!ok); }); return; }
      later(done, true);
    },

    /** The TV's inputs: a PC can't switch them, so none (HDMI-CEC still brings the remote's keys). */
    inputs: function (done) { later(done, []); },

    /** The system's settings; done(ok). */
    settings: function (done) {
      if (host) host.settings(function (ok) { if (done) done(!!ok); });
      else later(done, true);
    },

    /** The PC's model, kernel, system, IP address and this app's version, for About. */
    about: function (done) {
      if (host) host.about(function (info) { done(info || {model: '', firmware: '', system: '', version: '', ip: ''}); });
      else later(done, {model: 'Preview', firmware: '', system: navigator.platform, version: 'preview', ip: ''});
    },

    /** The time zone ("America/Sao_Paulo"), or ''. */
    zone: function () {
      try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; }
    },

    /** Key codes: the arrows, OK, and Back (461 on LG remotes, which CEC adapters also send; Escape works too). */
    keys: {left: 37, up: 38, right: 39, down: 40, ok: 13, back: 461}
  };
})();
