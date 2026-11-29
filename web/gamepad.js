/*
 * A game controller moves around the home screen as the remote does: the d-pad or the left stick are the arrows, A (the
 * bottom button) is OK, B (the right one) and View/Select are Back. Each press becomes the remote's own key, so home.js
 * needs nothing of its own for it. Held, an arrow repeats as a remote's does.
 * Polled only after a controller makes itself known (the browser says so at its first press), and only while the page
 * shows: behind another app nothing is read, and that app gets the controller alone. A timer, not animation frames:
 * those would keep the page producing frames at the screen's rate for as long as a controller is on.
 */
(function () {
  'use strict';

  if (!navigator.getGamepads) return;

  var DELAY = 400, REPEAT = 110;   // ms: the first repeat of a held arrow, then each next one
  var STICK_ON = 0.55;             // how far the stick (its distance from the centre, 0 to 1) goes to start an arrow
  var STICK_OFF = 0.35;            // it must fall back below this to let go: a stick resting off-centre never presses
  var AXIS_BIAS = 1.25;            // the other axis must beat the current one by this much to turn a held arrow (diagonals)
  var EVERY = 25;                  // ms between two reads

  // The standard mapping's buttons (w3.org/TR/gamepad): 0 A, 1 B, 8 View/Select, 12-15 the d-pad.
  var BUTTONS = [[0, 'ok'], [1, 'back'], [8, 'back'], [12, 'up'], [13, 'down'], [14, 'left'], [15, 'right']];
  var ARROWS = {up: true, down: true, left: true, right: true};

  var held = {}, running = false;
  var sticks = {};   // each controller's stick arrow now ('left', ...), for the hysteresis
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

  // The arrow a stick position means, given the one it meant a moment ago (or null): a round dead zone that opens wider
  // than it closes, and a held arrow keeps its axis until the other clearly wins.
  function stickArrow(x, y, prev) {
    if (Math.sqrt(x * x + y * y) <= (prev ? STICK_OFF : STICK_ON)) return null;
    var ax = Math.abs(x), ay = Math.abs(y), horizontal;
    if (!prev) horizontal = ax >= ay;
    else if (prev === 'left' || prev === 'right') horizontal = ay <= ax * AXIS_BIAS;
    else horizontal = ax > ay * AXIS_BIAS;
    if (horizontal) return x < 0 ? 'left' : 'right';
    return y < 0 ? 'up' : 'down';
  }

  function pressed(pad) {
    var now = {}, i;
    for (i = 0; i < BUTTONS.length; i++) {
      var b = pad.buttons[BUTTONS[i][0]];
      if (b && (b.pressed || b.value > 0.5)) now[BUTTONS[i][1]] = true;
    }
    var arrow = stickArrow(pad.axes[0] || 0, pad.axes[1] || 0, sticks[pad.index]);
    if (arrow) { now[arrow] = true; sticks[pad.index] = arrow; }
    else delete sticks[pad.index];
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
    if (!any || document.hidden) { running = false; held = {}; sticks = {}; return; }
    setTimeout(poll, EVERY);
  }

  function start() {
    if (running || document.hidden) return;
    running = true;
    setTimeout(poll, 0);
  }

  window.addEventListener('gamepadconnected', start);
  // Back from another app with the controller still on: its next press doesn't announce it again.
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { held = {}; sticks = {}; quiet = true; start(); } });
})();
