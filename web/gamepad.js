/*
 * A game controller moves around the home screen as the remote does: the d-pad or the left stick are the arrows, A (the
 * bottom button) is OK, B (the right one) and View/Select are Back. Each press becomes the remote's own key, so home.js
 * needs nothing of its own for it. Held, an arrow repeats as a remote's does.
 * Polled only after a controller makes itself known (the browser says so at its first press), and only while the page
 * draws frames: behind another app nothing is read, and that app gets the controller alone.
 * Plain ES5, as the rest of web/.
 */
(function () {
  'use strict';

  if (!navigator.getGamepads) return;

  var DELAY = 400, REPEAT = 110;   // ms: the first repeat of a held arrow, then each next one
  var DEAD = 0.5;                  // how far the stick goes before it counts as an arrow

  // The standard mapping's buttons (w3.org/TR/gamepad): 0 A, 1 B, 8 View/Select, 12-15 the d-pad.
  var BUTTONS = [[0, 'ok'], [1, 'back'], [8, 'back'], [12, 'up'], [13, 'down'], [14, 'left'], [15, 'right']];
  var ARROWS = {up: true, down: true, left: true, right: true};

  var held = {}, running = false;
  var quiet = false;   // back from another app: what is still held there (B, to leave it) doesn't press here

  function code(name) {
    if (name === 'back') return 27;   // Escape: home.js takes it as Back on every TV
    return TV.keys[name];
  }

  function send(name) {
    var e = document.createEvent('Event');
    e.initEvent('keydown', true, true);
    // A made-up KeyboardEvent has keyCode 0 and won't take another: a plain event with the key's code does.
    e.keyCode = e.which = code(name);
    document.dispatchEvent(e);
  }

  function pressed(pad) {
    var now = {}, i;
    for (i = 0; i < BUTTONS.length; i++) {
      var b = pad.buttons[BUTTONS[i][0]];
      if (b && (b.pressed || b.value > 0.5)) now[BUTTONS[i][1]] = true;
    }
    var x = pad.axes[0] || 0, y = pad.axes[1] || 0;
    if (Math.abs(x) > DEAD && Math.abs(x) >= Math.abs(y)) now[x < 0 ? 'left' : 'right'] = true;
    else if (Math.abs(y) > DEAD) now[y < 0 ? 'up' : 'down'] = true;
    return now;
  }

  function poll() {
    var pads = navigator.getGamepads(), now = {}, any = false, name, i;
    for (i = 0; i < pads.length; i++) {
      if (!pads[i] || !pads[i].connected) continue;
      any = true;
      var p = pressed(pads[i]);
      for (name in p) if (p.hasOwnProperty(name)) now[name] = true;
    }
    var t = Date.now();
    for (name in now) {
      if (!now.hasOwnProperty(name)) continue;
      if (!held[name]) { held[name] = quiet ? Infinity : t + DELAY; if (!quiet) send(name); }
      else if (ARROWS[name] && t >= held[name]) { held[name] = t + REPEAT; send(name); }
    }
    for (name in held) if (held.hasOwnProperty(name) && !now[name]) delete held[name];
    quiet = false;
    if (!any) { running = false; held = {}; return; }
    window.requestAnimationFrame(poll);
  }

  function start() {
    if (running) return;
    running = true;
    window.requestAnimationFrame(poll);
  }

  window.addEventListener('gamepadconnected', start);
  // Back from another app with the controller still on: its next press doesn't announce it again.
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { held = {}; quiet = true; start(); } });
})();
