/*
 * The live backgrounds behind the home screen (Home Settings > Background), drawn from the weather outside and the sky
 * over the city:
 *  - Mountains ("ink"): a cream sky over layered ridges of mountains with fine contour lines, fading into mist, whose
 *    colors follow the day (dawn, sunrise, a misty morning, noon, golden hour, the sun setting behind the peaks, dusk,
 *    the moon) and are tinted by the weather: soft cloud washes, raindrops on the glass, lightning, haze.
 *  - Weather sky ("sky"): clear, partly cloudy, cloudy, rain, thunderstorm or fog, with drifting clouds, falling rain,
 *    lightning, twinkling stars and mist moving between hills.
 * Both follow the real sky: the sun's height for the city's latitude and the date (low in winter, high in summer), the
 * day's real sunrise and sunset, a twilight as long as it is there, and the moon in its phase. Day turns into night
 * continuously. The layers at three depths shift a little as the focus moves along the shelf.
 *
 * Their look follows Weatherglass TV's InkSky and WeatherSky (Android): colors, cloud and ridge shapes, the day's
 * keyframes and the timings. Copyright (c) 2026 Faizal Djulianto (Weatherglass TV modifications), MIT; drawn again
 * here for the web.
 *
 * How: a scene is drawn once into canvases (the gradient, the sun or the moon, the stars, clouds, ridges, a tile of
 * rain, the drops on the glass), then moved only by CSS animations of transform and opacity, which the TV's compositor
 * runs without the page drawing a frame. Every animation is set from the wall clock, so two scenes built minutes apart
 * have their clouds in the same place. As time goes by, the next scene (every few minutes of sky) fades in over the
 * last for as long as the step lasts, so the sky is always on its way to the next one: the change never shows as a
 * step. A new weather fades in over a few seconds. TVs that need it lighter (`lite` and `flat` in tv.js) get the same
 * scenes standing still, at half size.
 * The weather code is Open-Meteo's (WMO), from the forecast data.js already fetches; the sun and the moon are worked
 * out here: no other request. Plain ES5, as the rest of web/.
 */
