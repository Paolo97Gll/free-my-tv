/*
 * The live background behind the home screen (Home Settings > Background > Mountains): layered ridges of mountains
 * with fine contour lines fading into the haze, under the sky that is really over the city now.
 *  - The sky follows the sun's real height for the city's latitude and the date: a deep blue overhead fading to a pale
 *    horizon by day, the sun white high up and orange near the horizon, the low glow of sunrise and sunset, the
 *    twilights, the night with the real stars turning about the pole, the Milky Way, the planets, and the moon in its
 *    phase whenever it is up. Low in winter, high in summer; day turns into night continuously.
 *  - The weather covers it: clouds lit by the sky's light, rain and drops running down the glass, lightning, snow on
 *    the peaks and in the air, fog in the valleys.
 *  - The seasons blend through the year: colors, cherry petals, heat shimmer and fireflies, falling leaves, frost.
 * The layers at three depths shift a little as the focus moves along the shelf.
 *
 * The ridges, the clouds' washes, the drops on the glass and the lightning follow Weatherglass TV's InkSky (Android).
 * Copyright (c) 2026 Faizal Djulianto (Weatherglass TV modifications), MIT; drawn again here for the web.
 * The rest comes from Free My TV (github.com/simbasjungles/free-my-tv), MIT.
 *
 * How, light on a small PC's GPU: a scene is built once as a tree of nodes (sprites drawn once into small offscreen
 * canvases, groups, tiles), with animations of position, rotation, scale and opacity on them. One renderer draws the
 * tree into a single <canvas> at a reduced size (QUALITY), which CSS scales up to the stage: the compositor sees one
 * layer, not dozens at the screen's full size. Each moving thing updates at the frame rate it needs (clouds a few times
 * a second, rain up to FPS_MAX), on a shared grid of rates so they update together, and a frame redraws only the places
 * that changed; runs of things that never move are drawn as one picture. It stops when nothing moves, while the page
 * is hidden, or with Motion off, and slows under the drawer and the sheets. The still field of stars is cached and
 * turned again every few seconds.
 * Every animation is set from the wall clock, so two scenes built minutes apart have their clouds in the same place.
 * As the sun climbs or sinks, the next scene (half a degree on) fades in over the last in a few seconds. The weather
 * code is Open-Meteo's (WMO), from the forecast data.js already fetches; the sun, the moon, the stars and the planets
 * are worked out here: no other request.
 */