var Sky = (function () {
  'use strict';

  var CLEAR = 0, PARTLY = 1, CLOUDY = 2, RAIN = 3, STORM = 4, FOG = 5;
  var W = 1920, H = 1080;
  var FAR = 28, MID = 80, NEAR = 140;   // how far (px) each depth moves between the first and the last app of the shelf
  var RAD = Math.PI / 180;

  var weak = /\b(lite|flat)\b/.test(document.documentElement.className);
  var K = weak ? 0.5 : 1;   // canvas pixels per stage pixel
  var still = weak;         // the scene being built stands still (a weak TV, or Home Settings > Motion off)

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
    ctx.scale(r, r);
    return {el: c, ctx: ctx};
  }

  function div(className, parent) {
    var d = document.createElement('div');
    d.className = className;
    if (parent) parent.appendChild(d);
    return d;
  }

  /** A layer that moves by `depth` px between the two ends of the shelf. */
  function depthLayer(parent, depth) {
    var d = div('wsky-depth', parent);
    d.setAttribute('data-depth', depth);
    return d;
  }

  function image(src, className, parent) {
    var img = document.createElement('img');
    img.src = src;
    img.className = className;
    parent.appendChild(img);
    return img;
  }

  function circle(ctx, x, y, r) {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, Math.PI * 2, false);
  }

  function roundRect(ctx, l, t, r, b, rad) {
    ctx.moveTo(l + rad, t);
    ctx.lineTo(r - rad, t);
    ctx.arc(r - rad, t + rad, rad, -Math.PI / 2, 0, false);
    ctx.lineTo(r, b - rad);
    ctx.arc(r - rad, b - rad, rad, 0, Math.PI / 2, false);
    ctx.lineTo(l + rad, b);
    ctx.arc(l + rad, b - rad, rad, Math.PI / 2, Math.PI, false);
    ctx.lineTo(l, t + rad);
    ctx.arc(l + rad, t + rad, rad, Math.PI, Math.PI * 1.5, false);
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

  var rules = [], uid = 0;

  function decl(text) {   // transform needs its -webkit- twin on older Chromiums
    return /^transform:/.test(text) ? '-webkit-' + text + '; ' + text : text;
  }

  /**
   * Moves an element between two states, `seconds` each way (`alternate`: there and back, eased; else round and round,
   * linear), at the point of its cycle the wall clock says plus `phase` (0..1). A still TV keeps it at `rest`.
   */
  function move(el, from, to, seconds, phase, alternate, rest) {
    var name = 'wsky' + (++uid);
    rules.push('@-webkit-keyframes ' + name + ' { from { ' + decl(from) + ' } to { ' + decl(to) + ' } }');
    rules.push('@keyframes ' + name + ' { from { ' + decl(from) + ' } to { ' + decl(to) + ' } }');
    var still0 = rest === undefined ? from : rest;
    if (/^transform:/.test(still0)) transform(el, still0.slice(10)); else el.style.opacity = still0.replace(/^opacity:\s*/, '');
    if (still) return;
    clocked(el, name, seconds, phase, alternate);
  }

  /** A CSS animation through several keyframes ([percent, declarations]), round and round, from the wall clock. */
  function frames(el, steps, seconds, phase) {
    if (still) return;
    var name = 'wsky' + (++uid), body = '';
    for (var i = 0; i < steps.length; i++) {
      var parts = steps[i][1].split('; '), d = [];
      for (var j = 0; j < parts.length; j++) d.push(decl(parts[j]));
      body += steps[i][0] + '% { ' + d.join('; ') + ' } ';
    }
    rules.push('@-webkit-keyframes ' + name + ' { ' + body + '}');
    rules.push('@keyframes ' + name + ' { ' + body + '}');
    clocked(el, name, seconds, phase, false);
  }

  function clocked(el, name, seconds, phase, alternate) {
    var cycle = alternate ? seconds * 2 : seconds, at = Date.now() / 1000 / cycle + (phase || 0);
    var v = name + ' ' + seconds + 's ' + (alternate ? 'ease-in-out infinite alternate' : 'linear infinite') + ' '
        + (-(at - Math.floor(at)) * cycle).toFixed(3) + 's';
    el.style.webkitAnimation = v;
    el.style.animation = v;
  }

  function transform(el, value) {
    el.style.webkitTransform = value;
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
  var HORIZON = 640, POLE_X = 900;   // where the horizon lies on the screen (behind the ridges), and the pole's x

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
   * out), ink (warmer, softer colors for the mountains), milky (0..1)}.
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
    var view = div('wsky-part', parent), fade = '#000 ' + (HORIZON - 90) + 'px, rgba(0,0,0,0) ' + HORIZON + 'px';
    view.style.webkitMaskImage = '-webkit-linear-gradient(top, ' + fade + ')';
    view.style.maskImage = 'linear-gradient(' + fade + ')';
    var heaven = div('wsky-heaven', view);
    heaven.style.left = (POLE_X - R) + 'px';
    heaven.style.top = (py - R) + 'px';
    heaven.style.width = heaven.style.height = 2 * R + 'px';

    // The Milky Way: a soft band along the galactic plane, brightest toward the galaxy's centre (Sagittarius) and in Cygnus
    if (o.milky > 0.02) {
      // Clouds of light of all sizes scattered about the plane (thicker near it), brightest toward Sagittarius and in
      // Cygnus, with darker lanes where none fall: drawn small and soft, the way it looks to the eye. At full size: its
      // faint gradients, scaled up, would show their dithering as a grid.
      var mw = canvas(2 * R, 2 * R, 0, 0, 1), mx = mw.ctx, tone = o.ink ? 0xFFF3EAD6 : 0xFFDCE4FF, mr = random(21);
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
      if (o.ink) color = blend(color, 0xFFF0E8D2, 0.45);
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
    var rnd = random(13);
    for (i = 0; i < twinkle.length; i++) {
      var t = twinkle[i], dot = div('wsky-star', heaven);
      dot.style.left = (t[0] - t[2] * 1.6) + 'px';
      dot.style.top = (t[1] - t[2] * 1.6) + 'px';
      dot.style.width = dot.style.height = t[2] * 3.2 + 'px';
      dot.style.background = '-webkit-radial-gradient(' + css(t[3]) + ' 30%, ' + css(t[3], 0) + ' 70%)';
      dot.style.background = 'radial-gradient(' + css(t[3]) + ' 30%, ' + css(t[3], 0) + ' 70%)';
      move(dot, 'opacity: 0.15', 'opacity: 0.85', 1.2 + rnd() * 1.8, rnd(), true, 'opacity: 0.5');
    }

    // The planets: steady points, bright as they are tonight
    var ps = planets(o.now);
    for (i = 0; i < ps.length; i++) {
      var pp = ps[i];
      if (pp[2] > limit) continue;
      var q3 = place(pp[0], pp[1]);
      if (q3[2] > R) continue;
      var pr = clamp(2.2 - 0.3 * pp[2], 1.4, 3.6), pc = o.ink ? blend(pp[3], 0xFFF0E8D2, 0.3) : pp[3];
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
      grad.addColorStop(1, css(o.ink ? 0xFFFFF6E6 : 0xFFF4F7FF));
      sk.fillStyle = grad;
      sk.beginPath();
      sk.moveTo(0, 3);
      sk.lineTo(254, 1.5);
      sk.arc(254, 3, 1.5, -Math.PI / 2, Math.PI / 2, false);
      sk.closePath();
      sk.fill();
      streak.el.style.opacity = 0;
      view.appendChild(streak.el);
      var dx = Math.cos(angle * RAD) * 240, dy = Math.sin(angle * RAD) * 240;
      var start = 'translate3d(' + x0 + 'px,' + y0 + 'px,0) rotate(' + angle + 'deg)';
      var end = 'translate3d(' + Math.round(x0 + dx) + 'px,' + Math.round(y0 + dy) + 'px,0) rotate(' + angle + 'deg)';
      frames(streak.el, [[0, 'opacity: 0; transform: ' + start], [96, 'opacity: 0; transform: ' + start],
        [96.6, 'opacity: 1'], [98.4, 'opacity: 0; transform: ' + end], [100, 'opacity: 0; transform: ' + end]], cycles[i], rnd());
    }
    return view;
  }

  // MARK: - The day, as the mountains see it (InkSky's fixed day: sunrise 5:45, sunset 17:42)

  var SUNRISE = 5.75, SUNSET = 17.7;
  var HOURS = [0, 4.2, 5.1, 5.75, 7.5, 12, 15.3, 16.9, 17.7, 18.4, 19.3, 24];
  // Sky top, sky bottom, far ridges, near ridges, sun top, sun bottom (0: no sun or moon).
  var COLORS = [
    [0xFF0E1828, 0xFF213048, 0xFF34465C, 0xFF060C14, 0xFFF6ECD4, 0xFFC8BB9B],
    [0xFF111B2F, 0xFF29324E, 0xFF39455E, 0xFF09101A, 0xFFF6ECD4, 0xFFC8BB9B],
    [0xFF2C3557, 0xFF8A7389, 0xFF55566E, 0xFF141826, 0, 0],
    [0xFFE5B6A3, 0xFFF6DBBF, 0xFFA9AEBF, 0xFF2B3447, 0xFFF4683E, 0xFFF8C9A0],
    [0xFFC9DCE6, 0xFFF1EEE4, 0xFFB3C8D6, 0xFF264059, 0xFFF57048, 0xFFFBD9B4],
    [0xFFFCF4D9, 0xFFFAF1DC, 0xFFC3D2D6, 0xFF17293A, 0xFFE5303C, 0xFFF08A6E],
    [0xFFF7EFDC, 0xFFF1E5CB, 0xFFC9D5D9, 0xFF1E3443, 0xFFF0444A, 0xFFF6CDB8],
    [0xFFF2D6A4, 0xFFF8E5BE, 0xFFCDB89F, 0xFF3A3038, 0xFFF2803A, 0xFFF9D49A],
    [0xFFDC8A6E, 0xFFF5BE8B, 0xFFB38B87, 0xFF2B2033, 0xFFE2412E, 0xFFF29A6A],
    [0xFF29314F, 0xFF86697A, 0xFF4C4C66, 0xFF111522, 0, 0],
    [0xFF0E1828, 0xFF213048, 0xFF34465C, 0xFF060C14, 0xFFF6ECD4, 0xFFC8BB9B],
    [0xFF0E1828, 0xFF213048, 0xFF34465C, 0xFF060C14, 0xFFF6ECD4, 0xFFC8BB9B]];
  // Moon (1) or sun (0), its strength, x, y, radius, night (0..1), morning mist (1 = usual).
  var VALUES = [
    [1, 1.0, 1250, 210, 80, 1, 1], [1, 0.7, 1300, 300, 80, 1, 1], [0, 0, 1480, 600, 110, 0.8, 1],
    [0, 1, 1480, 560, 112, 0.15, 1], [0, 1, 1420, 390, 100, 0, 1.5], [0, 1, 1200, 130, 72, 0, 0.35],
    [0, 1, 1260, 270, 94, 0, 1], [0, 1, 1380, 440, 104, 0, 1], [0, 1, 1460, 585, 114, 0.25, 1],
    [0, 0, 1460, 640, 114, 0.8, 1], [1, 1, 1250, 230, 80, 1, 1], [1, 1, 1250, 210, 80, 1, 1]];
  // Each weather by day and by night: sky top, sky bottom, far ridges, near ridges; how much it overrides the hour.
  var INK_DAY = [[0xFFF7EFDC, 0xFFF1E5CB, 0xFFC9D5D9, 0xFF1E3443], [0xFFF4ECDC, 0xFFEFE5D0, 0xFFC6D2D7, 0xFF22384A],
    [0xFFE4E2DC, 0xFFDAD8D1, 0xFFBCC6CA, 0xFF2A3A46], [0xFFC9CFD2, 0xFFDADDDC, 0xFFB0BBC1, 0xFF22323E],
    [0xFF46515C, 0xFF6A747B, 0xFF5C6973, 0xFF0F1922], [0xFFEFECE5, 0xFFF3F1EB, 0xFFDDE2E4, 0xFF62717C]];
  var INK_NIGHT = [[0xFF0E1828, 0xFF213048, 0xFF34465C, 0xFF060C14], [0xFF0F192A, 0xFF22314A, 0xFF33455B, 0xFF070D16],
    [0xFF1A2230, 0xFF283141, 0xFF354153, 0xFF0A1018], [0xFF151D29, 0xFF232C3A, 0xFF2F3B4B, 0xFF070C12],
    [0xFF0B1018, 0xFF171E29, 0xFF242E3B, 0xFF04070B], [0xFF262E3B, 0xFF343D4B, 0xFF404B5C, 0xFF151C26]];
  var DAY_SUN = [1, 0.95, 0.3, 0, 0, 0.45], NIGHT_SUN = [1, 0.9, 0.25, 0, 0, 0.35];
  var INK_CLOUDS = [0, 4, 7, 6, 7, 0], TINT = [0, 0.15, 0.6, 0.75, 0.85, 0.7];

  /** The clear sky at an hour of the fixed day, eased between its keyframes. */
  function hourLook(hour) {
    hour = (hour % 24 + 24) % 24;
    var i = 0;
    while (HOURS[i + 1] <= hour) i++;
    var t = (hour - HOURS[i]) / (HOURS[i + 1] - HOURS[i]), e = t * t * (3 - 2 * t);
    var a = COLORS[i], b = COLORS[i + 1], va = VALUES[i], vb = VALUES[i + 1], l = {};
    l.sky0 = blend(a[0], b[0], e);
    l.sky1 = blend(a[1], b[1], e);
    l.far = blend(a[2], b[2], e);
    l.near = blend(a[3], b[3], e);
    var sunA = a[4] !== 0, sunB = b[4] !== 0, same = va[0] === vb[0], useA = sunA && sunB ? e < 0.5 : sunA;
    l.sun0 = sunA && sunB && same ? blend(a[4], b[4], e) : useA ? a[4] : b[4];
    l.sun1 = sunA && sunB && same ? blend(a[5], b[5], e) : useA ? a[5] : b[5];
    l.moon = (useA ? va[0] : vb[0]) > 0.5;
    l.sunA = sunA && sunB && !same ? Math.abs(1 - 2 * e) * (e < 0.5 ? va[1] : vb[1]) : va[1] + (vb[1] - va[1]) * e;
    l.sx = va[2] + (vb[2] - va[2]) * e;
    l.sy = va[3] + (vb[3] - va[3]) * e;
    l.sr = va[4] + (vb[4] - va[4]) * e;
    l.night = va[5] + (vb[5] - va[5]) * e;
    l.mist = va[6] + (vb[6] - va[6]) * e;
    return l;
  }

  /** The look for a weather at an hour: the hour's sky, tinted toward that weather. */
  function inkLook(kind, hour) {
    var l = hourLook(hour), n = l.night, s = TINT[kind], d = INK_DAY[kind], q = INK_NIGHT[kind];
    l.sky0 = blend(l.sky0, blend(d[0], q[0], n), s);
    l.sky1 = blend(l.sky1, blend(d[1], q[1], n), s);
    l.far = blend(l.far, blend(d[2], q[2], n), s);
    l.near = blend(l.near, blend(d[3], q[3], n), s);
    if (l.sun0 !== 0 && !l.moon && (kind === CLOUDY || kind === FOG)) {
      l.sun0 = blend(l.sun0, 0xFFF3E8D0, 0.75);
      l.sun1 = blend(l.sun1, 0xFFEDE4D2, 0.6);
    }
    l.sunA *= n >= 0.5 ? NIGHT_SUN[kind] : DAY_SUN[kind];
    l.stars = n > 0.6 && kind <= PARTLY ? (n - 0.6) / 0.4 : 0;
    l.clouds = INK_CLOUDS[kind];
    l.fog = kind === FOG;
    if (kind > PARTLY) l.mist = 1;
    return l;
  }

  /** The hour on the fixed day for now: today's real sunrise and sunset land on 5:45 and 17:42. */
  function fixedHour(now, s) {
    if (s.polar === 'day') return 12;
    if (s.polar === 'night') return 0;
    var c;
    if (now >= s.rise && now <= s.set) c = SUNRISE + (now - s.rise) / (s.set - s.rise) * (SUNSET - SUNRISE);
    else if (now > s.set) c = SUNSET + (now - s.set) / 3600000;
    else c = SUNRISE - (s.rise - now) / 3600000;
    return (c % 24 + 24) % 24;
  }

  // MARK: - Weather sky (WeatherSky)

  var DAY = [
    [0xFF2F7FD4, 0xFF6AAEE8, 0xFFE6F0FA], [0xFF4F91D2, 0xFF7FB2E4, 0xFFE4EDF7], [0xFF7D8A9A, 0xFFA3AEBB, 0xFFE4E7EB],
    [0xFF46546A, 0xFF5F6E84, 0xFFAAB4C1], [0xFF161C27, 0xFF232B39, 0xFF444D5D], [0xFFB8C0C9, 0xFFCDD3D9, 0xFFECEEF0]];
  var NIGHT = [
    [0xFF040A18, 0xFF0B1730, 0xFF16274A], [0xFF060D1D, 0xFF0E1A33, 0xFF18284A], [0xFF0F1622, 0xFF18212F, 0xFF232D3D],
    [0xFF0A1222, 0xFF111C31, 0xFF0A0F1B], [0xFF06090F, 0xFF0D121B, 0xFF141A25], [0xFF161D29, 0xFF222A37, 0xFF2C3442]];
  var CLOUD_DAY = [0xF2FFFFFF, 0xF2FFFFFF, 0xEBECF0F5, 0xEBAAB4C2, 0xF2404858, 0xCCF0F2F5];
  var CLOUD_NIGHT = [0x80506080, 0x9E546484, 0xD93A4458, 0xD9343E52, 0xEB1E2430, 0x99465060];
  // One cloud: height, size, seconds to cross the screen, where it starts (0..1).
  var SOME = [[50, 1.0, 140, 0.00], [260, 0.7, 200, 0.30], [430, 0.85, 170, 0.62], [620, 0.6, 230, 0.85]];
  var MANY = [[-40, 1.5, 120, 0.00], [120, 1.25, 160, 0.22], [300, 1.4, 140, 0.48], [470, 1.1, 190, 0.70],
    [620, 1.3, 170, 0.36], [760, 1.2, 210, 0.88]];
  // Cloud shapes in a 640 x 240 box: the back and front rows of puffs [x, y, r], then the flat base [y, left, right].
  var BACK = [[[250, 120, 78], [370, 100, 92], [470, 135, 62]], [[210, 125, 66], [320, 95, 88], [430, 118, 72]],
    [[300, 110, 74], [410, 125, 60]]];
  var FRONT = [[[150, 160, 52], [245, 135, 70], [350, 128, 80], [455, 155, 58], [530, 172, 36]],
    [[130, 168, 42], [215, 145, 62], [310, 130, 74], [410, 150, 62], [500, 170, 40]],
    [[190, 160, 50], [280, 140, 64], [380, 150, 58], [460, 172, 38]]];
  var BASE = [[205, 110, 560], [205, 95, 535], [205, 150, 495]];
  // Fog: three ridges of hills, far to near: base line, height, wave, phase, how much they stand out of the haze.
  var HILLS = [[600, 70, 0.0030, 1.3, 0.34], [690, 58, 0.0046, 4.1, 0.56], [790, 46, 0.0062, 2.2, 0.8]];

  function puffs(ctx, list, base, left, right, dy) {
    ctx.beginPath();
    for (var i = 0; i < list.length; i++) circle(ctx, list[i][0], list[i][1] + dy, list[i][2]);
    roundRect(ctx, left, base - 46 + dy, right, base + dy, 23);
  }

  /** One illustrated cloud, opaque: a shaded back row of puffs, a front row lit from the top, a soft shadow between. */
  function cloudArt(shape, color, skyTop) {
    var c = canvas(640, 240), ctx = c.ctx;
    var base = BASE[shape][0], left = BASE[shape][1], right = BASE[shape][2];
    var light = opaque(color), shade = blend(light, opaque(skyTop), 0.42);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, 640, base);
    ctx.clip();
    puffs(ctx, BACK[shape], base - 8, left + 40, right - 40, 0);
    ctx.fillStyle = linear(ctx, 30, base, [[0, css(blend(light, shade, 0.3))], [1, css(shade)]]);
    ctx.fill();
    ctx.save();   // the front row's shadow on the back one: the shape drawn far away, only its blurred shadow lands here
    ctx.translate(-4000, 0);
    ctx.shadowColor = css(shade, 0.6);
    ctx.shadowBlur = 14 * K;
    ctx.shadowOffsetX = 4000 * K;
    puffs(ctx, FRONT[shape], base, left, right, -2);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.restore();
    var f = canvas(640, 240), fx = f.ctx;   // the front row on its own, so the light and the shade land only on it
    puffs(fx, FRONT[shape], base, left, right, 0);
    fx.fillStyle = linear(fx, 70, base, [[0, css(light)], [0.5, css(light)], [1, css(blend(light, shade, 0.55))]]);
    fx.fill();
    fx.globalCompositeOperation = 'source-atop';
    var hi = blend(light, 0xFFFFFFFF, 0.75), rgb = argb(light), hiA = 0.2 + 0.4 * (rgb[1] + rgb[2] + rgb[3]) / 765;
    for (var i = 0; i < FRONT[shape].length; i++) {
      var p = FRONT[shape][i];
      fx.fillStyle = radial(fx, p[0] - p[2] * 0.25, p[1] - p[2] * 0.4, p[2] * 0.9, [[0, css(hi, hiA)], [1, css(hi, 0)]]);
      fx.fillRect(0, 0, 640, 240);
    }
    fx.fillStyle = linear(fx, base - 60, base, [[0, css(shade, 0)], [1, css(shade, 0.5)]]);
    fx.fillRect(0, 0, 640, 240);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(f.el, 0, 0);
    ctx.restore();
    return c.el.toDataURL();
  }

  /** The mist: long soft streaks of one color. */
  function mist(color) {
    var m = canvas(2600, 260), rnd = random(7);
    for (var i = 0; i < 18; i++) {
      var a = 0.45 + rnd() * 0.4, cx = rnd() * 2600, cy = 110 + rnd() * 50, rx = 180 + rnd() * 260, ry = 34 + rnd() * 36;
      softOval(m.ctx, cx, cy, rx, ry, 40, color, a);
    }
    return m.el.toDataURL();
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
    return t.el.toDataURL();
  }

  /** Rain falling on the slant: a tile scrolled down inside a skewed layer, near and far. */
  function rain(layer, heavy, colors, widths, slantDeg, counts) {
    for (var k = 0; k < 2; k++) {
      var slant = div('wsky-rain', layer), sheet = div('wsky-sheet', slant), near = k === 1;
      transform(slant, 'skewX(' + -slantDeg + 'deg)');
      sheet.style.backgroundImage = 'url(' + rainTile(near, counts[k], colors[k], widths[k]) + ')';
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
    return t.el.toDataURL();
  }

  /** Snow: three depths of flakes, falling slowly and swaying from side to side, the near ones bigger and faster. */
  function snow(layer, n) {
    var color = blend(0xFFFFFFFF, 0xFFD8E0EE, n), alpha = 0.9 - 0.2 * n;
    var depths = [[61, 70, 1.2, 2.4, 45, 18, 7], [62, 40, 2, 3.6, 75, 30, 5], [63, 18, 3.5, 6, 120, 45, 4]];
    for (var i = 0; i < 3; i++) {
      var d = depths[i], sway = div('wsky-snow', layer), sheet = div('wsky-sheet', sway);
      sheet.style.backgroundImage = 'url(' + snowTile(d[0], d[1], d[2], d[3] * 1.25, color, alpha, blend(0xFF7A8699, 0xFF1A2232, n)) + ')';
      move(sheet, 'transform: translate3d(0,0,0)', 'transform: translate3d(0,540px,0)', Math.round(540 / d[4] * 100) / 100, i * 0.29);
      move(sway, 'transform: translate3d(' + -d[5] + 'px,0,0)', 'transform: translate3d(' + d[5] + 'px,0,0)', d[6], i * 0.37, true,
          'transform: translate3d(0,0,0)');
    }
  }

  /** Lightning: two strikes in turn, each lighting the whole sky (that stays put) with its bolt in the middle depth. */
  function lightning(scene, before, mid) {
    var bolts = [[1180, -20, [150, 0, 118, 150, 162, 160, 96, 330, 140, 338, 60, 560], [118, 150, 70, 230]],
      [330, -10, [110, 0, 84, 120, 122, 128, 70, 270, 104, 276, 40, 440], null]];
    for (var b = 0; b < 2; b++) {
      var flash = div('wsky-strike', null), strike = div('wsky-strike', mid), bolt = canvas(W, H), bx = bolt.ctx;
      flash.style.background = css(0xFFE8EEFF, 0.5);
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

  /** Where the sun stands: its height in the sky (degrees) as a height on the screen. */
  function sunY(elev, fallback) { return elev === null ? fallback : clamp(585 - elev * 6.5, 110, 640); }

  function buildWeather(s, kind, n, ctx) {
    var day = 1 - n, top = [], i;
    for (i = 0; i < 3; i++) top.push(blend(DAY[kind][i], NIGHT[kind][i], n));
    // The season's light: cool and clear in winter, fresh in spring, warm and hazy in summer, golden in autumn
    top[1] = seasonTint(top[1], SEASON_HORIZON, ctx.season, 0.22 * (1 - n));
    top[2] = seasonTint(top[2], SEASON_HORIZON, ctx.season, 0.42 * (1 - n));
    var base = canvas(16, H, 0, 0);
    base.el.style.width = W + 'px';
    base.ctx.fillStyle = linear(base.ctx, 0, H, [[0, css(top[0])], [0.4 + 0.1 * n, css(top[1])], [1, css(top[2])]]);
    base.ctx.fillRect(0, 0, 16, H);
    s.appendChild(base.el);
    var far = depthLayer(s, FAR), mid = depthLayer(s, MID);

    // Far: the sun by day, the moon and the stars by night (both at dusk); a few stars between the clouds of a cloudy night
    var sx = 1150, sy = sunY(ctx.elev, 150);
    if (kind === CLOUDY && !ctx.snow && n > 0.004) {
      var gaps = div('wsky-part', far);
      gaps.style.opacity = n * 0.4;
      starSky(gaps, {now: ctx.now, lat: ctx.lat, lon: ctx.lon, moonWash: ctx.moonWash, ink: false, milky: 0});
    }
    if (kind === CLEAR || kind === PARTLY) {
      var strength = kind === CLEAR ? 1 : 0.85;
      if (day > 0.004) {
        var holder = div('wsky-part', far), glow = canvas(1040, 1040, sx - 520, sy - 520);
        holder.style.opacity = day;
        glow.ctx.fillStyle = radial(glow.ctx, 520, 520, 520,
            [[0, css(0xF0FFF4D6, strength)], [0.35, css(0x66FFE4B0, strength)], [1, css(0x00FFE4B0)]]);
        glow.ctx.fillRect(0, 0, 1040, 1040);
        glow.ctx.beginPath();
        circle(glow.ctx, 520, 520, 62);
        glow.ctx.fillStyle = css(0xFFFFF3D6, strength);
        glow.ctx.fill();
        holder.appendChild(glow.el);
        move(glow.el, 'opacity: 0.92', 'opacity: 1', 4.5, 0, true, 'opacity: 1');
      }
      if (n > 0.004) {
        var night = div('wsky-part', far), sky = canvas(W, H * 0.62);
        night.style.opacity = n;
        starSky(night, {now: ctx.now, lat: ctx.lat, lon: ctx.lon, moonWash: ctx.moonWash, ink: false,
          milky: n * n * (1 - ctx.moonWash) * (kind === CLEAR ? 1 : 0.6)});
        var mg = sky.ctx, phase = ctx.moon;
        if (phase.lit > 0.03) {   // a new moon isn't there to see
        mg.fillStyle = radial(mg, 1150, 150, 340, [[0, css(0x55BED2FF, 0.3 + 0.7 * phase.lit)], [1, css(0x00BED2FF)]]);
        mg.fillRect(1150 - 340, 0, 680, 490);
        mg.fillStyle = css(0xFF1A2438, 0.35);   // the dark side, faintly
        mg.beginPath();
        circle(mg, 1150, 150, 64);
        mg.fill();
        moonPath(mg, 1150, 150, 64, phase, ctx.south);
        mg.fillStyle = css(0xFFE8EEFB, kind === CLEAR ? 1 : 0.8);
        mg.fill();
        }
        night.appendChild(sky.el);
      }
    }

    // Fog: a soft disc behind the haze, the hills, the mist drifting over them
    if (kind === FOG) {
      var disc = canvas(760, 760, sx - 380, sunY(ctx.elev, 210) - 380), dx = disc.ctx;
      dx.fillStyle = radial(dx, 380, 380, 380, [[0, css(blend(0x99FFF6E6, 0x40C8D2E6, n))], [1, css(0x00FFF6E6)]]);
      dx.fillRect(0, 0, 760, 760);
      dx.beginPath();
      circle(dx, 380, 380, 70);
      dx.fillStyle = css(blend(0xB3FFFAF0, 0x59D8E0EE, n));
      dx.fill();
      far.appendChild(disc.el);
      var haze = blend(0xFFECEEF0, 0xFF2C3442, n), hill = seasonTint(blend(0xFF7E8C9A, 0xFF0B1018, n), SEASON_NEAR, ctx.season, 0.3 * (1 - n));
      var streak = mist(blend(0xFFFFFFFF, 0xFF5A6578, n)), depths = [far, mid, depthLayer(s, NEAR)];
      for (i = 0; i < 3; i++) {
        var r = HILLS[i], h = canvas(2440, H, -260, 0), hx = h.ctx;
        hx.translate(260, 0);
        hx.beginPath();
        hx.moveTo(-260, H);
        for (var x = -260; x <= 2180; x += 16) {
          hx.lineTo(x, r[0] + r[1] * (0.55 * Math.sin(x * r[2] + r[3]) + 0.3 * Math.sin(x * r[2] * 2.3 + r[3] * 1.7)
              + 0.15 * Math.sin(x * r[2] * 5.1 + r[3] * 0.6)));
        }
        hx.lineTo(2180, H);
        hx.closePath();
        hx.fillStyle = css(blend(haze, hill, r[4]));
        hx.fill();
        hx.fillStyle = linear(hx, r[0] - r[1], r[0] + 120, [[0, css(withAlpha(haze, 0))], [1, css(withAlpha(haze, 0.4))]]);
        hx.fillRect(-260, r[0] - r[1], 2440, H);
        depths[i].appendChild(h.el);
        var m = image(streak, 'wsky-mist', depths[i]);
        m.style.top = (r[0] - 150 + i * 10) + 'px';
        m.style.opacity = 0.55 - i * 0.1;
        move(m, 'transform: translate3d(-560px,0,0)', 'transform: translate3d(-120px,0,0)', (46 + i * 17) / 2, i * 2 / (Math.PI * 2),
            true, 'transform: translate3d(-340px,0,0)');
      }
    }

    // Middle: the clouds crossing the screen
    if (kind !== CLEAR && kind !== FOG) {
      var layout = kind === PARTLY ? SOME : MANY, color = blend(CLOUD_DAY[kind], CLOUD_NIGHT[kind], n), shapes = [];
      for (i = 0; i < 3; i++) shapes.push(cloudArt(i, color, top[0]));
      for (i = 0; i < layout.length; i++) {
        var cl = layout[i], width = 640 * cl[1], img = image(shapes[i % 3], 'wsky-cloud', mid);
        img.style.width = width + 'px';
        img.style.height = 240 * cl[1] + 'px';
        img.style.opacity = argb(color)[0] / 255;
        move(img, 'transform: translate3d(' + -width + 'px,' + cl[0] + 'px,0)', 'transform: translate3d(' + W + 'px,' + cl[0] + 'px,0)',
            cl[2], cl[3], false, 'transform: translate3d(' + (cl[3] * (W + width) - width) + 'px,' + cl[0] + 'px,0)');
      }
    }

    var near = depthLayer(s, NEAR);
    if (kind === STORM) lightning(s, near, mid);
    if (ctx.snow) snow(near, n);
    seasonThings(s, near, ctx, n, !ctx.snow && kind !== RAIN && kind !== STORM && kind !== FOG);
    if (kind === RAIN || kind === STORM) {
      var heavy = kind === STORM;
      rain(near, heavy, [css(blend(0x73EBF2FF, 0x4DCDDCFA, n)), css(blend(0xB3EBF2FF, 0x8CCDDCFA, n))], [2, 3], 9.1,
          [Math.round(28 * (heavy ? 1 : 0.65)), Math.round(12 * (heavy ? 1 : 0.65))]);
    }

    // Wash: lighter at the bottom by day, darker at the top and bottom at night and in the rain
    var wash = canvas(16, H, 0, 0), wx = wash.ctx, dim = kind === STORM || kind === RAIN ? 1 : smooth((n - 0.3) / 0.4);
    wash.el.style.width = W + 'px';
    wx.fillStyle = linear(wx, H * 0.55, H, [[0, css(0x00F0F4FA)], [1, css(0x8CF0F4FA, 1 - dim)]]);
    wx.fillRect(0, 0, 16, H);
    wx.fillStyle = linear(wx, 0, H, [[0, css(0x40040810, dim)], [0.3, css(0x00040810)], [0.6, css(0x00040810)], [1, css(0x73040810, dim)]]);
    wx.fillRect(0, 0, 16, H);
    if (kind === RAIN || kind === STORM) {   // the spray where the rain lands, rising from the bottom
      var spray = blend(0x26DCE4EE, 0x1E788CAF, n);
      wx.fillStyle = linear(wx, H * 0.6, H * 0.8, [[0, css(spray, 0)], [1, css(spray)]]);
      wx.fillRect(0, H * 0.6, 16, H * 0.4);
    }
    if (kind === FOG) {   // a veil of haze over everything
      wx.fillStyle = css(blend(0xFFECEEF0, 0xFF2C3442, n), 0.18 - 0.06 * n);
      wx.fillRect(0, 0, 16, H);
    }
    s.appendChild(wash.el);
    // The glass (shelf, drawer) takes the sky behind it, near the bottom of the screen
    return {light: n >= 0.5 || kind === RAIN || kind === STORM,
      glass: blend(blend(DAY[kind][1], DAY[kind][2], 0.7), blend(NIGHT[kind][1], NIGHT[kind][2], 0.7), n)};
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
  // Tints for each season (winter, spring, summer, autumn): the mountains' sky, far ridges, near ridges; the weather
  // sky's horizon.
  var SEASON_SKY = [0xFFDCE6F0, 0xFFF3F2E2, 0xFFFBE7C6, 0xFFF4D9A8];
  var SEASON_FAR = [0xFFB8C6D4, 0xFFB9CDB4, 0xFFA9C2B0, 0xFFD2B79A];
  var SEASON_NEAR = [0xFF34465E, 0xFF3E5E45, 0xFF1F4A3E, 0xFF6A3E26];
  var SEASON_HORIZON = [0xFFD8E4F2, 0xFFE6F2E0, 0xFFF6E8CF, 0xFFF0DAB2];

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
    var c = canvas(20, 14), x = c.ctx, tone = blend(0xFFF8D3DC, 0xFFFBE6EA, rnd());
    x.save();
    x.translate(10, 7);
    x.scale(9, 6);
    x.fillStyle = radial(x, -0.2, -0.2, 1.2, [[0, css(0xFFFFF4F6)], [0.6, css(tone)], [1, css(blend(tone, 0xFFE89AAE, 0.5))]]);
    x.beginPath();
    circle(x, 0, 0, 1);
    x.fill();
    x.restore();
    return c.el.toDataURL();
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
    return c.el.toDataURL();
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
   * The season's things in front of the sky: petals, fireflies, leaves, frost. `n` 0 day .. 1 night; `calm` false in
   * rain, storms, snow and fog (then only the frost).
   */
  function seasonThings(scene, near, ctx, n, calm) {
    var se = ctx.season;
    if (!se || se.amp <= 0) return;
    var w = se.w, amp = se.amp, rnd = random(41), i;
    if (calm) {
      var petals = Math.round(24 * w[1] * amp * (1 - 0.5 * n));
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
      for (i = 0; i < flies; i++) {
        var fly = div('wsky-star', near), fx = 80 + rnd() * 1760, fy = 560 + rnd() * 380, dx = 30 + rnd() * 50, dy = 15 + rnd() * 30;
        fly.style.left = fx + 'px';
        fly.style.top = fy + 'px';
        fly.style.width = fly.style.height = '22px';
        fly.style.background = '-webkit-radial-gradient(' + css(0xFFFAFFD0) + ' 10%, ' + css(0xFFE0F58A, 0.7) + ' 22%, ' + css(0xFFD8F07A, 0.18) + ' 45%, ' + css(0xFFD8F07A, 0) + ' 70%)';
        fly.style.background = 'radial-gradient(' + css(0xFFFAFFD0) + ' 10%, ' + css(0xFFE0F58A, 0.7) + ' 22%, ' + css(0xFFD8F07A, 0.18) + ' 45%, ' + css(0xFFD8F07A, 0) + ' 70%)';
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
  var RIDGES = [[600, 95, 0.0024, 0.4], [660, 115, 0.0030, 2.1], [730, 135, 0.0036, 4.0], [810, 150, 0.0042, 1.2],
    [890, 160, 0.0048, 3.3], [970, 165, 0.0054, 5.1]];
  var TOP = 400, MARGIN = 160, RES = [0.5, 0.75, 1];   // the far ridges sit in mist: drawn smaller, scaled up
  // Soft cloud washes: overlapping ellipses [x, y, rx, ry, opacity] in an 1100 x 300 box.
  var WASHES = [[[560, 150, 420, 70, 0.55], [520, 140, 300, 52, 0.95], [700, 160, 240, 44, 0.85], [330, 168, 200, 34, 0.7]],
    [[540, 150, 400, 64, 0.55], [460, 150, 280, 48, 0.9], [680, 140, 260, 56, 0.95]],
    [[560, 155, 440, 72, 0.5], [600, 145, 320, 54, 0.95], [380, 165, 180, 34, 0.75]]];
  // Partly cloudy keeps one composition (upper left, right of the sun, two faint ones): x, y, size, opacity.
  var ANCHORS = [[-260, 10, 1.15, 1], [930, 190, 1.25, 1], [1250, -60, 0.8, 0.7], [380, 330, 0.9, 0.55]];
  var CLOUD_Y = [20, 230, 120, 420, 20, 300, 160, 380];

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
    return c.el.toDataURL();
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

  /** A disc's brush bands: four wavy bands across its lower half, from x0 for `width` (disc of radius r centred at x0 + r). */
  function bands(ctx, x0, cy, r, width, color) {
    ctx.save();
    ctx.fillStyle = css(color);
    for (var i = 0; i < 4; i++) {
      var by = cy + r * (0.02 + i * 0.22);
      ctx.beginPath();
      ctx.moveTo(x0, cy + r * 1.2);
      for (var x = 0; x <= width + 0.01; x += r / 12) ctx.lineTo(x0 + x, by + Math.sin((x - r) / r * 3 + i * 1.3) * r * 0.06);
      ctx.lineTo(x0 + width, cy + r * 1.2);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  function buildInk(s, kind, drizzle, hour, ctx) {
    var l = inkLook(kind, hour), night = l.night >= 0.5, i, se = ctx.season;
    if (se) {   // the season's colors over the day's and the weather's
      var dayLight = 1 - 0.6 * l.night;
      l.sky0 = seasonTint(l.sky0, SEASON_SKY, se, 0.25 * dayLight);
      l.sky1 = seasonTint(l.sky1, SEASON_SKY, se, 0.3 * dayLight);
      l.far = seasonTint(l.far, SEASON_FAR, se, 0.4 * dayLight);
      l.near = seasonTint(l.near, SEASON_NEAR, se, 0.62 * dayLight);
      // Misty mornings in autumn and winter, clear summer days
      l.mist *= 1 + se.amp * (0.6 * (se.w[3] + se.w[0]) - 0.4 * se.w[2]);
    }
    if (kind === CLOUDY && !drizzle && !ctx.snow && l.night > 0.6) l.stars = (l.night - 0.6) / 0.4 * 0.35;   // between the clouds
    if (ctx.elev !== null && !l.moon && l.sun0 !== 0) l.sy = sunY(ctx.elev, l.sy);   // the sun as high as it really is

    var base = canvas(16, H, 0, 0);
    base.el.style.width = W + 'px';
    base.ctx.fillStyle = linear(base.ctx, 0, H * 0.62, [[0, css(l.sky0)], [1, css(l.sky1)]]);
    base.ctx.fillRect(0, 0, 16, H);
    s.appendChild(base.el);
    var far = depthLayer(s, FAR);

    // The night sky over the city: its real stars, the Milky Way, the planets (warmer, as the ink's colors)
    if (l.stars > 0.01) {
      var starLayer = div('wsky-part', far);
      starLayer.style.opacity = l.stars;
      starSky(starLayer, {now: ctx.now, lat: ctx.lat, lon: ctx.lon, moonWash: ctx.moonWash, ink: true,
        milky: l.stars * l.stars * (1 - ctx.moonWash) * (kind === CLEAR ? 1 : kind === PARTLY ? 0.6 : 0)});
    }

    // The sun or the moon: a soft glow, the disc lit from the top, a few wavy brush bands across its lower half
    if (l.sun0 !== 0 && l.sunA > 0.01 && !(l.moon && ctx.moon.lit < 0.03)) {   // a new moon isn't there to see
      var a = Math.min(1, l.sunA), r = l.sr, size = r * 6, d = canvas(size, size, l.sx - size / 2, l.sy - size / 2), dx = d.ctx, c = size / 2;
      var glowA = l.moon ? 0.2 * (0.3 + 0.7 * ctx.moon.lit) : 0.16;
      dx.globalAlpha = a;
      dx.fillStyle = radial(dx, c, c, r * 3, [[0, css(l.sun0, glowA)], [0.27, css(l.sun0, glowA)], [1, css(withAlpha(l.sun0, 0))]]);
      dx.fillRect(0, 0, size, size);
      var disc = canvas(size, size), ox = disc.ctx;
      ox.beginPath();
      circle(ox, c, c, r);
      ox.fillStyle = linear(ox, c - r, c + r, [[0, css(l.sun0)], [0.5, css(blend(l.sun0, l.sun1, 0.3))], [1, css(blend(l.sun1, l.sky1, l.moon ? 0 : 0.25))]]);
      ox.fill();
      if (l.moon) bands(ox, c - r, c, r, 2 * r, 0x14FFFAEB);   // the moon's, faint, stay still
      if (l.moon) {   // the moon in its phase: the dark side only faintly there
        ox.globalCompositeOperation = 'destination-in';
        ox.fillStyle = '#000';
        moonPath(ox, c, c, r, ctx.moon, ctx.south);
        ox.fill();
        dx.fillStyle = css(blend(l.sky0, 0xFF000000, 0.2), 0.45);
        dx.beginPath();
        circle(dx, c, c, r);
        dx.fill();
      }
      dx.setTransform(1, 0, 0, 1, 0, 0);
      dx.drawImage(disc.el, 0, 0);
      far.appendChild(d.el);
      if (!l.moon) {
        // The sun's brush bands flow slowly across it (InkSky: sin(3x/r + 1.3i + 0.15t)): a strip one wave longer than
        // the disc, inside a round window, moved by one wave every 42 s.
        var wave = Math.PI * 2 * r / 3, win = div('wsky-disc', far), strip = canvas(2 * r + wave, 2 * r);
        win.style.left = (l.sx - r) + 'px';
        win.style.top = (l.sy - r) + 'px';
        win.style.width = win.style.height = 2 * r + 'px';
        win.style.opacity = a;
        bands(strip.ctx, 0, r, r, 2 * r + wave, 0x33FFF2E4);
        win.appendChild(strip.el);
        move(strip.el, 'transform: translate3d(0,0,0)', 'transform: translate3d(' + -wave + 'px,0,0)', Math.PI * 2 / 0.15, 0);
      }
    }

    // Soft cloud washes: partly cloudy keeps a composition swaying in place; cloudier skies drift across
    var clouds = depthLayer(s, MID * 0.6);
    if (l.clouds > 0) {
      var tone = night ? blend(l.sky1, l.far, 0.5) : kind === STORM ? blend(l.sky0, l.near, 0.3)
          : kind >= CLOUDY ? blend(blend(l.sky1, 0xFFFFFFFF, 0.55), l.far, 0.12) : blend(l.sky1, 0xFFFFFFFF, 0.92), fade = 1;
      if (!night && kind !== STORM && l.sunA > 0) {   // a low sun: the clouds melt into the sky's own warm colour
        var low = clamp((l.sy - 250) / 220, 0, 1);
        if (low > 0) {
          tone = blend(tone, blend(blend(l.sky0, l.sky1, 0.45), 0xFFFFFFFF, 0.14), (kind >= CLOUDY ? 0.5 : 0.9) * low);
          fade = 1 - (kind >= CLOUDY ? 0.15 : 0.35) * low;
        }
      }
      var art = [inkCloud(0, tone, fade), inkCloud(1, tone, fade), inkCloud(2, tone, fade)];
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

    // The mountains, far to near (two ridges in each depth), with mist drifting between the depths
    var mistColor = l.sky1, streak = null, layers = [far, mid, null];
    for (var g = 0; g < 3; g++) {
      var layer = g === 2 ? depthLayer(s, NEAR) : depthLayer(s, [FAR, MID][g]);
      layers[g] = layer;
      var bw = W + 2 * MARGIN, bh = H - TOP, rc = canvas(bw, bh, -MARGIN, TOP, RES[g]), rx = rc.ctx;
      rx.translate(MARGIN, -TOP);
      for (var j = g * 2; j < g * 2 + 2; j++) {
        var rr = RIDGES[j], crest = blend(l.far, l.near, Math.pow(j / 5, 1.15));
        if (l.fog) crest = blend(crest, mistColor, j < 4 ? 0.55 - j * 0.08 : 0.25);
        rx.beginPath();
        rx.moveTo(-MARGIN, H);
        for (var x = -160; x <= 2080; x += 8) rx.lineTo(x, ridgeY(x, rr));
        rx.lineTo(W + MARGIN, H);
        rx.closePath();
        rx.fillStyle = linear(rx, rr[0] - rr[1] * 1.4, rr[0] + 150, [[0, css(crest)], [0.5, css(blend(crest, mistColor, 0.3))], [1, css(blend(crest, mistColor, 0.6))]]);
        rx.fill();
        rx.save();
        rx.clip();
        // Snow on the peaks (and in winter a dusting of it): the higher a crest climbs, the whiter it is
        var dust = ctx.snow ? 1 : se ? se.w[0] * se.amp * 0.85 * (ctx.temp === null ? 1 : clamp((10 - ctx.temp) / 8, 0, 1)) : 0;
        if (dust > 0.05) {
          var cap = blend(0xFFFFFFFF, 0xFFC8D2E0, l.night);
          rx.fillStyle = linear(rx, rr[0] - rr[1] * 1.25, rr[0] - rr[1] * (ctx.snow ? 0.35 : 0.55),
              [[0, css(cap, 0.92 * dust)], [0.6, css(cap, 0.55 * dust)], [1, css(cap, 0)]]);
          rx.fillRect(-MARGIN, rr[0] - rr[1] * 1.6, W + 2 * MARGIN, rr[1] * 1.3);
        }
        // contour lines flowing down from the crest
        rx.strokeStyle = css(blend(crest, night ? 0xFF8899AA : 0xFF000000, night ? 0.25 : 0.3), 0.4);
        rx.lineWidth = 1.3;
        for (var k = 1; k <= 4; k++) {
          var off = k * k * 4 + 6;
          rx.beginPath();
          for (x = -160; x <= 2080; x += 8) {
            var cy = ridgeY(x + k * 15, rr) + off + 7 * Math.sin(x * 0.011 + k * 1.7 + j);
            if (x === -160) rx.moveTo(x, cy); else rx.lineTo(x, cy);
          }
          rx.stroke();
        }
        rx.restore();
      }
      layer.appendChild(rc.el);
      if (g === 2 && !l.fog && l.mist < 1.2) continue;
      var ma = l.fog ? 0.9 : Math.min(0.95, (night ? 0.35 : 0.5) * l.mist);
      if (!streak) streak = mist(opaque(mistColor));
      var m = image(streak, 'wsky-mist', layer);
      m.style.top = (440 + g * 110) + 'px';
      m.style.opacity = ma;
      move(m, 'transform: translate3d(-540px,0,0)', 'transform: translate3d(-140px,0,0)', (50 + g * 15) / 2, g * 2 / (Math.PI * 2), true,
          'transform: translate3d(-340px,0,0)');
    }

    var near = depthLayer(s, NEAR);
    if (kind === STORM) lightning(s, layers[0], mid);
    if (kind === RAIN || kind === STORM) {   // light rain outside, faint, and the drops on the glass in front
      rain(near, kind === STORM, [css(night ? 0x0FD2DCEB : 0x0E323E4A), css(night ? 0x1BD2DCEB : 0x18323E4A)], [1.2, 1.8], 6.8,
          [kind === STORM ? 28 : 18, kind === STORM ? 12 : 8]);
    }
    if (ctx.snow) snow(near, l.night);
    seasonThings(s, near, ctx, l.night, !ctx.snow && !drizzle && kind !== RAIN && kind !== STORM && kind !== FOG);
    if (drizzle || kind === RAIN || kind === STORM) glassLayer(depthLayer(s, NEAR * 0.15), drizzle ? 0 : kind === STORM ? 2 : 1, night);
    // The glass (shelf, drawer) takes the misty mountains behind it
    return {light: night || kind === STORM, glass: blend(blend(l.far, l.near, 0.45), l.sky1, 0.35)};
  }

  // MARK: - Scenes over time

  var holder = null, parallax = 0, input = null, current = null, timer = 0, lightText = false, glassStyle = null;

  /**
   * The glass (the shelf's bar, the drawer's keys, the sheets' glass) tinted by the sky behind it, as on Android: its
   * color moves on as slowly as the sky does.
   */
  function tint(color, seconds) {
    if (!glassStyle) {
      glassStyle = document.createElement('style');
      document.getElementsByTagName('head')[0].appendChild(glassStyle);
    }
    if (color === null) { glassStyle.textContent = ''; return; }
    var t = 'background-color ' + seconds + 's linear';
    glassStyle.textContent =
      '.wsky-on #platter, .wsky-on .glass { background: ' + css(color, 0.55) + '; background-image: -webkit-linear-gradient(top, rgba(255,255,255,0.24), rgba(255,255,255,0.04));' +
      ' background-image: linear-gradient(rgba(255,255,255,0.24), rgba(255,255,255,0.04)); -webkit-transition: ' + t + '; transition: ' + t + '; }\n' +
      '.wsky-on.night #platter, .wsky-on.night .glass { background-color: ' + css(color, 0.62) + '; background-image: -webkit-linear-gradient(top, rgba(255,255,255,0.08), rgba(255,255,255,0));' +
      ' background-image: linear-gradient(rgba(255,255,255,0.08), rgba(255,255,255,0)); }';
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
   * The sky now for these settings: which scene, and how long its fade into the next takes. The weather sky steps by
   * 1/40 of the way from day to night (as the sun goes from 3° above the horizon to 9° below it, a twilight as long as
   * it really is there today); the mountains by 3 minutes of their day.
   */
  function state(o) {
    var now = Date.now(), lat = parseFloat(o.lat), lon = parseFloat(o.lon), ok = !isNaN(lat) && !isNaN(lon);
    var s = ok ? sun(now, lat, lon) : {elev: null, polar: 'none'};
    var k = kind(o.code), drizzle = o.code >= 51 && o.code <= 57;
    var phase = moonPhase(now), la = ok ? lat : 45, lo = ok ? lon : 0;
    var ctx = {elev: o.theme === 'auto' ? s.elev : null, moon: phase, south: lat < 0, now: now, lat: la, lon: lo,
      // How much a bright moon that's up washes the faint stars out
      moonWash: phase.lit * clamp(Math.sin(moonAltitude(now, la, lo) * RAD) * 2.5, 0, 1),
      snow: o.code >= 71 && o.code <= 77 || o.code === 85 || o.code === 86,
      season: o.seasons === false ? null : seasons(now, la), temp: typeof o.temp === 'number' ? o.temp : null};
    // The season, in steps of about a week (so a scene changes for it every few days, too slowly to see)
    var sk = ctx.season ? ctx.season.w.map(function (x) { return Math.round(x * ctx.season.amp * 12); }).join('') : 'x';
    var tag = (ctx.snow ? 's' : '') + (o.motion === false ? 'still' : '') + sk + (ctx.temp === null ? '' : ctx.temp < 0 ? 'f' : ctx.temp < 4 ? 'c' : '');
    if (o.style === 'ink') {
      var hour = o.theme === 'light' ? 12 : o.theme === 'dark' ? 0 : ok && s.polar !== 'none' ? fixedHour(now, s) : new Date(now).getHours() + new Date(now).getMinutes() / 60;
      var step = Math.round(hour * 20) / 20;
      // A step is 3 minutes of the fixed day: longer in real time on a long summer day, shorter in winter. Its fade
      // lasts that long, and a little more (the check runs every 20 s), so the next one starts before it ends.
      var ratio = s.rise && now >= s.rise && now <= s.set ? (s.set - s.rise) / 3600000 / (SUNSET - SUNRISE) : 1;
      return {key: 'ink' + (drizzle ? 'd' : k) + tag + '@' + step, weather: 'ink' + (drizzle ? 'd' : k) + tag, seconds: Math.round(180 * ratio) + 25,
        build: function (scene) { return buildInk(scene, drizzle ? CLOUDY : k, drizzle, step, ctx); }};
    }
    function nightAt(t) {
      if (o.theme === 'light') return 0;
      if (o.theme === 'dark') return 1;
      if (!ok) { var h = new Date(t).getHours(); return h < 6 || h >= 18 ? 1 : 0; }
      return smooth((3 - sun(t, lat, lon).elev) / 12);
    }
    var n = nightAt(now), q = Math.round(n * 40) / 40;
    // How long the sky takes to the next 1/40 at today's pace of the dusk (or the dawn): the fade lasts that long.
    var rate = Math.abs(nightAt(now + 120000) - n) / 120;
    return {key: 'sky' + k + tag + '@' + q, weather: 'sky' + k + tag, seconds: Math.round(clamp(rate > 0 ? 1 / 40 / rate : 600, 20, 600)) + 25,
      build: function (scene) { return buildWeather(scene, k, q, ctx); }};
  }

  function place(s) {
    var list = s.querySelectorAll('[data-depth]');
    for (var i = 0; i < list.length; i++) {
      transform(list[i], 'translate3d(' + Math.round(-parallax * parseFloat(list[i].getAttribute('data-depth'))) + 'px,0,0)');
    }
  }

  /** Builds the scene for now when it changed, and fades it in over the last ones (removed once it covers them). */
  function update() {
    if (!holder || !input) return;
    var st = state(input);
    if (current && st.key === current.key) return;
    var first = !current, same = current && current.weather === st.weather;
    var scene = div('wsky-scene', null);
    rules = [];
    still = weak || input.motion === false;
    var made = st.build(scene);
    lightText = made.light;
    tint(made.glass, same ? st.seconds : 3);
    if (rules.length) {
      var style = document.createElement('style');
      style.textContent = rules.join('\n');
      scene.appendChild(style);
    }
    place(scene);
    // Time going by: a slow fade lasting the whole step, so the sky never stands still between two of them. A new
    // weather (or a new background): a few seconds.
    var seconds = same ? st.seconds : first ? 1 : 3;
    var fade = 'opacity ' + seconds + 's ' + (same ? 'linear' : 'ease-in-out');
    scene.style.webkitTransition = fade;
    scene.style.transition = fade;
    holder.appendChild(scene);
    void scene.offsetWidth;   // laid out transparent first, so it fades in
    scene.className += ' on';
    current = {key: st.key, weather: st.weather, el: scene};
    setTimeout(function () {   // fully in: what's under it goes
      if (scene.parentNode !== holder) return;
      while (holder.firstChild && holder.firstChild !== scene) holder.removeChild(holder.firstChild);
    }, seconds * 1000 + 200);
  }

  return {
    /**
     * Shows a background in `into`: {style: 'ink' (mountains) or 'sky', code: the weather (Open-Meteo, or null), lat,
     * lon: the city, theme: 'auto', 'light' (always day) or 'dark' (always night), motion: false to keep it still,
     * seasons: false to leave the seasons out, temp: the temperature outside (°C) or null}. The same again changes nothing;
     * time going by is followed from here (every 20 s).
     */
    show: function (into, options) {
      if (into !== holder) {   // another place (the screensaver and back): the scene moves there as it is
        if (holder && current) while (holder.firstChild) into.appendChild(holder.firstChild);
        else current = null;
        holder = into;
      }
      input = options;
      update();
      if (!timer) timer = setInterval(function () { if (!document.hidden) update(); }, 20000);
    },

    /** Whether the sky shown is dark enough for the night's light text (night, dusk, rain or a storm). */
    lightText: function () { return lightText; },

    /** Takes the background away (Background > Picks). */
    hide: function () {
      if (holder) while (holder.firstChild) holder.removeChild(holder.firstChild);
      current = null;
      input = null;
      tint(null);
      clearInterval(timer);
      timer = 0;
    },

    /** -1 (the first app on the shelf) to 1 (the last): the depths shift a little, near ones the most. */
    parallax: function (p) {
      if (weak || p === parallax) return;
      parallax = p;
      if (current) place(current.el);
    }
  };
})();