var Sky = (function () {
  'use strict';

  var CLEAR = 0, PARTLY = 1, CLOUDY = 2, RAIN = 3, STORM = 4, FOG = 5;
  var W = 1920, H = 1080;
  var FAR = 28, MID = 80, NEAR = 140;   // how far (px) each depth moves between the first and the last app of the shelf
  var RAD = Math.PI / 180;

  // The canvas's width in device pixels, at most: the sky is soft (mist, washes, haze), so a 4K screen gets it scaled
  // up from here. config.properties' sky_quality: low, normal or high.
  var QUALITY = {low: 960, normal: 1280, high: 1920};
  var FPS_MAX = 30;          // frames a second, at most, for the fastest things (rain, snow)
  var STEP = 2;              // stage px a moving thing may go between two frames: sets each one's frame rate
  var CACHE_EVERY = 4000;    // ms between two turns of the cached star field (0.017° of sky: under a pixel)

  var K = 2 / 3;             // canvas pixels per stage pixel, for the scene being built (the renderer's scale)
  var still = false;         // the scene being built stands still (Home Settings > Motion off)

  // MARK: - Colors and small helpers

  function argb(c) { return [(c >>> 24) & 255, (c >> 16) & 255, (c >> 8) & 255, c & 255]; }

  function css(c, alpha) {
    var a = argb(c), op = a[0] / 255 * (alpha === undefined ? 1 : alpha);
    return 'rgba(' + a[1] + ',' + a[2] + ',' + a[3] + ',' + Math.round(op * 1000) / 1000 + ')';
  }

  function blend(x, y, t) {
    if (t <= 0) return x;
    if (t >= 1) return y;
    var a = argb(x), b = argb(y), out = 0;
    for (var i = 0; i < 4; i++) out = out * 256 + Math.round(a[i] + (b[i] - a[i]) * t);
    return out;
  }

  function opaque(c) { return (c & 0xFFFFFF) + 0xFF000000; }
  function withAlpha(c, alpha) { return (c & 0xFFFFFF) + Math.round(Math.max(0, Math.min(1, alpha)) * 255) * 0x1000000; }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function smooth(t) { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }

  /** The same pseudo-random numbers every time (a plain LCG, exact in doubles): stars and drops stay where they were. */
  function random(seed) {
    var x = seed;
    return function () {
      x = (x * 1664525 + 1013904223) % 4294967296;
      return x / 4294967296;
    };
  }

  // MARK: - Scene nodes

  /*
   * A scene is a tree of plain objects shaped like the few DOM calls the builders below make (appendChild, style.left,
   * style.opacity, style.transform...), and offscreen canvases as its leaves. compile() turns it into numbers once, and
   * the renderer draws it. Nothing of it is ever in the page.
   */
  function Node(className) {
    this.className = className;
    this.style = {};
    this.children = [];
    this.attrs = {};
  }
  Node.prototype.appendChild = function (c) { this.children.push(c); return c; };
  Node.prototype.insertBefore = function (c, before) {
    var i = this.children.indexOf(before);
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  };
  Node.prototype.setAttribute = function (k, v) { this.attrs[k] = v; };

  // What each kind of node is unless its style says otherwise (the stage's px): position, size, opacity, clipping.
  var CLASSES = {
    'wsky-scene': {w: W, h: H}, 'wsky-depth': {w: W, h: H}, 'wsky-part': {w: W, h: H},
    'wsky-strike': {w: W, h: H, opacity: 0},
    'wsky-runner': {w: 80, h: 560, clip: true},
    'wsky-snow': {x: -200, w: 2500, h: H, clip: true},
    'wsky-rain': {x: -200, w: 2500, h: H, clip: true, origin0: true},
    'wsky-sheet': {y: -540, w: 2500, h: 1620}
  };

  /** A canvas of w x h stage pixels (drawn at `res` x K), placed at x, y. */
  function canvas(w, h, x, y, res) {
    var r = K * (res || 1), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * r));
    c.height = Math.max(1, Math.round(h * r));
    c.style.width = w + 'px';
    c.style.height = h + 'px';
    c.style.left = (x || 0) + 'px';
    c.style.top = (y || 0) + 'px';
    var ctx = c.getContext('2d');
    ctx.scale(c.width / w, c.height / h);
    return {el: c, ctx: ctx};
  }

  function div(className, parent) {
    var d = new Node(className);
    if (parent) parent.appendChild(d);
    return d;
  }

  /** A layer that moves by `depth` px between the two ends of the shelf. */
  function depthLayer(parent, depth) {
    var d = div('wsky-depth', parent);
    d.setAttribute('data-depth', depth);
    return d;
  }

  /** A sprite (a canvas from canvas()) placed in `parent`, at its own size unless its style says another. */
  function image(src, className, parent) {
    var n = div(className, parent);
    n.img = src;
    return n;
  }

  /** A round soft dot (a star that twinkles, a firefly) as a sprite: color stops [[at, css]] out from its middle. */
  function dot(size, stops) {
    var c = canvas(size, size), g = c.ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    for (var i = 0; i < stops.length; i++) g.addColorStop(stops[i][0], stops[i][1]);
    c.ctx.fillStyle = g;
    c.ctx.fillRect(0, 0, size, size);
    return c.el;
  }

  function circle(ctx, x, y, r) {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, Math.PI * 2, false);
  }

  function linear(ctx, y0, y1, stops) {
    var g = ctx.createLinearGradient(0, y0, 0, y1);
    for (var i = 0; i < stops.length; i++) g.addColorStop(stops[i][0], stops[i][1]);
    return g;
  }

  function radial(ctx, x, y, r, stops) {
    var g = ctx.createRadialGradient(x, y, 0, x, y, r);
    for (var i = 0; i < stops.length; i++) g.addColorStop(stops[i][0], stops[i][1]);
    return g;
  }

  /** A soft ellipse (a blurred oval, as a radial gradient stretched): `soft` px of edge past its rim. */
  function softOval(ctx, cx, cy, rx, ry, soft, color, alpha) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(rx + soft, ry + soft);
    var inner = Math.max(0.05, 1 - 2 * soft / (Math.min(rx, ry) + soft));
    ctx.fillStyle = radial(ctx, 0, 0, 1, [[0, css(color, alpha)], [inner * 0.6, css(color, alpha)], [1, css(color, 0)]]);
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  // MARK: - Animations, from the wall clock

  /** "transform: translate3d(1px,2px,0) rotate(3deg)" or "opacity: 0.5" → {transform: [[op, a, b]...]} or {opacity}. */
  function parseDecls(text) {
    var out = {}, parts = text.split(/;\s*/);
    for (var i = 0; i < parts.length; i++) {
      var m = /^\s*(-webkit-)?(transform|opacity)\s*:\s*(.*?)\s*$/.exec(parts[i]);
      if (!m) continue;
      out[m[2]] = m[2] === 'opacity' ? parseFloat(m[3]) : parseTransform(m[3]);
    }
    return out;
  }

  function parseTransform(text) {
    var ops = [], re = /(\w+)\(([^)]*)\)/g, m;
    while ((m = re.exec(text || ''))) {
      var a = m[2].split(','), x = parseFloat(a[0]) || 0, y = a.length > 1 ? parseFloat(a[1]) || 0 : 0;
      if (m[1] === 'translate3d' || m[1] === 'translate') ops.push(['t', x, y]);
      else if (m[1] === 'translateX') ops.push(['t', x, 0]);
      else if (m[1] === 'translateY') ops.push(['t', 0, x]);
      else if (m[1] === 'rotate') ops.push(['r', x * RAD, 0]);
      else if (m[1] === 'scaleY') ops.push(['s', 1, x]);
      else if (m[1] === 'scaleX') ops.push(['s', x, 1]);
      else if (m[1] === 'scale') ops.push(['s', x, a.length > 1 ? y : x]);
      else if (m[1] === 'skewX') ops.push(['k', Math.tan(x * RAD), 0]);
    }
    return ops;
  }

  /**
   * An animation on a node: tracks of keyframes per property ({opacity: [[at 0..1, value]...], transform: [...]}),
   * one cycle of `cycle` seconds placed by the wall clock plus `phase` (0..1). `alternate`: there and back, eased.
   */
  function animate(el, tracks, seconds, phase, alternate) {
    el.anim = {tracks: tracks, seconds: seconds, cycle: alternate ? seconds * 2 : seconds, phase: phase || 0, alternate: !!alternate};
  }

  /**
   * Moves an element between two states, `seconds` each way (`alternate`: there and back, eased; else round and round,
   * linear), at the point of its cycle the wall clock says plus `phase` (0..1). A still scene keeps it at `rest`.
   */
  function move(el, from, to, seconds, phase, alternate, rest) {
    var still0 = rest === undefined ? from : rest;
    if (/^transform:/.test(still0)) transform(el, still0.slice(10)); else el.style.opacity = still0.replace(/^opacity:\s*/, '');
    if (still) return;
    var a = parseDecls(from), b = parseDecls(to), tracks = {};
    for (var k in a) if (a.hasOwnProperty(k) && b.hasOwnProperty(k)) tracks[k] = [[0, a[k]], [1, b[k]]];
    animate(el, tracks, seconds, phase, alternate);
  }

  /** An animation through several keyframes ([percent, declarations]), round and round, from the wall clock. */
  function frames(el, steps, seconds, phase) {
    if (still) return;
    var tracks = {};
    for (var i = 0; i < steps.length; i++) {
      var d = parseDecls(steps[i][1]);
      for (var k in d) if (d.hasOwnProperty(k)) (tracks[k] = tracks[k] || []).push([steps[i][0] / 100, d[k]]);
    }
    animate(el, tracks, seconds, phase, false);
  }

  // A lightning strike: dark, the flash, a flicker, a second flash, dark again (WeatherSky's flash()).
  var FLASH = [[0, 0], [0.86, 0], [0.87, 1], [0.88, 0.1], [0.895, 0.7], [0.92, 0], [1, 0]];

  function clocked(el, name, seconds, phase) {
    if (name === 'wsky-flash') animate(el, {opacity: FLASH}, seconds, phase, false);
  }

  function transform(el, value) {
    el.style.transform = value;
  }

  // MARK: - The sun and the moon over the city

  /**
   * The sun for a moment and a place: its height above the horizon (degrees) and today's sunrise and sunset (ms), from
   * the usual low-precision solar formulas (about a minute off): no time zone involved, only the city's coordinates.
   */
  function sun(ms, lat, lon) {
    var d = ms / 86400000 + 2440587.5 - 2451545.0;
    var g = (357.529 + 0.98560028 * d) * RAD, q = 280.459 + 0.98564736 * d;
    var L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD, e = (23.439 - 0.00000036 * d) * RAD;
    var ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / RAD, dec = Math.asin(Math.sin(e) * Math.sin(L));
    var lst = (280.46061837 + 360.98564736629 * d + lon) % 360;
    var ha = ((lst - ra) % 360 + 540) % 360 - 180;   // the hour angle, -180..180 (0 at the day's noon)
    var la = lat * RAD;
    var elev = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha * RAD)) / RAD;
    var noon = ms - ha / 15.041 * 3600000;
    var cosH = (Math.sin(-0.833 * RAD) - Math.sin(la) * Math.sin(dec)) / (Math.cos(la) * Math.cos(dec));
    var half = cosH <= -1 ? 13 : cosH >= 1 ? -1 : Math.acos(cosH) / RAD / 15.041;   // hours from noon to sunset
    return {elev: elev, rise: half > 0 && half < 12 ? noon - half * 3600000 : 0, set: half > 0 && half < 12 ? noon + half * 3600000 : 0,
      polar: half >= 12 ? 'day' : half <= 0 ? 'night' : ''};
  }

  /** The moon's phase now: k from 1 (new) through 0 (a quarter) to -1 (full), and whether it's growing. */
  function moonPhase(ms) {
    var month = 29.530588853, age = ((ms - 947182440000) / 86400000 % month + month) % month;
    return {k: Math.cos(age / month * Math.PI * 2), waxing: age < month / 2, lit: (1 - Math.cos(age / month * Math.PI * 2)) / 2};
  }

  /**
   * The lit part of the moon as a path: a half disc on the lit side and the terminator back across. The lit side is
   * the right one while it grows, seen from the northern hemisphere (mirrored in the southern one).
   */
  function moonPath(ctx, x, y, r, phase, south) {
    var side = (phase.waxing ? 1 : -1) * (south ? -1 : 1);
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    for (var a = -90; a <= 90; a += 6) ctx.lineTo(x + side * r * Math.cos(a * RAD), y + r * Math.sin(a * RAD));
    for (var yy = r; yy >= -r; yy -= r / 15) ctx.lineTo(x + side * phase.k * Math.sqrt(Math.max(0, r * r - yy * yy)), y + yy);
    ctx.closePath();
  }

  // MARK: - The night sky over the city

  /*
   * The real stars (web/stars.js, the Yale Bright Star Catalogue), the Milky Way, the bright planets and now and then a
   * shooting star, as they stand over the city now. The view faces the pole that's up there (Polaris in the north, the
   * south celestial pole in the south), as if looking past the mountains at it: there the whole sky turns about one
   * point, so it is drawn once and then turned by a single CSS rotation, one turn per sidereal day. Stars fade with the
   * dusk, and the faint ones go under a bright moon that's up.
   */

  var SIDEREAL = 86164.0905;   // seconds in a turn of the sky
  var HORIZON = 790, POLE_X = 900;   // where the horizon lies on the screen (behind the ridges), and the pole's x

  /** Local sidereal time (degrees) for a moment and a longitude. */
  function siderealDeg(ms, lon) {
    var d = ms / 86400000 + 2440587.5 - 2451545.0;
    return ((280.46061837 + 360.98564736629 * d + lon) % 360 + 360) % 360;
  }

  function altitude(ra, dec, ms, lat, lon) {
    var h = (siderealDeg(ms, lon) - ra) * RAD, la = lat * RAD, de = dec * RAD;
    return Math.asin(Math.sin(la) * Math.sin(de) + Math.cos(la) * Math.cos(de) * Math.cos(h)) / RAD;
  }

  /** Ecliptic (degrees) to equatorial: [right ascension, declination]. */
  function equatorial(lambda, beta) {
    var e = 23.4393 * RAD, l = lambda * RAD, b = beta * RAD;
    var x = Math.cos(b) * Math.cos(l), y = Math.cos(b) * Math.sin(l) * Math.cos(e) - Math.sin(b) * Math.sin(e);
    var z = Math.cos(b) * Math.sin(l) * Math.sin(e) + Math.sin(b) * Math.cos(e);
    return [(Math.atan2(y, x) / RAD + 360) % 360, Math.asin(z) / RAD];
  }

  /** The moon's height above the horizon (degrees), from the usual low-precision lunar terms. */
  function moonAltitude(ms, lat, lon) {
    var d = ms / 86400000 + 2440587.5 - 2451545.0;
    var L = 218.316 + 13.176396 * d, M = (134.963 + 13.064993 * d) * RAD, F = (93.272 + 13.229350 * d) * RAD;
    var q = equatorial(L + 6.289 * Math.sin(M), 5.128 * Math.sin(F));
    return altitude(q[0], q[1], ms, lat, lon);
  }

  // The bright planets' orbits (JPL's approximate elements for 1800-2050): a, e, I, L, perihelion, node, then the rates
  // per century; their brightness at 1 AU from the sun and the earth; their color.
  var PLANETS = [
    [[0.72333566, 0.00677672, 3.39467605, 181.97909950, 131.60246718, 76.67984255],
      [0.00000390, -0.00004107, -0.00078890, 58517.81538729, 0.00268329, -0.27769418], -4.4, 0xFFFFF6E0],
    [[1.52371034, 0.09339410, 1.84969142, -4.55343205, -23.94362959, 49.55953891],
      [0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343], -1.5, 0xFFFFB27A],
    [[5.20288700, 0.04838624, 1.30439695, 34.39644051, 14.72847983, 100.47390909],
      [-0.00011607, -0.00013253, -0.00183714, 3034.74612775, 0.21252668, 0.20469106], -9.4, 0xFFFFF0D8],
    [[9.53667594, 0.05386179, 2.48599187, 49.95424423, 92.59887831, 113.66242448],
      [-0.00125060, -0.00050991, 0.00193609, 1222.49362201, -0.41897216, -0.28867794], -8.9, 0xFFF5E2B8]];
  var EARTH = [[1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0],
    [0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0]];

  /** Where a planet is around the sun (AU, ecliptic) at T centuries from J2000. */
  function orbit(el, rate, T) {
    var a = el[0] + rate[0] * T, e = el[1] + rate[1] * T, I = (el[2] + rate[2] * T) * RAD, L = el[3] + rate[3] * T;
    var peri = el[4] + rate[4] * T, node = (el[5] + rate[5] * T) * RAD, M = ((L - peri) % 360 + 540) % 360 - 180, w = (peri - el[5] - rate[5] * T) * RAD;
    var E = M * RAD;
    for (var i = 0; i < 6; i++) E = E - (E - e * Math.sin(E) - M * RAD) / (1 - e * Math.cos(E));
    var x1 = a * (Math.cos(E) - e), y1 = a * Math.sqrt(1 - e * e) * Math.sin(E);
    var cw = Math.cos(w), sw = Math.sin(w), cn = Math.cos(node), sn = Math.sin(node), ci = Math.cos(I), si = Math.sin(I);
    return [(cw * cn - sw * sn * ci) * x1 + (-sw * cn - cw * sn * ci) * y1,
      (cw * sn + sw * cn * ci) * x1 + (-sw * sn + cw * cn * ci) * y1, sw * si * x1 + cw * si * y1];
  }

  /** The planets tonight: [right ascension, declination, magnitude, color]. */
  function planets(ms) {
    var T = (ms / 86400000 + 2440587.5 - 2451545.0) / 36525, earth = orbit(EARTH[0], EARTH[1], T), out = [], e = 23.4393 * RAD;
    for (var i = 0; i < PLANETS.length; i++) {
      var p = orbit(PLANETS[i][0], PLANETS[i][1], T), x = p[0] - earth[0], y = p[1] - earth[1], z = p[2] - earth[2];
      var r = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]), dist = Math.sqrt(x * x + y * y + z * z);
      var ye = y * Math.cos(e) - z * Math.sin(e), ze = y * Math.sin(e) + z * Math.cos(e);
      out.push([(Math.atan2(ye, x) / RAD + 360) % 360, Math.atan2(ze, Math.sqrt(x * x + ye * ye)) / RAD,
        PLANETS[i][2] + 5 * Math.log(r * dist) / Math.LN10, PLANETS[i][3]]);
    }
    return out;
  }

  /** A star's color from its B-V index: blue-white for hot stars, through white and yellow, to orange. */
  var BV = [[-0.4, 0xFF9BB2FF], [0, 0xFFCAD8FF], [0.3, 0xFFF4F4FF], [0.6, 0xFFFFF4E8], [1.0, 0xFFFFD9AE], [1.6, 0xFFFFC27A]];
  function starColor(bv) {
    if (bv <= BV[0][0]) return BV[0][1];
    for (var i = 1; i < BV.length; i++) if (bv <= BV[i][0]) return blend(BV[i - 1][1], BV[i][1], (bv - BV[i - 1][0]) / (BV[i][0] - BV[i - 1][0]));
    return BV[BV.length - 1][1];
  }

  // The galactic pole and the celestial pole's galactic longitude (J2000), for the Milky Way's line across the sky.
  var GAL_RA = 192.85948, GAL_DEC = 27.12825, GAL_L = 122.93192;
  function galactic(l, b) {
    var lr = (GAL_L - l) * RAD, br = b * RAD, gd = GAL_DEC * RAD;
    var dec = Math.asin(Math.sin(br) * Math.sin(gd) + Math.cos(br) * Math.cos(gd) * Math.cos(lr));
    var ra = GAL_RA + Math.atan2(Math.cos(br) * Math.sin(lr), Math.sin(br) * Math.cos(gd) - Math.cos(br) * Math.sin(gd) * Math.cos(lr)) / RAD;
    return [(ra + 360) % 360, dec / RAD];
  }

  // Meteor showers' peaks (month, day): around them, more shooting stars.
  var SHOWERS = [[1, 3], [4, 22], [5, 6], [8, 12], [10, 21], [11, 17], [12, 14]];

  /**
   * The night sky in `parent` for a scene: `o` {now, lat, lon, moonWash (0..1: how much a bright moon up there washes
   * out), milky (0..1)}.
   */
  function starSky(parent, o) {
    var north = o.lat >= 0, pole = Math.abs(o.lat);
    var scale = Math.min(13, (HORIZON - 90) / Math.max(pole, 8)), py = HORIZON - pole * scale;
    var R = 40 + Math.max(Math.sqrt(POLE_X * POLE_X + Math.max(py, HORIZON - py) * Math.max(py, HORIZON - py)),
        Math.sqrt((W - POLE_X) * (W - POLE_X) + Math.max(py, HORIZON - py) * Math.max(py, HORIZON - py)));
    R = Math.ceil(R);
    var lst = siderealDeg(o.now, o.lon), limit = 5.0 - 2.2 * o.moonWash;
    function place(ra, dec) {   // on the turning disc (its centre the pole)
      var p = (north ? 90 - dec : 90 + dec) * scale, h = (lst - ra) * RAD;
      return [R + (north ? -1 : 1) * p * Math.sin(h), R - p * Math.cos(h), p];
    }

    // Above the horizon only: everything below it fades out under the ridges
    var view = div('wsky-part', parent);
    view.mask = [HORIZON - 90, HORIZON];
    var heaven = div('wsky-heaven', view);
    heaven.style.left = (POLE_X - R) + 'px';
    heaven.style.top = (py - R) + 'px';
    heaven.style.width = heaven.style.height = 2 * R + 'px';

    // The Milky Way: a soft band along the galactic plane, brightest toward the galaxy's centre (Sagittarius) and in Cygnus
    if (o.milky > 0.02) {
      // Clouds of light of all sizes scattered about the plane (thicker near it), brightest toward Sagittarius and in
      // Cygnus, with darker lanes where none fall: drawn small and soft, the way it looks to the eye. At full size: its
      // faint gradients, scaled up, would show their dithering as a grid.
      var mw = canvas(2 * R, 2 * R, 0, 0, 1), mx = mw.ctx, tone = 0xFFDCE4FF, mr = random(21);
      for (var n2 = 0; n2 < 900; n2++) {
        var l = mr() * 360, dl = Math.min(l, 360 - l);
        var glow = 0.3 + 0.7 * Math.exp(-dl * dl / 2500) + 0.35 * Math.exp(-(l - 78) * (l - 78) / 150);
        var b = (mr() + mr() + mr() - 1.5) * 9 * (0.6 + 0.4 * glow);
        if (l > 20 && l < 60 && Math.abs(b - 1.5) < 2) continue;   // the Great Rift, in Aquila and Cygnus
        var g = galactic(l, b), q = place(g[0], g[1]);
        if (q[2] > R + 200) continue;
        var size = (1.5 + mr() * 4.5) * scale;
        softOval(mx, q[0], q[1], size, size * (0.6 + mr() * 0.4), size, tone, 0.07 * glow * (0.4 + mr() * 0.6));
      }
      mw.el.style.opacity = o.milky;
      heaven.appendChild(mw.el);
    }

    // The stars, brightest first, down to the faintest the sky shows tonight; the brightest also glow and twinkle
    var sky = canvas(2 * R, 2 * R), sx = sky.ctx, list = window.STARS || [], twinkle = [];
    for (var i = 0; i + 3 < list.length; i += 4) {
      var mag = list[i + 2] / 100;
      if (mag > limit) break;
      var q2 = place(list[i] / 100, list[i + 1] / 100);
      if (q2[2] > R) continue;
      // Size and brightness from the magnitude: never under a pixel and a half, so the faint ones still show on a TV
      var color = starColor(list[i + 3] / 100), r = clamp(2.4 - 0.3 * mag, 0.8, 3.2);
      var a = clamp(0.5 + (limit - mag) / 3, 0.35, 1);
      if (mag < 1.6) twinkle.push([q2[0], q2[1], r, color, i]);
      if (mag < 2.2) {
        sx.fillStyle = radial(sx, q2[0], q2[1], r * 4.5, [[0, css(color, 0.22 * a)], [1, css(color, 0)]]);
        sx.fillRect(q2[0] - r * 4.5, q2[1] - r * 4.5, r * 9, r * 9);
      }
      sx.fillStyle = css(color, a);
      sx.beginPath();
      circle(sx, q2[0], q2[1], r);
      sx.fill();
    }
    heaven.appendChild(sky.el);
    // What twinkles and flashes by turns with the sky too, but apart from the still field (which is cached), clipped
    // above the horizon instead of faded into it.
    var sparks = div('wsky-part', parent), sparkle = div('wsky-heaven', sparks);
    sparkle.fast = true;
    sparks.clipH = HORIZON - 60;
    sparkle.style.left = heaven.style.left;
    sparkle.style.top = heaven.style.top;
    sparkle.style.width = sparkle.style.height = heaven.style.width;
    var rnd = random(13);
    for (i = 0; i < twinkle.length; i++) {
      var t = twinkle[i], twin = image(dot(t[2] * 3.2, [[0, css(t[3])], [0.3, css(t[3])], [0.7, css(t[3], 0)], [1, css(t[3], 0)]]), 'wsky-star', sparkle);
      twin.style.left = (t[0] - t[2] * 1.6) + 'px';
      twin.style.top = (t[1] - t[2] * 1.6) + 'px';
      twin.style.width = twin.style.height = t[2] * 3.2 + 'px';
      twin.fast = true;
      move(twin, 'opacity: 0.15', 'opacity: 0.85', 1.2 + rnd() * 1.8, rnd(), true, 'opacity: 0.5');
    }

    // The planets: steady points, bright as they are tonight
    var ps = planets(o.now);
    for (i = 0; i < ps.length; i++) {
      var pp = ps[i];
      if (pp[2] > limit) continue;
      var q3 = place(pp[0], pp[1]);
      if (q3[2] > R) continue;
      var pr = clamp(2.2 - 0.3 * pp[2], 1.4, 3.6), pc = pp[3];
      sx.fillStyle = radial(sx, q3[0], q3[1], pr * 5, [[0, css(pc, 0.3)], [1, css(pc, 0)]]);
      sx.fillRect(q3[0] - pr * 5, q3[1] - pr * 5, pr * 10, pr * 10);
      sx.fillStyle = css(pc);
      sx.beginPath();
      circle(sx, q3[0], q3[1], pr);
      sx.fill();
    }

    // The sky turns about the pole, one turn per sidereal day, from where it stands now
    move(heaven, 'transform: rotate(0deg)', 'transform: rotate(' + (north ? -360 : 360) + 'deg)', SIDEREAL, -(o.now / 1000 / SIDEREAL), false,
        'transform: rotate(0deg)');
    move(sparkle, 'transform: rotate(0deg)', 'transform: rotate(' + (north ? -360 : 360) + 'deg)', SIDEREAL, -(o.now / 1000 / SIDEREAL), false,
        'transform: rotate(0deg)');

    // Shooting stars, now and then (more around a shower's peak), in the part of the sky above the horizon
    var day = new Date(o.now), shower = false;
    for (i = 0; i < SHOWERS.length; i++) {
      var peak = new Date(day.getFullYear(), SHOWERS[i][0] - 1, SHOWERS[i][1]);
      if (Math.abs(day - peak) < 3 * 86400000) shower = true;
    }
    var cycles = shower ? [17, 23, 31, 41, 53, 67] : [53, 89, 131];
    for (i = 0; i < cycles.length && !still; i++) {
      var streak = canvas(260, 6), sk = streak.ctx, x0 = 300 + rnd() * 1300, y0 = 40 + rnd() * 300, angle = 18 + rnd() * 30;
      var grad = sk.createLinearGradient(0, 0, 260, 0);
      grad.addColorStop(0, css(0x00FFFFFF));
      grad.addColorStop(1, css(0xFFF4F7FF));
      sk.fillStyle = grad;
      sk.beginPath();
      sk.moveTo(0, 3);
      sk.lineTo(254, 1.5);
      sk.arc(254, 3, 1.5, -Math.PI / 2, Math.PI / 2, false);
      sk.closePath();
      sk.fill();
      streak.el.style.opacity = 0;
      streak.el.fast = true;
      sparks.appendChild(streak.el);
      var dx = Math.cos(angle * RAD) * 240, dy = Math.sin(angle * RAD) * 240;
      var start = 'translate3d(' + x0 + 'px,' + y0 + 'px,0) rotate(' + angle + 'deg)';
      var end = 'translate3d(' + Math.round(x0 + dx) + 'px,' + Math.round(y0 + dy) + 'px,0) rotate(' + angle + 'deg)';
      frames(streak.el, [[0, 'opacity: 0; transform: ' + start], [96, 'opacity: 0; transform: ' + start],
        [96.6, 'opacity: 1'], [98.4, 'opacity: 0; transform: ' + end], [100, 'opacity: 0; transform: ' + end]], cycles[i], rnd());
    }
    return view;
  }

  // MARK: - The sky, from the sun's height

  /*
   * The sky as it looks for the sun's real height above the horizon (degrees): a deep blue overhead fading to a pale
   * horizon by day; near sunrise and sunset, orange only in a low band over the horizon; then the twilights (the pink
   * belt over a blue horizon, nautical blues, the last of the light) and the night. Each keyframe: the zenith, the sky
   * halfway down, the horizon, the far and the near ridges (the far ones melting into the horizon's haze), the sun.
   */
  var ELEV = [-18, -12, -8, -4, -1, 1, 4, 10, 25, 60];
  var SKY = [
    [0xFF05080F, 0xFF0A1020, 0xFF121B2E, 0xFF1A2333, 0xFF07090E, 0],
    [0xFF081022, 0xFF13203A, 0xFF22304C, 0xFF232F45, 0xFF090D15, 0],
    [0xFF0F1D3C, 0xFF243A62, 0xFF4A5778, 0xFF333F59, 0xFF0E131D, 0],
    [0xFF22396A, 0xFF5A6E9A, 0xFFC29690, 0xFF4A5470, 0xFF161B26, 0],
    [0xFF2E4C86, 0xFF7C90B8, 0xFFEDA678, 0xFF5A617C, 0xFF1C222C, 0xFFFF9A5A],
    [0xFF3A62A0, 0xFF9AB0CF, 0xFFF4C28E, 0xFF6C7890, 0xFF232B35, 0xFFFFB46A],
    [0xFF3F6CB0, 0xFFA6BFDC, 0xFFEAD9C0, 0xFF7B8BA2, 0xFF28333D, 0xFFFFD49A],
    [0xFF3A6FBF, 0xFF9CC0E6, 0xFFDCE7EF, 0xFF8C9FB5, 0xFF2B3942, 0xFFFFF1D6],
    [0xFF2F68BE, 0xFF7FAEE3, 0xFFCFE2F2, 0xFF91A7BE, 0xFF2A3840, 0xFFFFFBF0],
    [0xFF2560B8, 0xFF6FA3DF, 0xFFC6DDF1, 0xFF93AAC1, 0xFF28363E, 0xFFFFFFFA]];
  // Each weather by day and by night: zenith, horizon, far and near ridges; how much it covers the clear sky's colors;
  // how much of the sun (or the moon) shows through it.
  var WEATHER_DAY = [[0, 0, 0, 0], [0xFF4A78B8, 0xFFD4E2EE, 0xFF8FA3B6, 0xFF2E3C46],
    [0xFF9AA4AF, 0xFFC9CED3, 0xFF8E98A3, 0xFF3A434C], [0xFF78828D, 0xFFA9B1B9, 0xFF7A8590, 0xFF2E363E],
    [0xFF3C434C, 0xFF5F6770, 0xFF4E5761, 0xFF1A1F25], [0xFFC4C9CE, 0xFFDCDFE2, 0xFFC9CED3, 0xFF6A737C]];
  var WEATHER_NIGHT = [[0, 0, 0, 0], [0xFF0B1222, 0xFF1A2438, 0xFF222D40, 0xFF080B11],
    [0xFF161B23, 0xFF232A34, 0xFF2A313B, 0xFF0C0F14], [0xFF12161D, 0xFF1E242C, 0xFF262D36, 0xFF0A0D11],
    [0xFF0A0C10, 0xFF161A20, 0xFF1E232A, 0xFF06080A], [0xFF20252D, 0xFF2E343D, 0xFF373E48, 0xFF141920]];
  var TINT = [0, 0.15, 0.7, 0.8, 0.88, 0.75], SHOWS = [1, 0.95, 0.25, 0, 0, 0.45], CLOUDS = [0, 4, 7, 6, 7, 0];
  var CLOUD_TONE = [0xFFFFFFFF, 0xFFF7F9FB, 0xFFD5D9DE, 0xFFA4ACB4, 0xFF5C646E, 0xFFE2E5E8];

  /** The clear sky for the sun's height, eased between the keyframes. */
  function clearSky(elev) {
    var e = clamp(elev, ELEV[0], ELEV[ELEV.length - 1]), i = 0;
    while (i < ELEV.length - 2 && ELEV[i + 1] <= e) i++;
    var t = smooth((e - ELEV[i]) / (ELEV[i + 1] - ELEV[i])), a = SKY[i], b = SKY[i + 1], out = [];
    for (var j = 0; j < 5; j++) out.push(blend(a[j], b[j], t));
    out.push(a[5] && b[5] ? blend(a[5], b[5], t) : a[5] || b[5]);
    return out;
  }

  /** The look for a weather with the sun at `elev`: the clear sky's colors, covered by the weather's. */
  function look(kind, elev) {
    var c = clearSky(elev), n = smooth((-2 - elev) / 10), s = TINT[kind], d = WEATHER_DAY[kind], q = WEATHER_NIGHT[kind];
    var l = {zenith: c[0], mid: c[1], horizon: c[2], far: c[3], near: c[4], sun: c[5], night: n, elev: elev};
    if (s > 0) {
      l.zenith = blend(l.zenith, blend(d[0], q[0], n), s);
      l.horizon = blend(l.horizon, blend(d[1], q[1], n), s);
      l.mid = blend(l.zenith, l.horizon, 0.55);
      l.far = blend(l.far, blend(d[2], q[2], n), s);
      l.near = blend(l.near, blend(d[3], q[3], n), s);
    }
    l.shows = SHOWS[kind];
    l.stars = smooth((-6 - elev) / 8) * (kind <= PARTLY ? 1 : kind === CLOUDY ? 0.35 : 0);
    l.clouds = CLOUDS[kind];
    l.fog = kind === FOG;
    // Haze: a misty morning or evening near the horizon, more in grey weather
    l.mist = (0.55 + 0.6 * smooth((12 - elev) / 14)) * (kind > PARTLY ? 1.4 : 1);
    return l;
  }

  /** Where the sun (or the moon) stands on the screen for its height: low ones behind the ridges. */
  function sunY(elev) { return clamp(765 - elev * 7.4, 100, 830); }

  /** The mist: long soft streaks of one color. */
  function mist(color) {
    var m = canvas(2600, 260), rnd = random(7);
    for (var i = 0; i < 18; i++) {
      var a = 0.45 + rnd() * 0.4, cx = rnd() * 2600, cy = 110 + rnd() * 50, rx = 180 + rnd() * 260, ry = 26 + rnd() * 26;
      softOval(m.ctx, cx, cy, rx, ry, 40, color, a);
    }
    return m.el;
  }

  /** A tile of rain streaks, seamless top to bottom. */
  function rainTile(near, count, color, width) {
    var tw = 960, th = 540, t = canvas(tw, th), ctx = t.ctx, rnd = random(near ? 29 : 31);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (var i = 0; i < count; i++) {
      var x = rnd() * tw, y = rnd() * th, len = near ? 90 + rnd() * 60 : 50 + rnd() * 40;
      for (var dy = -th; dy <= 0; dy += th) {   // and a tile up, for the streaks that cross its bottom edge
        ctx.moveTo(x, y + dy);
        ctx.lineTo(x, y + dy + len);
      }
    }
    ctx.stroke();
    return t.el;
  }

  /** Rain falling on the slant: a tile scrolled down inside a skewed layer, near and far. */
  function rain(layer, heavy, colors, widths, slantDeg, counts) {
    for (var k = 0; k < 2; k++) {
      var slant = div('wsky-rain', layer), sheet = div('wsky-sheet', slant), near = k === 1;
      sheet.fast = true;
      transform(slant, 'skewX(' + -slantDeg + 'deg)');
      sheet.tile = rainTile(near, counts[k], colors[k], widths[k]);
      var speed = (near ? 2600 : 1600) * (heavy ? 1.25 : 1);
      move(sheet, 'transform: translate3d(0,0,0)', 'transform: translate3d(0,540px,0)', Math.round(540 / speed * 1000) / 1000, k * 0.37);
    }
  }

  /** A tile of snowflakes, seamless top to bottom: soft round flakes of one size range. */
  function snowTile(seed, count, r0, r1, color, alpha, edge) {
    var tw = 960, th = 540, t = canvas(tw, th), ctx = t.ctx, rnd = random(seed);
    for (var i = 0; i < count; i++) {
      var x = rnd() * tw, y = rnd() * th, r = r0 + rnd() * (r1 - r0), a = alpha * (0.6 + rnd() * 0.4);
      for (var dy = -th; dy <= th; dy += th) {   // across the tile's edges too
        if (y + dy + r < 0 || y + dy - r > th) continue;
        // A soft rim a little darker than the flake, so white flakes still read against a pale winter sky
        ctx.fillStyle = radial(ctx, x, y + dy, r, [[0, css(color, a)], [0.5, css(color, a * 0.9)], [0.72, css(edge, a * 0.45)], [1, css(edge, 0)]]);
        ctx.fillRect(x - r, y + dy - r, r * 2, r * 2);
      }
    }
    return t.el;
  }

  /** Snow: three depths of flakes, falling slowly and swaying from side to side, the near ones bigger and faster. */
  function snow(layer, n) {
    var color = blend(0xFFFFFFFF, 0xFFD8E0EE, n), alpha = 0.9 - 0.2 * n;
    var depths = [[61, 70, 1.2, 2.4, 45, 18, 7], [62, 40, 2, 3.6, 75, 30, 5], [63, 18, 3.5, 6, 120, 45, 4]];
    for (var i = 0; i < 3; i++) {
      var d = depths[i], sway = div('wsky-snow', layer), sheet = div('wsky-sheet', sway);
      sway.fast = sheet.fast = true;
      sheet.tile = snowTile(d[0], d[1], d[2], d[3] * 1.25, color, alpha, blend(0xFF7A8699, 0xFF1A2232, n));
      move(sheet, 'transform: translate3d(0,0,0)', 'transform: translate3d(0,540px,0)', Math.round(540 / d[4] * 100) / 100, i * 0.29);
      move(sway, 'transform: translate3d(' + -d[5] + 'px,0,0)', 'transform: translate3d(' + d[5] + 'px,0,0)', d[6], i * 0.37, true,
          'transform: translate3d(0,0,0)');
    }
  }

  /** Lightning: two strikes in turn, each lighting the whole sky (that stays put) with its bolt in the middle depth. */
  function lightning(scene, before, mid) {
    var bolts = [[1180, -20, [150, 0, 118, 188, 162, 200, 96, 413, 140, 423, 60, 700], [118, 188, 70, 288]],
      [330, -10, [110, 0, 84, 198, 122, 211, 70, 446, 104, 455, 40, 726], null]];
    for (var b = 0; b < 2; b++) {
      var flash = div('wsky-strike', null), strike = div('wsky-strike', mid), bolt = canvas(W, H), bx = bolt.ctx;
      flash.fast = strike.fast = true;
      flash.fill = css(0xFFE8EEFF, 0.5);
      scene.insertBefore(flash, before);
      var at = bolts[b], pts = at[2];
      bx.translate(at[0], at[1]);
      bx.beginPath();
      bx.moveTo(pts[0], pts[1]);
      for (var q = 2; q < pts.length; q += 2) bx.lineTo(pts[q], pts[q + 1]);
      if (at[3]) { bx.moveTo(at[3][0], at[3][1]); bx.lineTo(at[3][2], at[3][3]); }
      bx.lineJoin = 'round';
      bx.lineCap = 'round';
      bx.shadowColor = css(0xFFA0B9FF);
      bx.shadowBlur = 16 * K;
      bx.strokeStyle = css(0xFFA0B9FF, 0.6);
      bx.lineWidth = 18;
      bx.stroke();
      bx.shadowBlur = 0;
      bx.strokeStyle = css(0xFFF4F7FF);
      bx.lineWidth = 6;
      bx.stroke();
      strike.appendChild(bolt.el);
      if (!still) {   // still, a storm is only dark (.wsky-strike starts hidden)
        clocked(flash, 'wsky-flash', 7.5, b ? 3.9 / 7.5 : 0, false);
        clocked(strike, 'wsky-flash', 7.5, b ? 3.9 / 7.5 : 0, false);
      }
    }
  }

  // MARK: - The seasons

  /*
   * The year as four weights (winter, spring, summer, autumn) that add up to one: each season is whole at its middle
   * (astronomically: about 4 February, 5 May, 7 August and 7 November in the north; six months on in the south), and
   * between two middles one hands over to the next on a smooth curve, so late May is half spring, half summer. Near the
   * equator the seasons barely show, so `amp` takes them down there. Colors are tinted by the weights, and each season
   * brings its own things: cherry petals in spring, fireflies at dusk in summer, falling leaves in autumn, frost on the
   * glass and a dusting of white on the peaks in winter (more on a day that is really cold).
   */
  var PEAKS = [35, 125.5, 219, 311];   // day of the year of each season's middle: winter, spring, summer, autumn
  // Tints for each season (winter, spring, summer, autumn): the horizon (crisp in winter, hazy in summer), the far
  // and the near ridges (bare, fresh green, deep green, rust).
  var SEASON_HORIZON = [0xFFD3E2F1, 0xFFDCE8EC, 0xFFE4E9EA, 0xFFDDE3E6];
  var SEASON_FAR = [0xFF9AAAC0, 0xFF96AAA0, 0xFF8FA39A, 0xFFA59A8C];
  var SEASON_NEAR = [0xFF2E3A48, 0xFF33493A, 0xFF27402F, 0xFF4A3B2C];

  function seasons(ms, lat) {
    var start = Date.UTC(new Date(ms).getUTCFullYear(), 0, 1), day = (ms - start) / 86400000;
    if (lat < 0) day = (day + 182.6) % 365.25;
    if (day < PEAKS[0]) day += 365.25;   // early January: still on the way from last autumn's middle to winter's
    var peaks = PEAKS.concat([PEAKS[0] + 365.25]), w = [0, 0, 0, 0];
    for (var i = 0; i < 4; i++) {
      if (day < peaks[i] || day >= peaks[i + 1]) continue;
      var t = smooth((day - peaks[i]) / (peaks[i + 1] - peaks[i]));
      w[i] = 1 - t;
      w[(i + 1) % 4] = t;
    }
    return {w: w, amp: clamp((Math.abs(lat) - 8) / 22, 0, 1)};
  }

  /** A color for the season: the four tints mixed by the weights. */
  function seasonColor(tints, season) {
    var acc = [0, 0, 0, 0];
    for (var i = 0; i < 4; i++) {
      var c = argb(tints[i]);
      for (var j = 0; j < 4; j++) acc[j] += c[j] * season.w[i];
    }
    return ((Math.round(acc[0]) * 256 + Math.round(acc[1])) * 256 + Math.round(acc[2])) * 256 + Math.round(acc[3]);
  }

  function seasonTint(color, tints, season, strength) {
    return season ? blend(color, seasonColor(tints, season), strength * season.amp) : color;
  }

  /** A falling thing (a petal, a leaf): from above the screen to below it, drifting with the wind and turning. */
  function falling(layer, art, w, h, x0, seconds, phase, drift, spin) {
    var img = image(art, 'wsky-cloud', layer), steps = [], n = 8;
    img.particle = true;
    img.style.width = w + 'px';
    img.style.height = h + 'px';
    for (var i = 0; i <= n; i++) {
      var f = i / n, x = Math.round(x0 + drift * f + Math.sin(f * Math.PI * 4 + phase * 6) * 70), y = Math.round(-60 + f * 1200);
      steps.push([Math.round(f * 1000) / 10, 'transform: translate3d(' + x + 'px,' + y + 'px,0) rotate(' + Math.round(spin * f + Math.sin(f * 9 + phase * 4) * 40) + 'deg)']);
    }
    var at = phase;
    transform(img, 'translate3d(' + Math.round(x0 + drift * at) + 'px,' + Math.round(-60 + at * 1200) + 'px,0) rotate(' + Math.round(spin * at) + 'deg)');
    frames(img, steps, seconds, phase);
    return img;
  }

  function petalArt(rnd) {
    var c = canvas(20, 14), x = c.ctx, tone = blend(0xFFF2A9BE, 0xFFF7C4D2, rnd());
    x.save();
    x.translate(10, 7);
    x.scale(9, 6);
    x.fillStyle = radial(x, -0.2, -0.2, 1.2, [[0, css(blend(tone, 0xFFFFFFFF, 0.5))], [0.55, css(tone)], [1, css(blend(tone, 0xFFC7607E, 0.45))]]);
    x.beginPath();
    circle(x, 0, 0, 1);
    x.fill();
    x.restore();
    return c.el;
  }

  function leafArt(rnd) {
    var colors = [0xFFC0602A, 0xFFD89A3A, 0xFF9C3A22, 0xFFB57B32, 0xFFCF7A2E], tone = colors[Math.floor(rnd() * colors.length)];
    var c = canvas(36, 22), x = c.ctx;
    x.beginPath();
    x.moveTo(2, 11);
    x.quadraticCurveTo(14, -2, 34, 11);
    x.quadraticCurveTo(14, 24, 2, 11);
    x.closePath();
    x.fillStyle = linear(x, 0, 22, [[0, css(blend(tone, 0xFFFFE2A8, 0.25))], [1, css(blend(tone, 0xFF4A1C0C, 0.3))]]);
    x.fill();
    x.strokeStyle = css(blend(tone, 0xFF3A1606, 0.5), 0.7);
    x.lineWidth = 1;
    x.beginPath();
    x.moveTo(3, 11);
    x.lineTo(33, 11);
    x.stroke();
    return c.el;
  }

  /** Frost growing in from the glass's corners: a white haze and fine crystals, stronger on a day that is below zero. */
  function frost(layer, strength, night) {
    var c = canvas(W, H), x = c.ctx, rnd = random(31), color = night ? 0xFFC8D4E6 : 0xFFFFFFFF;
    var corners = [[0, 0], [W, 0], [0, H], [W, H]];
    for (var i = 0; i < 4; i++) {
      var cx = corners[i][0], cy = corners[i][1];
      x.fillStyle = radial(x, cx, cy, 420, [[0, css(color, 0.45 * strength)], [0.5, css(color, 0.14 * strength)], [1, css(color, 0)]]);
      x.fillRect(cx - 420, cy - 420, 840, 840);
      x.strokeStyle = css(color, 0.5 * strength);
      x.lineWidth = 0.8;
      for (var j = 0; j < 26; j++) {   // crystals: a few short branching strokes from near the corner
        var a = (cx ? Math.PI : 0) + (cy ? -1 : 1) * (cx ? -1 : 1) * rnd() * Math.PI / 2, len = 40 + rnd() * 170;
        var px = cx + Math.cos(a) * rnd() * 90, py = cy + Math.sin(a) * rnd() * 90;
        x.beginPath();
        x.moveTo(px, py);
        var ex = px + Math.cos(a) * len, ey = py + Math.sin(a) * len;
        x.lineTo(ex, ey);
        for (var k = 1; k <= 3; k++) {
          var bx = px + Math.cos(a) * len * k / 4, by = py + Math.sin(a) * len * k / 4, bl = len * (0.35 - k * 0.07);
          x.moveTo(bx, by);
          x.lineTo(bx + Math.cos(a + 0.7) * bl, by + Math.sin(a + 0.7) * bl);
          x.moveTo(bx, by);
          x.lineTo(bx + Math.cos(a - 0.7) * bl, by + Math.sin(a - 0.7) * bl);
        }
        x.stroke();
      }
    }
    layer.appendChild(c.el);
  }

  /**
   * Heat shimmer over the far ridges on a hot summer day: thin wavy strips of the horizon's haze, a little lighter
   * than the air around them, quivering and sliding sideways at a few seconds' pace, as hot air bends the light over
   * the distant land. Not a real distortion (that needs an animated SVG filter, too heavy for a TV): strips the
   * compositor moves, each at its own pace.
   */
  function shimmer(layer, strength, haze) {
    var rnd = random(53), light = blend(haze, 0xFFFFFFFF, 0.5);
    for (var i = 0; i < 4; i++) {
      // A strip of short, soft, flattened glints of light, scattered along the far crests
      var h = 24, y = 706 + i * 13 + rnd() * 8, strip = canvas(2400, h, -240, y), sx = strip.ctx;
      for (var k = 0; k < 70; k++) {
        var rx = 30 + rnd() * 110, ry = 1.2 + rnd() * 2.2;
        softOval(sx, rnd() * 2400, h / 2 + (rnd() - 0.5) * 8, rx, ry, 3 + ry, light, (0.18 + rnd() * 0.2) * strength);
      }
      strip.el.fast = true;
      layer.appendChild(strip.el);
      var dx = Math.round(6 + rnd() * 8), period = 1.1 + rnd() * 1.3, o = function (v) { return (v * Math.min(1, strength + 0.2)).toFixed(2); };
      frames(strip.el, [[0, 'opacity: ' + o(0.3) + '; transform: translate3d(0,0,0) scaleY(1)'],
        [25, 'opacity: ' + o(0.75) + '; transform: translate3d(' + Math.round(dx * 0.5) + 'px,-1px,0) scaleY(1.7)'],
        [50, 'opacity: ' + o(0.4) + '; transform: translate3d(' + dx + 'px,1px,0) scaleY(0.7)'],
        [75, 'opacity: ' + o(0.7) + '; transform: translate3d(' + Math.round(dx * 0.5) + 'px,0,0) scaleY(1.4)'],
        [100, 'opacity: ' + o(0.3) + '; transform: translate3d(0,0,0) scaleY(1)']], period, rnd());
      if (still) strip.el.style.opacity = o(0.5);
    }
  }

  /**
   * The season's things in front of the sky: petals, fireflies, leaves, frost. `n` 0 day .. 1 night; `calm` false in
   * rain, storms, snow and fog (then only the frost).
   */
  function seasonThings(scene, near, ctx, n, calm) {
    var se = ctx.season;
    if (!se || se.amp <= 0) return;
    var w = se.w, amp = se.amp, rnd = random(41), i;
    if (calm) {
      var petals = Math.round(16 * w[1] * amp * (1 - 0.9 * n));   // at night only a few, in the dark
      if (petals > 0) {
        var pl = depthLayer(scene, NEAR * 0.5), pa = [petalArt(rnd), petalArt(rnd), petalArt(rnd)];
        for (i = 0; i < petals; i++) {
          var size = 0.8 + rnd() * 0.7;
          falling(pl, pa[i % 3], 20 * size, 14 * size, rnd() * 1700 - 200, 16 + rnd() * 10, rnd(), 260 + rnd() * 200, 300 + rnd() * 300);
        }
      }
      var leaves = Math.round(14 * w[3] * amp);
      if (leaves > 0) {
        var ll = depthLayer(scene, NEAR * 0.6);
        for (i = 0; i < leaves; i++) {
          var ls = 0.7 + rnd() * 0.6;
          falling(ll, leafArt(rnd), 36 * ls, 22 * ls, rnd() * 1700 - 200, 12 + rnd() * 9, rnd(), 180 + rnd() * 260, 500 + rnd() * 500);
        }
      }
      // Fireflies: summer, once the dusk has come, low over the ground, drifting and blinking each at its own pace
      var flies = Math.round(22 * w[2] * amp * smooth((n - 0.25) / 0.35));
      var firefly = flies > 0 ? dot(22, [[0, css(0xFFFAFFD0)], [0.1, css(0xFFFAFFD0)], [0.22, css(0xFFE0F58A, 0.7)], [0.45, css(0xFFD8F07A, 0.18)], [0.7, css(0xFFD8F07A, 0)], [1, css(0xFFD8F07A, 0)]]) : null;
      for (i = 0; i < flies; i++) {
        var fly = image(firefly, 'wsky-star', near), fx = 80 + rnd() * 1760, fy = 720 + rnd() * 270, dx = 30 + rnd() * 50, dy = 15 + rnd() * 30;
        fly.particle = true;
        fly.style.left = fx + 'px';
        fly.style.top = fy + 'px';
        fly.style.width = fly.style.height = '22px';
        frames(fly, [[0, 'opacity: 0; transform: translate3d(0,0,0)'], [12, 'opacity: 1'], [30, 'opacity: 0.15'],
          [45, 'opacity: 0.9; transform: translate3d(' + dx + 'px,' + -dy + 'px,0)'], [60, 'opacity: 0'],
          [100, 'opacity: 0; transform: translate3d(' + Math.round(dx * 0.4) + 'px,' + dy + 'px,0)']], 4 + rnd() * 5, rnd());
        if (still) fly.style.opacity = 0.7;
      }
    }
    // Frost on the glass: winter, stronger when it's really freezing (up to 3 °C it still forms at night)
    var cold = ctx.temp === null ? 0.6 : clamp((4 - ctx.temp) / 6, 0, 1);
    var rime = w[0] * amp * cold;
    if (rime > 0.12) frost(depthLayer(scene, 0), rime, n > 0.5);
  }

  // MARK: - Mountains (InkSky)

  // Ridges far to near: base line, height, wave, phase; everything above TOP is sky.
  var RIDGES = [[792, 57, 0.0024, 0.4], [828, 69, 0.0030, 2.1], [870, 81, 0.0036, 4.0], [918, 90, 0.0042, 1.2],
    [966, 96, 0.0048, 3.3], [1014, 99, 0.0054, 5.1]];
  var TOP = 650, MARGIN = 160, RES = [0.5, 0.75, 1];   // the far ridges sit in mist: drawn smaller, scaled up
  // Soft cloud washes: overlapping ellipses [x, y, rx, ry, opacity] in an 1100 x 300 box.
  var WASHES = [[[560, 150, 420, 70, 0.55], [520, 140, 300, 52, 0.95], [700, 160, 240, 44, 0.85], [330, 168, 200, 34, 0.7]],
    [[540, 150, 400, 64, 0.55], [460, 150, 280, 48, 0.9], [680, 140, 260, 56, 0.95]],
    [[560, 155, 440, 72, 0.5], [600, 145, 320, 54, 0.95], [380, 165, 180, 34, 0.75]]];
  // Partly cloudy keeps one composition (upper left, right of the sun, two faint ones): x, y, size, opacity.
  var ANCHORS = [[-260, 20, 1.15, 1], [930, 240, 1.25, 1], [1250, -40, 0.8, 0.7], [380, 410, 0.9, 0.55]];
  var CLOUD_Y = [30, 280, 150, 500, 30, 360, 200, 460];

  var inkClouds = (function () {   // each drifting cloud's height, length, thickness, crossing time and start
    var r = random(5), out = [];
    for (var i = 0; i < 8; i++) out.push({y: CLOUD_Y[i] + r() * 30, len: 0.85 + r() * 0.7, th: 0.6 + r() * 0.7, dur: 160 + r() * 120, ph: r()});
    return out;
  })();

  var glass = (function () {   // raindrops on the glass: 440 still drops and 9 running ones
    var g = random(77), drops = [], runners = [];
    for (var i = 0; i < 440; i++) {
      var u = g();
      drops.push({r: u < 0.5 ? 3 + g() * 3.5 : u < 0.88 ? 6.5 + g() * 6 : 12.5 + g() * 10, x: g() * 1920, y: g() * 1080, sq: 0.92 + g() * 0.22});
    }
    for (i = 0; i < 9; i++) runners.push({x: 60 + g() * 1800, r: 8 + g() * 6, speed: 35 + g() * 80, ph: g(), wob: g() * 6});
    return {drops: drops, runners: runners};
  })();

  function ridgeY(x, r) {
    var f = r[2], ph = r[3];
    var v = 0.5 * Math.sin(x * f + ph) + 0.25 * Math.sin(x * f * 2.1 + ph * 1.3) + 0.12 * Math.sin(x * f * 4.3 + ph * 0.7)
        + 0.06 * Math.sin(x * f * 8.7 + ph * 2.1);
    v += 0.45 * Math.pow(Math.max(0, Math.sin(x * f * 0.6 + ph * 0.4)), 3);
    return r[0] - r[1] * v * (0.45 + 0.85 * clamp(x / 1920, 0, 1));   // low on the left (under the clock), tall on the right
  }

  /** A soft cloud wash: a few overlapping ellipses melted together, like a watercolor (no outline). */
  function inkCloud(shape, tone, fade) {
    var c = canvas(1100, 300, 0, 0, 0.5);
    for (var i = 0; i < WASHES[shape].length; i++) {
      var e = WASHES[shape][i];
      softOval(c.ctx, e[0], e[1], e[2], e[3], 60, opaque(tone), e[4] * fade);
    }
    return c.el;
  }

  /** One drop, drawn once: a clear body darker at the top and lighter at the bottom, a shadow edge, a highlight. */
  function dropSprite(night) {
    var c = canvas(128, 128), ctx = c.ctx, x = 64, y = 64, r = 128 * 0.42;
    ctx.beginPath();
    circle(ctx, x, y, r);
    ctx.fillStyle = linear(ctx, y - r, y + r, [[0, css(night ? 0x6B040812 : 0x421C2A3A)], [0.55, css(night ? 0x2E3C4B64 : 0x2EB4C8D7)],
      [1, css(night ? 0x80CDDCF5 : 0x99FFFFFF)]]);
    ctx.fill();
    ctx.lineCap = 'round';
    ctx.lineWidth = 128 * 0.045;
    ctx.strokeStyle = css(night ? 0x73000000 : 0x4714202E);
    ctx.beginPath();
    ctx.arc(x, y, r - 2.5, 22 * RAD, 162 * RAD, false);
    ctx.stroke();
    ctx.lineWidth = 128 * 0.025;
    ctx.strokeStyle = css(night ? 0x40DCE6FA : 0x8CFFFFFF);
    ctx.beginPath();
    ctx.arc(x, y, r - 2.5, 198 * RAD, 288 * RAD, false);
    ctx.stroke();
    ctx.fillStyle = css(night ? 0xE6F4F7FF : 0xF2FFFFFF);
    ctx.save();
    ctx.translate(x - r * 0.36, y - r * 0.38);
    ctx.rotate(-34 * RAD);
    ctx.scale(r * 0.26, r * 0.16);
    ctx.beginPath();
    circle(ctx, 0, 0, 1);
    ctx.fill();
    ctx.restore();
    ctx.beginPath();
    circle(ctx, x + r * 0.3, y + r * 0.45, r * 0.07);
    ctx.fill();
    return c.el;
  }

  function wobble(y, w) { return Math.sin(y * 0.018 + w) * 5 + Math.sin(y * 0.051 + w * 2) * 2; }

  /** Raindrops on the glass: a faint veil, drops of all sizes, big ones running down with a wet trail. */
  function glassLayer(layer, level, night) {
    var sprite = dropSprite(night), pane = canvas(W, H), px = pane.ctx;
    px.fillStyle = css(night ? 0x2E141E30 : 0x29E1E8EE);
    px.fillRect(0, 0, W, H);
    var count = level === 0 ? 130 : level === 1 ? 200 : 280, small = level === 0 ? 0.7 : 1;
    px.fillStyle = css(night ? 0x59D2DCF0 : 0x99FFFFFF);
    for (var i = 0; i < count; i++) {
      var d = glass.drops[i], r = d.r * small;
      if (r < 1.4) { px.fillRect(d.x, d.y, 1.5, 1.5); continue; }
      px.drawImage(sprite, d.x - r * 1.19, d.y - r * 1.19 * d.sq, r * 2.38, r * 2.38 * d.sq);
    }
    layer.appendChild(pane.el);
    var runners = level === 0 ? 2 : level === 1 ? 4 : 6;
    for (i = 0; i < runners; i++) {
      // A big drop running down, from above the screen (its head at -200) to below it (1280), leaving a wet trail on
      // the glass that stays where it ran: the trail is drawn once along the whole way and shown only in a window
      // 520 px tall behind the head, which moves down with it while the trail inside moves up as fast (so stands still).
      var rn = glass.runners[i], wob = rn.wob, dur = 1480 / rn.speed;
      var view = div('wsky-runner', layer), trail = canvas(80, 1480, 0, 0), tx = trail.ctx, head = canvas(80, 560, 0, 0), hx = head.ctx;
      view.fast = trail.el.fast = true;
      view.style.left = (rn.x - 40) + 'px';
      tx.strokeStyle = css(night ? 0x24C8D7F0 : 0x47FFFFFF);
      tx.lineWidth = Math.max(1, rn.r * 0.45);
      tx.lineCap = 'round';
      tx.lineJoin = 'round';
      tx.beginPath();
      for (var yy = -200; yy <= 1280; yy += 12) {
        if (yy === -200) tx.moveTo(40 + wobble(yy, wob), yy + 200); else tx.lineTo(40 + wobble(yy, wob), yy + 200);
      }
      tx.stroke();
      for (yy = 480; yy > 0; yy -= 46) {   // the beads it leaves, close behind the head
        var br = 2 + Math.abs(Math.sin(yy * 1.7 + wob)) * 2.5;
        hx.drawImage(sprite, 40 + wobble(yy, wob) - br, yy - br, br * 2, br * 2);
      }
      hx.drawImage(sprite, 40 + wobble(520, wob) - rn.r * 1.15, 520 - rn.r * 1.35, rn.r * 2.3, rn.r * 2.7);
      view.appendChild(trail.el);
      view.appendChild(head.el);
      move(view, 'transform: translate3d(0,-720px,0)', 'transform: translate3d(0,760px,0)', dur, rn.ph, false,
          'transform: translate3d(0,' + Math.round(rn.ph * 1480 - 720) + 'px,0)');
      move(trail.el, 'transform: translate3d(0,520px,0)', 'transform: translate3d(0,-960px,0)', dur, rn.ph, false,
          'transform: translate3d(0,' + Math.round(520 - rn.ph * 1480) + 'px,0)');
    }
  }

  var CLOCK_Y = 400, CLOCK_LIGHT_BELOW = 0.2;   // the clock's middle on the stage; under this sky luminance its text is light

  /** The sky's color at height y: the base gradient (zenith, halfway down, horizon at HORIZON). */
  function skyAt(l, y) {
    var t = clamp(y / HORIZON, 0, 1);
    return t < 0.55 ? blend(l.zenith, l.mid, t / 0.55) : blend(l.mid, l.horizon, (t - 0.55) / 0.45);
  }

  /** Relative luminance (0 black to 1 white, linear light): around 0.2, white and dark text read about equally well. */
  function luminance(c) {
    var a = argb(c), out = 0, w = [0.2126, 0.7152, 0.0722];
    for (var i = 0; i < 3; i++) {
      var v = a[i + 1] / 255;
      out += w[i] * (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
    }
    return out;
  }

  function buildMountains(s, kind, drizzle, ctx) {
    var l = look(kind, ctx.elev), n = l.night, night = n >= 0.5, i, se = ctx.season;
    if (se) {   // the season's light and land over the day's and the weather's
      var dayLight = 1 - 0.7 * n;
      l.horizon = seasonTint(l.horizon, SEASON_HORIZON, se, 0.22 * dayLight);
      l.far = seasonTint(l.far, SEASON_FAR, se, 0.3 * dayLight);
      l.near = seasonTint(l.near, SEASON_NEAR, se, 0.5 * dayLight);
      // Misty mornings in autumn and winter, clear summer days
      l.mist *= 1 + se.amp * (0.5 * (se.w[3] + se.w[0]) - 0.35 * se.w[2]);
    }

    // The sky: deep overhead, pale at the horizon (behind the ridges)
    var base = canvas(16, H, 0, 0);
    base.el.style.width = W + 'px';
    base.ctx.fillStyle = linear(base.ctx, 0, HORIZON, [[0, css(l.zenith)], [0.55, css(l.mid)], [1, css(l.horizon)]]);
    base.ctx.fillRect(0, 0, 16, H);
    s.appendChild(base.el);
    var far = depthLayer(s, FAR);

    // The night sky over the city: its real stars, the Milky Way, the planets
    if (l.stars > 0.01) {
      var starLayer = div('wsky-part', far);
      starLayer.style.opacity = l.stars;
      starSky(starLayer, {now: ctx.now, lat: ctx.lat, lon: ctx.lon, moonWash: ctx.moonWash,
        milky: l.stars * l.stars * (1 - ctx.moonWash) * (kind === CLEAR ? 1 : kind === PARTLY ? 0.6 : 0)});
    }

    // The moon, only when it's up: in its phase, faint by day, bright at night, dimmed by the clouds
    var moonA = ctx.moon.lit < 0.03 ? 0 : smooth((ctx.moonAlt + 1) / 4) * (0.28 + 0.72 * n) * l.shows;
    if (moonA > 0.02) {
      var mr = 46, mx = 1250, my = sunY(ctx.moonAlt), ms = mr * 8, mc = ms / 2, mo = canvas(ms, ms, mx - mc, my - mc), mg = mo.ctx;
      mg.fillStyle = radial(mg, mc, mc, mr * 4, [[0, css(0xFFC9D6EA, 0.16 * ctx.moon.lit * n)], [1, css(0x00C9D6EA)]]);
      mg.fillRect(0, 0, ms, ms);
      mg.fillStyle = css(blend(l.zenith, 0xFF000000, 0.15), 0.5 * n);   // the dark side, just there at night
      mg.beginPath();
      circle(mg, mc, mc, mr);
      mg.fill();
      var lit = canvas(ms, ms), lx = lit.ctx;
      lx.beginPath();
      circle(lx, mc, mc, mr);
      lx.fillStyle = radial(lx, mc - mr * 0.2, mc - mr * 0.25, mr * 1.2, [[0, css(0xFFF4F5F7)], [1, css(0xFFD5D9DF)]]);
      lx.fill();
      lx.fillStyle = css(0xFFB9BEC6, 0.35);   // the seas
      for (i = 0; i < 5; i++) {
        lx.beginPath();
        circle(lx, mc + [-14, 8, 18, -4, 22][i], mc + [-12, -18, 4, 14, -4][i], [11, 9, 7, 8, 5][i]);
        lx.fill();
      }
      lx.globalCompositeOperation = 'destination-in';
      lx.fillStyle = '#000';
      moonPath(lx, mc, mc, mr, ctx.moon, ctx.south);
      lx.fill();
      mg.setTransform(1, 0, 0, 1, 0, 0);
      mg.drawImage(lit.el, 0, 0);
      mo.el.style.opacity = moonA;
      far.appendChild(mo.el);
    }

    // The sun as high as it really is: white by day, yellow, then orange and larger as it nears the horizon
    if (l.sun && l.shows > 0.01 && ctx.elev > -2) {
      var low = smooth((10 - ctx.elev) / 11), r = 58 + 26 * low, size = r * 12, c = size / 2;
      var sx = ctx.sunX, sy = sunY(ctx.elev), d = canvas(size, size, sx - c, sy - c), dx = d.ctx;
      dx.globalAlpha = l.shows;
      dx.fillStyle = radial(dx, c, c, r * 6, [[0, css(l.sun, 0.55 - 0.15 * low)], [0.16, css(l.sun, 0.28)], [0.45, css(l.sun, 0.08)], [1, css(withAlpha(l.sun, 0))]]);
      dx.fillRect(0, 0, size, size);
      dx.beginPath();
      circle(dx, c, c, r);
      dx.fillStyle = radial(dx, c, c, r, [[0, css(blend(l.sun, 0xFFFFFFFF, 0.6))], [0.85, css(l.sun)], [1, css(blend(l.sun, l.horizon, 0.3))]]);
      dx.fill();
      far.appendChild(d.el);
    }

    // Clouds: soft washes, lit by the sky's own light (pink and gold near sunset, grey in the rain, dark at night)
    var clouds = depthLayer(s, MID * 0.6);
    if (l.clouds > 0) {
      var glow = smooth((8 - ctx.elev) / 9) * (1 - n) * (kind <= CLOUDY ? 1 : 0.3);
      var tone = blend(blend(CLOUD_TONE[kind], blend(l.horizon, 0xFFFFFFFF, 0.25), glow * 0.7), blend(l.horizon, l.far, 0.55), n);
      var art = [inkCloud(0, tone, 1), inkCloud(1, tone, 1), inkCloud(2, tone, 1)];
      for (i = 0; i < l.clouds; i++) {
        var img = image(art[i % 3], 'wsky-cloud', clouds), width, y;
        if (kind === PARTLY && i < ANCHORS.length) {
          var an = ANCHORS[i];
          width = 1100 * an[2];
          y = an[1];
          img.style.opacity = an[3];
          move(img, 'transform: translate3d(' + (an[0] - 90) + 'px,' + y + 'px,0)', 'transform: translate3d(' + (an[0] + 90) + 'px,' + y + 'px,0)',
              (140 + i * 35) / 2, (i * 1.7) / (Math.PI * 2), true, 'transform: translate3d(' + an[0] + 'px,' + y + 'px,0)');
        } else {
          var cl = inkClouds[i];
          width = 1100 * cl.len * (kind >= CLOUDY ? 1.3 : 1);
          y = cl.y - 40;
          move(img, 'transform: translate3d(' + -width + 'px,' + y + 'px,0)', 'transform: translate3d(' + W + 'px,' + y + 'px,0)',
              cl.dur, cl.ph, false, 'transform: translate3d(' + (cl.ph * (W + width) - width) + 'px,' + y + 'px,0)');
        }
        img.style.width = width + 'px';
        img.style.height = 300 * width / 1100 + 'px';
      }
    }
    var mid = depthLayer(s, MID);

    // The mountains, far to near (two ridges in each depth): the far ones fade into the horizon's haze, the near ones
    // are dark; mist drifts between the depths
    var haze = l.horizon, streak = null, layers = [far, mid, null];
    for (var g = 0; g < 3; g++) {
      var layer = g === 2 ? depthLayer(s, NEAR) : depthLayer(s, [FAR, MID][g]);
      layers[g] = layer;
      var bw = W + 2 * MARGIN, bh = H - TOP, rc = canvas(bw, bh, -MARGIN, TOP, RES[g]), rx = rc.ctx;
      rx.translate(MARGIN, -TOP);
      for (var j = g * 2; j < g * 2 + 2; j++) {
        var rr = RIDGES[j], crest = blend(blend(l.far, l.near, Math.pow(j / 5, 1.15)), haze, (1 - j / 5) * 0.3);
        if (l.fog) crest = blend(crest, haze, j < 4 ? 0.55 - j * 0.08 : 0.25);
        rx.beginPath();
        rx.moveTo(-MARGIN, H);
        for (var x = -160; x <= 2080; x += 8) rx.lineTo(x, ridgeY(x, rr));
        rx.lineTo(W + MARGIN, H);
        rx.closePath();
        rx.fillStyle = linear(rx, rr[0] - rr[1] * 1.4, rr[0] + 90, [[0, css(crest)], [0.5, css(blend(crest, haze, 0.25))], [1, css(blend(crest, haze, 0.5))]]);
        rx.fill();
        rx.save();
        rx.clip();
        // Snow on the peaks (and in winter a dusting of it): the higher a crest climbs, the whiter it is
        var dust = ctx.snow ? 1 : se ? se.w[0] * se.amp * 0.85 * (ctx.temp === null ? 1 : clamp((10 - ctx.temp) / 8, 0, 1)) : 0;
        if (dust > 0.05) {
          var cap = blend(blend(0xFFFFFFFF, l.horizon, 0.15), 0xFF9AA6B8, n);
          rx.fillStyle = linear(rx, rr[0] - rr[1] * 1.25, rr[0] - rr[1] * (ctx.snow ? 0.35 : 0.55),
              [[0, css(cap, 0.92 * dust)], [0.6, css(cap, 0.55 * dust)], [1, css(cap, 0)]]);
          rx.fillRect(-MARGIN, rr[0] - rr[1] * 1.6, W + 2 * MARGIN, rr[1] * 1.3);
        }
        // Fine contour lines flowing down from the crest
        rx.strokeStyle = css(blend(crest, night ? 0xFF8899AA : 0xFF000000, night ? 0.2 : 0.25), 0.28);
        rx.lineWidth = 1.1;
        for (var k = 1; k <= 4; k++) {
          var off = k * k * 2.5 + 4;
          rx.beginPath();
          for (x = -160; x <= 2080; x += 8) {
            var cy = ridgeY(x + k * 15, rr) + off + 5 * Math.sin(x * 0.011 + k * 1.7 + j);
            if (x === -160) rx.moveTo(x, cy); else rx.lineTo(x, cy);
          }
          rx.stroke();
        }
        rx.restore();
      }
      layer.appendChild(rc.el);
      // A hot summer day: the air quivers over the far ridges (the sun high, the sky clear, 24 °C and up)
      if (g === 0 && se && (kind === CLEAR || kind === PARTLY)) {
        var heat = se.w[2] * se.amp * (ctx.temp === null ? 0.4 : clamp((ctx.temp - 24) / 10, 0, 1)) * smooth((ctx.elev - 15) / 20);
        if (heat > 0.08) shimmer(layer, heat, l.horizon);
      }
      if (g === 2 && !l.fog && l.mist < 1.2) continue;
      var ma = l.fog ? 0.9 : Math.min(0.9, (night ? 0.3 : 0.45) * l.mist);
      if (!streak) streak = mist(opaque(haze));
      var m = image(streak, 'wsky-mist', layer);
      m.style.top = (642 + g * 66) + 'px';
      m.style.opacity = ma;
      move(m, 'transform: translate3d(-540px,0,0)', 'transform: translate3d(-140px,0,0)', (50 + g * 15) / 2, g * 2 / (Math.PI * 2), true,
          'transform: translate3d(-340px,0,0)');
    }

    var near = depthLayer(s, NEAR);
    if (kind === STORM) lightning(s, layers[0], mid);
    if (kind === RAIN || kind === STORM) {   // the rain outside, and the drops on the glass in front
      rain(near, kind === STORM, [css(night ? 0x1FD2DCEB : 0x30E6ECF2), css(night ? 0x33D2DCEB : 0x4DE6ECF2)], [1.2, 1.8], 6.8,
          [kind === STORM ? 28 : 18, kind === STORM ? 12 : 8]);
    }
    if (ctx.snow) snow(near, n);
    seasonThings(s, near, ctx, n, !ctx.snow && !drizzle && kind !== RAIN && kind !== STORM && kind !== FOG);
    if (drizzle || kind === RAIN || kind === STORM) glassLayer(depthLayer(s, NEAR * 0.15), drizzle ? 0 : kind === STORM ? 2 : 1, night);
    // The text turns light once the sun is down to 2° (the sky already dimming behind the clock at dawn and dusk, then
    // the night), or under a sky the weather has made very dark; by day it stays dark, never flipping at noon.
    // The glass (shelf, drawer) takes the hazy mountains behind it.
    var behind = argb(blend(l.zenith, l.mid, 0.6)), lum = (0.2126 * behind[1] + 0.7152 * behind[2] + 0.0722 * behind[3]) / 255;
    // The clock's own text follows the sky right behind it, apart from the rest: light text under a dark sky.
    var lit = luminance(skyAt(l, CLOCK_Y));
    return {light: ctx.elev < 2 || lum < 0.32 || kind === STORM, clock: kind === STORM || lit < CLOCK_LIGHT_BELOW,
      glass: blend(blend(l.far, l.near, 0.45), l.horizon, 0.35)};
  }


  // MARK: - Compiling a scene

  function num(v, otherwise) {
    var x = parseFloat(v);
    return isNaN(x) ? otherwise : x;
  }

  var OPACITY_PX = 12;   // a change of opacity of 1 counts as a move of this many px (twinkles need few frames)

  /** The tree as numbers: position, size, base opacity and transform, animation, children. */
  function compile(n) {
    var leaf = !(n instanceof Node), cls = leaf ? {} : CLASSES[n.className] || {}, s = n.style;
    var img = leaf ? n : n.img || null;
    var w = num(s.width, cls.w !== undefined ? cls.w : img ? num(img.style.width, img.width / K) : W);
    var h = num(s.height, cls.h !== undefined ? cls.h : img ? num(img.style.height, img.height / K) : H);
    var o = {x: num(s.left, cls.x || 0), y: num(s.top, cls.y || 0), w: w, h: h,
      opacity: num(s.opacity, cls.opacity === undefined ? 1 : cls.opacity), ops: parseTransform(s.transform),
      ox: cls.origin0 ? 0 : w / 2, oy: cls.origin0 ? 0 : h / 2, clip: !!cls.clip, img: img,
      fill: leaf ? null : n.fill || null, tile: leaf ? null : n.tile || null, pattern: null,
      mask: leaf ? null : n.mask || null, clipH: leaf ? 0 : n.clipH || 0, cache: null, cacheDue: 0,
      depth: leaf || n.attrs['data-depth'] === undefined ? null : num(n.attrs['data-depth'], 0), anim: null, kids: [],
      moving: false, due: 0};
    o.v = o.opacity;
    o.t = o.ops;
    if (n.anim) {
      o.anim = compileAnim(n.anim, o, !leaf && !!n.particle);
      o.anim.fast = !!n.fast || o.anim.particle;   // fades out while the sky rests
    }
    if (!leaf) for (var i = 0; i < n.children.length; i++) o.kids.push(compile(n.children[i]));
    o.moving = !!o.anim;
    for (i = 0; i < o.kids.length; i++) o.moving = o.moving || o.kids[i].moving;
    return o;
  }

  function opsDistance(a, b, o) {
    if (!a || !b || a.length !== b.length) return 0;
    var d = 0, reach = Math.max(o.w, o.h) / 2;
    for (var i = 0; i < a.length; i++) {
      var dx = b[i][1] - a[i][1], dy = b[i][2] - a[i][2];
      if (a[i][0] === 't') d += Math.sqrt(dx * dx + dy * dy);
      else if (a[i][0] === 'r') d += Math.abs(dx) * reach;
      else if (a[i][0] === 's') d += (Math.abs(dx) + Math.abs(dy)) * reach;
      else d += Math.abs(dx) * o.h;
    }
    return d;
  }

  /** Each track whole from 0 to 1, each segment with how far it moves; the frame rate the fastest one needs. */
  function compileAnim(a, o, particle) {
    var tracks = [], speed = 0, turns = false;
    for (var k in a.tracks) {
      if (!a.tracks.hasOwnProperty(k)) continue;
      var t = a.tracks[k].slice().sort(function (p, q) { return p[0] - q[0]; });
      var base = k === 'opacity' ? o.opacity : o.ops;
      if (t[0][0] > 0) t.unshift([0, base]);
      if (t[t.length - 1][0] < 1) t.push([1, base]);
      var segs = [];
      for (var i = 0; i + 1 < t.length; i++) {
        var d = k === 'opacity' ? Math.abs(t[i + 1][1] - t[i][1]) * OPACITY_PX : opsDistance(t[i][1], t[i + 1][1], o);
        var span = t[i + 1][0] - t[i][0];
        segs.push({at: t[i][0], end: t[i + 1][0], from: t[i][1], to: t[i + 1][1], still: d < 1e-6});
        if (span > 0) speed = Math.max(speed, d / (span * a.seconds) * (a.alternate ? 1.5 : 1));
        if (k === 'transform' && t[i][1].length && t[i][1][0][0] === 'r') turns = true;
      }
      tracks.push({prop: k, segs: segs});
    }
    return {tracks: tracks, cycle: a.cycle, phase: a.phase, alternate: a.alternate, need: speed / STEP, particle: particle,
      turns: turns};
  }

  function ease(t) { return t * t * (3 - 2 * t); }

  function lerpOps(a, b, f) {
    if (!a || !b || a.length !== b.length) return f < 0.5 ? a : b;
    var out = [];
    for (var i = 0; i < a.length; i++) {
      if (a[i][0] !== b[i][0]) return f < 0.5 ? a : b;
      out.push([a[i][0], a[i][1] + (b[i][1] - a[i][1]) * f, a[i][2] + (b[i][2] - a[i][2]) * f]);
    }
    return out;
  }

  // MARK: - When things move

  /*
   * Time runs on a grid of 120 ticks a second, and each moving thing updates on its own multiple of it, doubling from
   * the fastest: every 4 ticks (30 fps) for rain, 8 (15 fps), 16, 32... (every 5, 10, 20... with Lighter animations).
   * The multiples nest, so whatever is due updates on the same frames as the fastest thing, and between its updates a
   * thing keeps where it was, so a frame redraws only what changed.
   */
  var TICK = 1000 / 120, SLACK = 2 * TICK;   // what's due within SLACK of a frame updates on that frame
  var light = false, covered = false;

  // MARK: - Resting

  /*
   * After a while with nobody at the controls (home.js: Home Settings > Calm sky after), the sky rests. What moves fast
   * (rain, snow, falling leaves and petals, fireflies, twinkles, shooting stars, lightning: `fast` on their nodes)
   * fades out over REST_MS while it keeps moving, and everything else slows down to REST_RATE of its pace, on a clock
   * of the sky's own (skyClock) whose speed changes smoothly, so nothing jumps. The sun, the moon and the turning stars
   * keep the wall clock, turned only every REST_CACHE ms. A key or the mouse brings it all back the same way.
   */
  var REST_MS = 10000, REST_RATE = 0.03, REST_CACHE = 20000, REST_FPS = 2, REST_STEP = 4;
  // From `at`: activity from af to ato (1 live, 0 resting), the clock's rate from rf to rt; v0 the sky's time at `at`.
  var rest = {at: 0, af: 1, ato: 1, rf: 1, rt: 1, v0: 0};
  var act = 1;   // the activity of the frame being drawn

  function restDone(now) { return clamp((now - rest.at) / REST_MS, 0, 1); }
  function activity(now) { return rest.af + (rest.ato - rest.af) * ease(restDone(now)); }
  function rate(now) { return rest.rf + (rest.rt - rest.rf) * restDone(now); }

  /** The sky's own time (ms): the wall clock while live, slower while resting, the rate changing linearly between. */
  function skyClock(now) {
    var dt = now - rest.at;
    if (dt < REST_MS) return rest.v0 + dt * rest.rf + (rest.rt - rest.rf) * dt * dt / (2 * REST_MS);
    return rest.v0 + REST_MS * (rest.rf + rest.rt) / 2 + (dt - REST_MS) * rest.rt;
  }

  function cacheEvery() { return act > 0 ? CACHE_EVERY : REST_CACHE; }

  function setRest(on, now) {
    var to = on ? 0 : 1;
    if (to === rest.ato) return false;
    var v = skyClock(now), r = rate(now), a = activity(now);
    rest = {at: now, af: a, ato: to, rf: r, rt: on ? REST_RATE : 1, v0: v};
    return true;
  }

  function ticksFor(a, r) {
    // Lighter animations: 24 fps at most, falling leaves, petals and fireflies at 12. Under the drawer or a sheet the
    // sky is half hidden behind glass: 15 fps at most (12 with Lighter animations).
    var base = light ? 5 : 4, least = covered || (light && a.particle) ? base * 2 : base;
    var need = a.turns ? a.need : a.need * (r === undefined ? 1 : r);   // the sky's clock slowed down: fewer frames
    if (rest.ato === 0 && act === 0 && !a.turns) need /= REST_STEP;   // resting: soft things move in a few bigger steps
    var k = need > 0 ? 120 / need : 120 * 64;
    k = base * Math.pow(2, Math.max(0, Math.round(Math.log(k / base) / Math.LN2)));   // the nearest step
    if (a.turns) k = Math.min(k, cacheEvery() / TICK);   // the twinkles turn with the cached field they sit on
    return Math.max(least, k);
  }

  function nextOn(every, t) { return (Math.floor(t / every + 1e-6) + 1) * every; }

  /** The animation's values now: sets o.v (opacity), o.t (transform) and o.due, when it needs updating again. */
  function evaluate(o, now) {
    var a = o.anim;
    if (!a) return;
    if (a.fast && act === 0 && rest.ato === 0) { o.due = Infinity; return; }   // resting: faded out, nothing to update
    var r = a.turns ? 1 : rate(now), clock = a.turns ? now : skyClock(now);
    var u = clock / 1000 / a.cycle + a.phase, t;
    u -= Math.floor(u);
    if (a.alternate) { t = u * 2; t = ease(t < 1 ? t : 2 - t); } else t = u;
    var wait = Infinity;
    for (var i = 0; i < a.tracks.length; i++) {
      var segs = a.tracks[i].segs, s = segs[segs.length - 1];
      for (var j = 0; j < segs.length; j++) if (t < segs[j].end) { s = segs[j]; break; }
      var f = s.end > s.at ? (t - s.at) / (s.end - s.at) : 1;
      if (a.tracks[i].prop === 'opacity') o.v = s.from + (s.to - s.from) * f;
      else o.t = lerpOps(s.from, s.to, f);
      // A segment that changes nothing (a shooting star's long wait) needs no update until it ends.
      if (!s.still) wait = 0;
      else if (wait > 0 && !a.alternate) wait = Math.min(wait, (s.end - t) * a.cycle * 1000 / r);
    }
    var every = ticksFor(a, r) * TICK;
    // From just past now: updated a little ahead of its tick (the frame's slack), it mustn't come due on that same tick.
    o.due = wait === Infinity ? Infinity : nextOn(every, now + Math.max(wait, SLACK));
  }

  function evaluateAll(o, now) {
    evaluate(o, now);
    for (var i = 0; i < o.kids.length; i++) evaluateAll(o.kids[i], now);
  }

  // MARK: - Where things are

  // 2D matrices [a, b, c, d, e, f] (x' = a x + c y + e), and boxes [left, top, right, bottom] in stage px.
  function mul(m, n) {
    return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  }

  /** A node's own matrix: its place (and depth's shift), then its transform about its origin. */
  function local(o, shift) {
    var m = [1, 0, 0, 1, o.x - (o.depth === null ? 0 : shift * o.depth), o.y], ops = o.t;
    if (!ops.length) return m;
    m = mul(m, [1, 0, 0, 1, o.ox, o.oy]);
    for (var i = 0; i < ops.length; i++) {
      var p = ops[i];
      if (p[0] === 't') m = mul(m, [1, 0, 0, 1, p[1], p[2]]);
      else if (p[0] === 'r') m = mul(m, [Math.cos(p[1]), Math.sin(p[1]), -Math.sin(p[1]), Math.cos(p[1]), 0, 0]);
      else if (p[0] === 's') m = mul(m, [p[1], 0, 0, p[2], 0, 0]);
      else m = mul(m, [1, 0, p[1], 1, 0, 0]);
    }
    return mul(m, [1, 0, 0, 1, -o.ox, -o.oy]);
  }

  function rectBox(m, x, y, w, h) {
    var xs = [x, x + w, x, x + w], ys = [y, y, y + h, y + h], b = [Infinity, Infinity, -Infinity, -Infinity];
    for (var i = 0; i < 4; i++) {
      var px = m[0] * xs[i] + m[2] * ys[i] + m[4], py = m[1] * xs[i] + m[3] * ys[i] + m[5];
      b[0] = Math.min(b[0], px); b[1] = Math.min(b[1], py); b[2] = Math.max(b[2], px); b[3] = Math.max(b[3], py);
    }
    return b;
  }

  function union(a, b) {
    if (!a) return b;
    if (!b) return a;
    return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  }

  /** What a node covers on the stage now (with what it holds), under the matrix of what holds it. */
  function boxOf(o, m, shift) {
    var mo = mul(m, local(o, shift));
    if (o.clip) return rectBox(mo, 0, 0, o.w, o.h);
    if (o.clipH) return rectBox(mo, -W, 0, 3 * W, o.clipH);
    if (o.mask) return rectBox(mo, -CACHE_MARGIN, 0, W + 2 * CACHE_MARGIN, o.mask[1]);
    var b = o.img || o.fill || o.tile ? rectBox(mo, 0, 0, o.w, o.h) : null;
    for (var i = 0; i < o.kids.length; i++) b = union(b, boxOf(o.kids[i], mo, shift));
    return b;
  }

  // MARK: - A scene as a flat list

  /*
   * The groups that only hold other things (a depth, a part of the sky) are taken apart: their children become items
   * of one flat list, each with the place, the depth and the opacity of what held it. Runs of items that never move
   * are drawn once into one picture (`merged`), drawn again only when the depths shift.
   */
  function plain(o) {
    return !o.anim && !o.t.length && !o.clip && !o.mask && !o.img && !o.fill && !o.tile;
  }

  function flatten(o, x, y, depth, alpha, clip, out) {
    for (var i = 0; i < o.kids.length; i++) {
      var k = o.kids[i];
      if (plain(k)) {
        var d = depth + (k.depth || 0), c = clip;
        if (k.clipH) c = {x: x + k.x - W, y: y + k.y, w: 3 * W, h: k.clipH, depth: d};
        flatten(k, x + k.x, y + k.y, d, alpha * k.opacity, c, out);
      } else {
        out.push({node: k, x: x, y: y, depth: depth, alpha: alpha, clip: clip, box: null});
      }
    }
    return out;
  }

  function prepare(root) {
    var items = flatten(root, 0, 0, 0, 1, null, []), parts = [], run = [];
    function close() {
      if (run.length > 1) parts.push({merged: run, cache: null, shift: null, box: null});
      else if (run.length) parts.push(run[0]);
      run = [];
    }
    for (var i = 0; i < items.length; i++) {
      if (items[i].node.moving || items[i].clip) { close(); parts.push(items[i]); } else run.push(items[i]);
    }
    close();
    return {items: items, parts: parts};
  }

  function itemMatrix(it, shift) { return [1, 0, 0, 1, it.x - shift * it.depth, it.y]; }

  // MARK: - The renderer

  var surface = null, g = null, scale = 0, scenes = [];
  var timer = 0, raf = 0, soonest = Infinity, planned = 0, drawn = 0, partial = 0;
  var parallax = {from: 0, to: 0, at: 0}, PARALLAX_MS = 1200, lastShift = null;
  var CACHE_MARGIN = 200;   // stage px drawn past the cached field's sides, for the depths' shift
  var fadeCanvas = null;

  function parallaxNow(now) {
    var f = clamp((now - parallax.at) / PARALLAX_MS, 0, 1);
    return parallax.from + (parallax.to - parallax.from) * (1 - (1 - f) * (1 - f) * (1 - f));   // ease-out
  }

  /**
   * Updates what is due in a node and under it: adds what changed on the stage to `damage` (old and new places), and
   * keeps `soonest`, the next update anything needs.
   */
  function updateNode(o, m, now, slack, shift, damage) {
    if (o.anim && o.due <= now + slack) {
      var before = damage ? boxOf(o, m, shift) : null;
      evaluate(o, now);
      if (o.moving) evaluateDue(o, now, slack);
      if (damage) { damage.push(before); damage.push(boxOf(o, m, shift)); }
    }
    if (o.anim) soonest = Math.min(soonest, o.due);
    if (o.mask) {
      if (!o.cache || (o.moving && now + slack >= o.cacheDue)) {
        evaluateAll(o, now);
        paintMask(o, now);
        if (damage) damage.push(boxOf(o, m, shift));
      }
      if (o.moving) soonest = Math.min(soonest, o.cacheDue);
      return;
    }
    if (!o.moving) return;
    var mo = mul(m, local(o, shift));
    for (var i = 0; i < o.kids.length; i++) updateNode(o.kids[i], mo, now, slack, shift, damage);
  }

  /** Under a node that has just moved: its children due now update too (their boxes are in its own). */
  function evaluateDue(o, now, slack) {
    for (var i = 0; i < o.kids.length; i++) {
      var k = o.kids[i];
      if (k.anim && k.due <= now + slack) evaluate(k, now);
      if (k.moving && !k.mask) evaluateDue(k, now, slack);
    }
  }

  function drawNode(c, o, alpha, shift) {
    var a = alpha * o.v * (o.anim && o.anim.fast ? act : 1);
    if (a < 0.004) return;
    c.save();
    c.translate(o.x + (o.depth === null ? 0 : -shift * o.depth), o.y);
    var ops = o.t;
    if (ops.length) {
      c.translate(o.ox, o.oy);
      for (var i = 0; i < ops.length; i++) {
        var p = ops[i];
        if (p[0] === 't') c.translate(p[1], p[2]);
        else if (p[0] === 'r') c.rotate(p[1]);
        else if (p[0] === 's') c.scale(p[1], p[2]);
        else c.transform(1, 0, p[1], 1, 0, 0);
      }
      c.translate(-o.ox, -o.oy);
    }
    if (o.clip || o.clipH) {
      c.beginPath();
      if (o.clip) c.rect(0, 0, o.w, o.h); else c.rect(-W, 0, 3 * W, o.clipH);
      c.clip();
    }
    c.globalAlpha = a;
    if (o.fill) { c.fillStyle = o.fill; c.fillRect(0, 0, o.w, o.h); }
    if (o.img) c.drawImage(o.img, 0, 0, o.w, o.h);
    if (o.tile) {
      if (!o.pattern || o.patternFor !== c) {
        o.pattern = c.createPattern(o.tile, 'repeat');
        o.pattern.setTransform(new DOMMatrix([num(o.tile.style.width, 960) / o.tile.width, 0, 0, num(o.tile.style.height, 540) / o.tile.height, 0, 0]));
        o.patternFor = c;
      }
      c.fillStyle = o.pattern;
      c.fillRect(0, 0, o.w, o.h);
    }
    if (o.mask) {
      if (o.cache) c.drawImage(o.cache, -CACHE_MARGIN, 0, W + 2 * CACHE_MARGIN, o.mask[1]);
    } else {
      for (i = 0; i < o.kids.length; i++) drawNode(c, o.kids[i], a, shift);
    }
    c.restore();
  }

  /**
   * A group whose content fades out toward the horizon (the star field): drawn into its own canvas with the fade,
   * again only every CACHE_EVERY ms (it turns once a day).
   */
  function paintMask(o, now) {
    var top = o.mask[1], cw = Math.round((W + 2 * CACHE_MARGIN) * scale), ch = Math.round(top * scale);
    if (!o.cache || o.cache.width !== cw) {
      o.cache = document.createElement('canvas');
      o.cache.width = cw;
      o.cache.height = ch;
    }
    var cc = o.cache.getContext('2d');
    cc.setTransform(1, 0, 0, 1, 0, 0);
    cc.clearRect(0, 0, cw, ch);
    cc.setTransform(scale, 0, 0, scale, CACHE_MARGIN * scale, 0);
    for (var i = 0; i < o.kids.length; i++) drawNode(cc, o.kids[i], 1, 0);
    cc.setTransform(1, 0, 0, 1, 0, 0);
    cc.globalAlpha = 1;
    cc.globalCompositeOperation = 'destination-in';
    cc.fillStyle = linear(cc, o.mask[0] * scale, ch, [[0, '#000'], [1, 'rgba(0,0,0,0)']]);
    cc.fillRect(0, 0, cw, ch);
    cc.globalCompositeOperation = 'source-over';
    o.cacheDue = nextOn(cacheEvery(), now + SLACK);
  }

  function drawItem(c, it, alpha, shift) {
    c.save();
    if (it.clip) {
      c.beginPath();
      c.rect(it.clip.x - shift * it.clip.depth, it.clip.y, it.clip.w, it.clip.h);
      c.clip();
    }
    c.translate(it.x - shift * it.depth, it.y);
    drawNode(c, it.node, alpha * it.alpha, shift);
    c.restore();
  }

  function hits(box, rects) {
    if (!box) return false;
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      if (box[0] < r[2] && box[2] > r[0] && box[1] < r[3] && box[3] > r[1]) return true;
    }
    return false;
  }

  /** A run of still items as one picture, made again when the depths have shifted. */
  function drawMerged(c, part, shift, moving, rects) {
    if (moving) {   // the depths are on their way: one by one, until they settle
      for (var i = 0; i < part.merged.length; i++) drawItem(c, part.merged[i], 1, shift);
      return;
    }
    if (!part.cache || part.shift !== shift) {
      var b = null;
      for (i = 0; i < part.merged.length; i++) b = union(b, part.merged[i].box);
      if (!b) return;
      b = [Math.max(-CACHE_MARGIN, Math.floor(b[0] * scale) / scale), Math.max(0, Math.floor(b[1] * scale) / scale),
        Math.min(W + CACHE_MARGIN, Math.ceil(b[2] * scale) / scale), Math.min(H, Math.ceil(b[3] * scale) / scale)];
      if (b[2] <= b[0] || b[3] <= b[1]) return;
      var cw = Math.round((b[2] - b[0]) * scale), ch = Math.round((b[3] - b[1]) * scale);
      if (!part.cache || part.cache.width !== cw || part.cache.height !== ch) {
        part.cache = document.createElement('canvas');
        part.cache.width = cw;
        part.cache.height = ch;
      }
      var cc = part.cache.getContext('2d');
      cc.setTransform(1, 0, 0, 1, 0, 0);
      cc.clearRect(0, 0, cw, ch);
      cc.setTransform(scale, 0, 0, scale, -b[0] * scale, -b[1] * scale);
      for (i = 0; i < part.merged.length; i++) drawItem(cc, part.merged[i], 1, shift);
      part.shift = shift;
      part.box = b;
    }
    if (rects && !hits(part.box, rects)) return;
    c.globalAlpha = 1;
    c.drawImage(part.cache, part.box[0], part.box[1], part.box[2] - part.box[0], part.box[3] - part.box[1]);
  }

  function drawScene(c, scene, shift, moving, rects) {
    for (var i = 0; i < scene.parts.length; i++) {
      var p = scene.parts[i];
      if (p.merged) drawMerged(c, p, shift, moving, rects);
      else if (!rects || hits(p.box, rects)) drawItem(c, p, 1, shift);
    }
  }

  /** The changed places as a few canvas-pixel-aligned rectangles, or null when it's simpler to draw everything. */
  function damaged(boxes) {
    var rects = [], area = 0, i, j;
    for (i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      if (!b) continue;
      var r = [Math.max(0, Math.floor((b[0] - 2) * scale) / scale), Math.max(0, Math.floor((b[1] - 2) * scale) / scale),
        Math.min(W, Math.ceil((b[2] + 2) * scale) / scale), Math.min(H, Math.ceil((b[3] + 2) * scale) / scale)];
      if (r[2] > r[0] && r[3] > r[1]) rects.push(r);
    }
    for (var merged = true; merged;) {   // overlapping ones become one
      merged = false;
      for (i = 0; i < rects.length && !merged; i++) {
        for (j = i + 1; j < rects.length; j++) {
          if (hits(rects[i], [rects[j]])) { rects[i] = union(rects[i], rects[j]); rects.splice(j, 1); merged = true; break; }
        }
      }
    }
    for (i = 0; i < rects.length; i++) area += (rects[i][2] - rects[i][0]) * (rects[i][3] - rects[i][1]);
    return rects.length > 12 || area > W * H * 0.5 ? null : rects;
  }

  function frame() {
    raf = 0;
    if (!surface || !scenes.length || document.hidden) return;
    if (Date.now() < planned - SLACK) { raf = window.requestAnimationFrame(frame); return; }   // a screen frame too early
    var now = Date.now(), shift = parallaxNow(now), slack = SLACK;
    act = activity(now);
    var resting = restDone(now) < 1;   // on the way to rest or back: everything fades, drawn whole
    var moving = shift !== parallax.to, full = moving || resting || scenes.length > 1 || shift !== lastShift, i, j;
    // The newest scene that has fully faded in covers the ones under it: they go.
    for (i = scenes.length - 1; i > 0; i--) {
      if (now - scenes[i].born >= scenes[i].fade) { scenes.splice(0, i); full = true; break; }
    }
    soonest = Infinity;
    var boxes = full ? null : [];
    for (i = 0; i < scenes.length; i++) {
      var s = scenes[i];
      if (!s.ready) { full = true; boxes = null; }
      for (j = 0; j < s.items.length; j++) {
        var it = s.items[j], m = itemMatrix(it, shift);
        if (!s.ready) evaluateAll(it.node, now);
        updateNode(it.node, m, now, slack, shift, boxes);
        if (it.node.moving || !it.box || full) it.box = boxOf(it.node, m, shift);
      }
      s.ready = true;
    }
    var rects = full ? null : damaged(boxes);
    if (!full && rects && !rects.length) { schedule(); return; }   // nothing due showed any change
    g.setTransform(scale, 0, 0, scale, 0, 0);
    if (rects) {
      g.save();
      g.beginPath();
      for (i = 0; i < rects.length; i++) g.rect(rects[i][0], rects[i][1], rects[i][2] - rects[i][0], rects[i][3] - rects[i][1]);
      g.clip();
      partial++;
    }
    drawScene(g, scenes[0], shift, moving, rects);
    for (i = 1; i < scenes.length; i++) {   // a scene fading in: drawn whole, then laid over at its opacity
      var f = clamp((now - scenes[i].born) / scenes[i].fade, 0, 1);
      if (!fadeCanvas || fadeCanvas.width !== surface.width || fadeCanvas.height !== surface.height) {
        fadeCanvas = document.createElement('canvas');
        fadeCanvas.width = surface.width;
        fadeCanvas.height = surface.height;
      }
      var fc = fadeCanvas.getContext('2d');
      fc.setTransform(scale, 0, 0, scale, 0, 0);
      drawScene(fc, scenes[i], shift, true, null);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = scenes[i].linear ? f : ease(f);
      g.drawImage(fadeCanvas, 0, 0);
      g.globalAlpha = 1;
      g.setTransform(scale, 0, 0, scale, 0, 0);
      soonest = Math.min(soonest, now + 1000 / (act > 0 ? FPS_MAX : REST_FPS));
    }
    if (rects) g.restore();
    if (moving || resting) soonest = Math.min(soonest, now + 1000 / (resting ? 15 : FPS_MAX));
    lastShift = shift;
    drawn++;
    schedule();
  }

  /** A timer to a little before the next update anything needs, then the screen's own frames up to it. */
  function schedule() {
    clearTimeout(timer);
    timer = 0;
    planned = soonest;
    if (soonest === Infinity) return;
    timer = setTimeout(function () { timer = 0; if (!raf) raf = window.requestAnimationFrame(frame); },
        Math.max(0, soonest - Date.now() - 20));
  }

  /** Draws everything on the next frame. */
  function redraw() {
    clearTimeout(timer);
    timer = 0;
    planned = 0;
    lastShift = null;
    if (!raf && surface) raf = window.requestAnimationFrame(frame);
  }

  /** The canvas's size for the window: the stage's size on the screen, at most the quality's width. */
  function fitSurface() {
    var stageScale = Math.min(window.innerWidth / W, window.innerHeight / H) * (window.devicePixelRatio || 1);
    var cap = QUALITY[(window.CONFIG || {}).skyQuality] || QUALITY.normal;
    var px = Math.max(320, Math.min(W * stageScale, cap)), next = Math.round(px) / W;
    if (next === scale) return false;
    scale = next;
    surface.width = Math.round(W * scale);
    surface.height = Math.round(H * scale);
    return true;
  }

  function makeSurface() {
    surface = document.createElement('canvas');
    surface.className = 'wsky-surface';
    var st = surface.style;
    st.position = 'absolute';
    st.left = st.top = '0';
    st.width = W + 'px';
    st.height = H + 'px';
    st.opacity = '1';
    g = surface.getContext('2d', {alpha: false});
    fitSurface();
  }

  // MARK: - Scenes over time

  var holder = null, input = null, current = null, clockTimer = 0, lightText = false, clockLight = false, onChange = null, glassStyle = null;

  /**
   * The glass (the shelf's bar, the drawer's keys, the sheets' glass) tinted by the sky behind it, as on Android. A
   * short transition: a long one repaints the glass on every frame for minutes.
   */
  function tint(color) {
    if (!glassStyle) {
      glassStyle = document.createElement('style');
      document.getElementsByTagName('head')[0].appendChild(glassStyle);
    }
    if (color === null) { glassStyle.textContent = ''; return; }
    var t = 'background-color 2s linear';
    glassStyle.textContent =
      '.wsky-on #platter, .wsky-on .glass { background: ' + css(color, 0.55) + '; background-image: linear-gradient(rgba(255,255,255,0.24), rgba(255,255,255,0.04));' +
      ' transition: ' + t + '; }\n' +
      '.wsky-on.night #platter, .wsky-on.night .glass { background-color: ' + css(color, 0.62) + '; background-image: linear-gradient(rgba(255,255,255,0.08), rgba(255,255,255,0)); }';
  }

  function kind(code) {
    if (code === null || code === undefined || code < 0) return PARTLY;
    if (code <= 1) return CLEAR;
    if (code === 2) return PARTLY;
    if (code === 45 || code === 48) return FOG;
    if (code >= 95) return STORM;
    if (code >= 51 && code <= 67 || code >= 80 && code <= 82) return RAIN;
    return CLOUDY;   // overcast, and snow (a heavy grey sky)
  }

  /**
   * The sky now for these settings: which scene, and how long its fade into the next takes. A scene stands for the sun
   * at a height (in steps of half a degree), the moon at one (steps of 3°), a weather and a season; its fade lasts as
   * long as the sun really takes to climb or sink by that half degree today (a long while at noon, a few minutes at
   * dusk), so the sky keeps moving on.
   */
  function state(o) {
    var now = Date.now(), lat = parseFloat(o.lat), lon = parseFloat(o.lon), ok = !isNaN(lat) && !isNaN(lon);
    var s = ok ? sun(now, lat, lon) : null, hour = new Date(now).getHours();
    var elev = o.theme === 'light' ? 45 : o.theme === 'dark' ? -25 : s ? s.elev : hour >= 6 && hour < 18 ? 30 : -25;
    var k = kind(o.code), drizzle = o.code >= 51 && o.code <= 57;
    var phase = moonPhase(now), la = ok ? lat : 45, lo = ok ? lon : 0, moonAlt = moonAltitude(now, la, lo);
    // The sun crosses the sky from the right, highest a little right of the middle at noon, down to the right again
    var f = s && s.rise ? clamp((now - s.rise) / (s.set - s.rise), 0, 1) : 0.5;
    var ctx = {elev: elev, sunX: Math.round(1470 - 270 * Math.sin(Math.PI * f)), moon: phase, moonAlt: moonAlt,
      south: lat < 0, now: now, lat: la, lon: lo,
      // How much a bright moon that's up washes the faint stars out
      moonWash: phase.lit * clamp(Math.sin(moonAlt * RAD) * 2.5, 0, 1),
      snow: o.code >= 71 && o.code <= 77 || o.code === 85 || o.code === 86,
      season: o.seasons === false ? null : seasons(now, la), temp: typeof o.temp === 'number' ? o.temp : null};
    // The season, in steps of about a week (so a scene changes for it every few days, too slowly to see)
    var sk = ctx.season ? ctx.season.w.map(function (x) { return Math.round(x * ctx.season.amp * 12); }).join('') : 'x';
    var tag = (ctx.snow ? 's' : '') + (o.motion === false ? 'still' : '') + sk + (ctx.temp === null ? '' : ctx.temp < 0 ? 'f' : ctx.temp < 4 ? 'c' : '');
    var step = Math.round(clamp(elev, -20, 70) * 2) / 2, moonStep = Math.round(clamp(moonAlt, -6, 90) / 3);
    ctx.elev = o.theme === 'auto' ? step : elev;
    var rate = s && o.theme === 'auto' ? Math.abs(sun(now + 120000, lat, lon).elev - s.elev) / 120 : 0;
    var weather = 'm' + (drizzle ? 'd' : k) + tag;
    return {key: weather + '@' + step + '/' + moonStep, weather: weather, seconds: Math.round(clamp(rate > 0 ? 0.5 / rate : 600, 20, 900)) + 25,
      build: function (scene) { return buildMountains(scene, drizzle ? CLOUDY : k, drizzle, ctx); }};
  }

  /** Builds the scene for now when it changed, and fades it in over the last ones. */
  function update() {
    if (!holder || !input) return;
    var st = state(input);
    if (current && st.key === current.key && current.scale === scale) return;
    var first = !current, same = current && current.weather === st.weather && current.scale === scale;
    var root = div('wsky-scene', null);
    K = scale;
    still = input.motion === false;
    var made = st.build(root);
    var changed = lightText !== made.light || clockLight !== made.clock;
    lightText = made.light;
    clockLight = made.clock;
    if (changed && onChange && !first) setTimeout(onChange, 0);   // later: the caller may be in the middle of show()
    tint(made.glass);
    // Time going by: a few seconds' fade into the next step. A new weather: a few seconds, eased. The first: at once.
    var scene = prepare(compile(root));
    scene.born = Date.now();
    scene.fade = first ? 1 : rest.ato === 0 ? 12000 : same ? 4000 : 3000;   // resting: slower, at a few frames
    scene.linear = same;
    scene.ready = false;
    scenes.push(scene);
    if (scenes.length > 3) scenes.splice(0, scenes.length - 3);
    current = {key: st.key, weather: st.weather, scale: scale};
    redraw();
  }

  window.addEventListener('resize', function () {
    if (surface && fitSurface()) { current = null; update(); }
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { update(); redraw(); }
  });

  return {
    /**
     * Shows the mountains in `into`: {code: the weather (Open-Meteo, or null), lat, lon: the city, theme: 'auto', 'light' (always day) or 'dark' (always night), motion: false to keep it still,
     * seasons: false to leave the seasons out, temp: the temperature outside (°C) or null}. The same again changes nothing;
     * time going by is followed from here (every 20 s).
     */
    show: function (into, options) {
      if (!surface) makeSurface();
      if (into !== holder) {   // another place (the screensaver and back): the canvas moves there as it is
        into.appendChild(surface);
        holder = into;
      }
      input = options;
      if (!!options.light !== light) { light = !!options.light; redraw(); }
      update();
      if (!clockTimer) clockTimer = setInterval(function () { if (!document.hidden) update(); }, 20000);
    },

    /** For tests and tuning: frames drawn so far, the canvas's scale, the scenes on it. */
    stats: function () {
      var moving = [], last = scenes[scenes.length - 1];
      function walk(o) {
        if (o.anim) moving.push(Math.round(1200 / ticksFor(o.anim)) / 10);
        for (var i = 0; i < o.kids.length; i++) walk(o.kids[i]);
      }
      if (last) for (var i = 0; i < last.items.length; i++) walk(last.items[i].node);
      return {frames: drawn, partial: partial, scale: scale, width: surface ? surface.width : 0, scenes: scenes.length,
        items: last ? last.items.length : 0, parts: last ? last.parts.length : 0, fps: moving};
    },

    /** Whether the sky shown is dark enough for the night's light text (night, dusk, rain or a storm). */
    lightText: function () { return lightText; },

    /** Whether the sky behind the big clock is dark: the clock's text is light then, bright sky or not elsewhere. */
    clockLight: function () { return clockLight; },

    /** Calls `fn` when lightText() or clockLight() changes with a new scene (the sky moving on by itself). */
    onChange: function (fn) { onChange = fn; },

    /** Takes the background away (Background > Picks). */
    hide: function () {
      if (surface && surface.parentNode) surface.parentNode.removeChild(surface);
      holder = null;
      scenes = [];
      current = null;
      input = null;
      tint(null);
      clearInterval(clockTimer);
      clockTimer = 0;
      clearTimeout(timer);
      timer = 0;
    },

    /**
     * Rests (true) or wakes (false) the sky over REST_MS: home.js calls it after a while with no key, and at the next.
     */
    rest: function (on) {
      if (!setRest(!!on, Date.now())) return;
      if (!on) for (var i = 0; i < scenes.length; i++) scenes[i].ready = false;   // the faded-out ones move again
      redraw();
    },

    /** Whether the drawer or a sheet covers most of the sky: it moves at a lower frame rate behind them. */
    cover: function (on) {
      if (!!on === covered) return;
      covered = !!on;
      redraw();
    },

    /** -1 (the first app on the shelf) to 1 (the last): the depths shift a little, near ones the most. */
    parallax: function (p) {
      if (p === parallax.to) return;
      var now = Date.now();
      parallax = {from: parallaxNow(now), to: p, at: now};
      redraw();
    }
  };
})();
