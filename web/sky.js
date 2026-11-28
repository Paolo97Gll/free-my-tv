/*
 * A live sky for the weather outside, behind the home screen (Home Settings > Background > Weather sky): clear, partly
 * cloudy, cloudy, rain, thunderstorm or fog, by day or by night, with drifting clouds, falling rain, lightning,
 * twinkling stars and mist moving between hills. Three depths shift a little as the focus moves along the shelf.
 *
 * The look follows Weatherglass TV's WeatherSky (Android): its sky colors, cloud shapes, hills and timings.
 * Copyright (c) 2026 Faizal Djulianto (Weatherglass TV modifications), MIT; drawn again here for the web.
 *
 * Drawn once per kind of sky and time of day into canvases (the gradient, the sun or the moon, the stars, the clouds,
 * a tile of rain, the hills), then moved only by CSS animations of transform and opacity, which the TV's compositor
 * runs without the page drawing a frame. A new weather or the dusk builds the next scene and fades it in over the last.
 * TVs that need it lighter (`lite` and `flat` in tv.js) get the same scene standing still, drawn at half size.
 * The weather code is Open-Meteo's (WMO), from the forecast data.js already fetches: no other request.
 * Plain ES5, as the rest of web/.
 */
var Sky = (function () {
  'use strict';

  var CLEAR = 0, PARTLY = 1, CLOUDY = 2, RAIN = 3, STORM = 4, FOG = 5;
  var W = 1920, H = 1080;
  var FAR = 28, MID = 80, NEAR = 140;   // how far (px) each depth moves between the first and the last app of the shelf

  // Top, middle and bottom of the sky for each kind, by day and by night (ARGB).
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
  var BACK = [
    [[250, 120, 78], [370, 100, 92], [470, 135, 62]],
    [[210, 125, 66], [320, 95, 88], [430, 118, 72]],
    [[300, 110, 74], [410, 125, 60]]];
  var FRONT = [
    [[150, 160, 52], [245, 135, 70], [350, 128, 80], [455, 155, 58], [530, 172, 36]],
    [[130, 168, 42], [215, 145, 62], [310, 130, 74], [410, 150, 62], [500, 170, 40]],
    [[190, 160, 50], [280, 140, 64], [380, 150, 58], [460, 172, 38]]];
  var BASE = [[205, 110, 560], [205, 95, 535], [205, 150, 495]];
  // Fog: three ridges of hills, far to near: base line, height, wave, phase, how much they stand out of the haze.
  var RIDGES = [[600, 70, 0.0030, 1.3, 0.34], [690, 58, 0.0046, 4.1, 0.56], [790, 46, 0.0062, 2.2, 0.8]];

  var still = /\b(lite|flat)\b/.test(document.documentElement.className);
  var K = still ? 0.5 : 1;   // canvas pixels per stage pixel

  var holder = null, scene = null, sceneKey = '', parallax = 0, made = 0;

  // MARK: - Colors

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
  function withAlpha(c, alpha) { return (c & 0xFFFFFF) + Math.round(alpha * 255) * 0x1000000; }

  /** The same pseudo-random numbers every time (a plain LCG, exact in doubles): the stars stay where they were. */
  function random(seed) {
    var x = seed;
    return function () {
      x = (x * 1664525 + 1013904223) % 4294967296;
      return x / 4294967296;
    };
  }

  // MARK: - Pieces

  /** A canvas of w x h stage pixels (drawn at K), placed at x, y. */
  function canvas(w, h, x, y) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * K));
    c.height = Math.max(1, Math.round(h * K));
    c.style.width = w + 'px';
    c.style.height = h + 'px';
    c.style.left = (x || 0) + 'px';
    c.style.top = (y || 0) + 'px';
    var ctx = c.getContext('2d');
    ctx.scale(K, K);
    return {el: c, ctx: ctx};
  }

  function div(className, parent) {
    var d = document.createElement('div');
    d.className = className;
    if (parent) parent.appendChild(d);
    return d;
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

  /** A row of puffs on a rounded flat base, as one path. */
  function puffs(ctx, list, base, left, right, dy) {
    ctx.beginPath();
    for (var i = 0; i < list.length; i++) circle(ctx, list[i][0], list[i][1] + dy, list[i][2]);
    roundRect(ctx, left, base - 46 + dy, right, base + dy, 23);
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

  /**
   * One illustrated cloud, opaque: a back row of puffs in the shade, then the front row lit from the top (a highlight
   * on each puff, shading toward its flat bottom), with a soft shadow between the two rows.
   */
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
    // The shadow the front row casts on the back one: the shape drawn far away, only its blurred shadow lands here.
    ctx.save();
    ctx.translate(-4000, 0);
    ctx.shadowColor = css(shade, 0.6);
    ctx.shadowBlur = 14 * K;
    ctx.shadowOffsetX = 4000 * K;
    puffs(ctx, FRONT[shape], base, left, right, -2);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.restore();
    // The front row on a canvas of its own, so the light and the shade land only on it.
    var f = canvas(640, 240), fx = f.ctx;
    puffs(fx, FRONT[shape], base, left, right, 0);
    fx.fillStyle = linear(fx, 70, base, [[0, css(light)], [0.5, css(light)], [1, css(blend(light, shade, 0.55))]]);
    fx.fill();
    fx.globalCompositeOperation = 'source-atop';
    var hi = blend(light, 0xFFFFFFFF, 0.75), rgb = argb(light);
    var hiA = 0.2 + 0.4 * (rgb[1] + rgb[2] + rgb[3]) / 765;
    for (var i = 0; i < FRONT[shape].length; i++) {
      var p = FRONT[shape][i], x = p[0] - p[2] * 0.25, y = p[1] - p[2] * 0.4;
      fx.fillStyle = radial(fx, x, y, p[2] * 0.9, [[0, css(hi, hiA)], [1, css(hi, 0)]]);
      fx.fillRect(0, 0, 640, 240);
    }
    fx.fillStyle = linear(fx, base - 60, base, [[0, css(shade, 0)], [1, css(shade, 0.5)]]);
    fx.fillRect(0, 0, 640, 240);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(f.el, 0, 0);
    ctx.restore();
    return c.el;
  }

  /** The crescent moon at (1150, 150). */
  function moon(ctx, alpha) {
    var r = 64, m = canvas(160, 160), mx = m.ctx;
    mx.beginPath();
    circle(mx, 80, 80, r);
    mx.fillStyle = css(0xFFE8EEFB, alpha);
    mx.fill();
    mx.globalCompositeOperation = 'destination-out';
    mx.beginPath();
    circle(mx, 80 + r * 0.45, 80 - r * 0.25, r * 0.9);
    mx.fillStyle = '#000';
    mx.fill();
    ctx.drawImage(m.el, 1150 - 80, 150 - 80, 160, 160);
  }

  /** The stars: dots of 2.5 px, n of them in the top 60% of the sky. */
  function stars(ctx, rnd, n, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (var i = 0; i < n; i++) circle(ctx, rnd() * W, rnd() * H * 0.6, 1.25);
    ctx.fill();
  }

  /** A tile of rain streaks, seamless top to bottom: near ones longer and brighter. */
  function rainTile(near, heavy, night) {
    var tw = 960, th = 540, t = canvas(tw, th), ctx = t.ctx, rnd = random(near ? 29 : 31);
    var count = Math.round((near ? 12 : 28) * (heavy ? 1 : 0.65));
    ctx.strokeStyle = css(near ? blend(0xB3EBF2FF, 0x8CCDDCFA, night) : blend(0x73EBF2FF, 0x4DCDDCFA, night));
    ctx.lineWidth = near ? 3 : 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (var i = 0; i < count; i++) {
      var x = rnd() * tw, y = rnd() * th, len = (near ? 90 + rnd() * 60 : 50 + rnd() * 40);
      for (var dy = -th; dy <= 0; dy += th) {   // and once more a tile up, for the streaks that cross its bottom edge
        ctx.moveTo(x, y + dy);
        ctx.lineTo(x, y + dy + len);
      }
    }
    ctx.stroke();
    return t.el.toDataURL();
  }

  /** The mist: long soft streaks, in one color. */
  function mist(color) {
    var m = canvas(2600, 260), ctx = m.ctx, rnd = random(7);
    for (var i = 0; i < 18; i++) {
      var a = 0.45 + rnd() * 0.4, cx = rnd() * 2600, cy = 110 + rnd() * 50, rx = 180 + rnd() * 260, ry = 34 + rnd() * 36;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(rx + 40, ry + 40);   // the soft edge reaches past the oval, as a 40 px blur does
      ctx.fillStyle = radial(ctx, 0, 0, 1, [[0, css(color, a)], [0.55, css(color, a * 0.8)], [1, css(color, 0)]]);
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    return m.el;
  }

  function ridge(r) {
    var p = canvas(2440, H, -260, 0), ctx = p.ctx;
    ctx.translate(260, 0);
    ctx.beginPath();
    ctx.moveTo(-260, H);
    for (var x = -260; x <= 2180; x += 16) {
      ctx.lineTo(x, r[0] + r[1] * (0.55 * Math.sin(x * r[2] + r[3]) + 0.3 * Math.sin(x * r[2] * 2.3 + r[3] * 1.7)
          + 0.15 * Math.sin(x * r[2] * 5.1 + r[3] * 0.6)));
    }
    ctx.lineTo(2180, H);
    ctx.closePath();
    return p;
  }

  /** An element that runs a CSS animation (none on the TVs that keep the sky still). */
  function animate(el, name, seconds, delay, extra) {
    if (still) return;
    var v = name + ' ' + seconds + 's ' + (extra || 'linear infinite') + ' ' + (delay || 0) + 's';
    el.style.webkitAnimation = v;
    el.style.animation = v;
  }

  function transform(el, value) {
    el.style.webkitTransform = value;
    el.style.transform = value;
  }

  // MARK: - A scene

  /** Everything for one weather at one time of day, in a layer of its own. */
  function build(kind, night, code) {
    var s = div('wsky-scene'), rules = [], id = 'wsky' + (++made);
    var dayTone = !night, cloudy = kind !== CLEAR && kind !== FOG;
    var top = (night ? NIGHT : DAY)[kind];

    // The sky
    var base = canvas(W, H);
    base.ctx.fillStyle = linear(base.ctx, 0, H, [[0, css(top[0])], [night ? 0.5 : 0.4, css(top[1])], [1, css(top[2])]]);
    base.ctx.fillRect(0, 0, W, H);
    s.appendChild(base.el);

    var far = div('wsky-far', s), mid = div('wsky-mid', s), near = div('wsky-near', s);

    // Far: sun, moon and stars
    if (kind === CLEAR || kind === PARTLY) {
      var strength = kind === CLEAR ? 1 : 0.85;
      if (dayTone) {
        var glow = canvas(1040, 1040, 1150 - 520, 150 - 520);
        glow.ctx.fillStyle = radial(glow.ctx, 520, 520, 520,
            [[0, css(0xF0FFF4D6, strength)], [0.35, css(0x66FFE4B0, strength)], [1, css(0x00FFE4B0)]]);
        glow.ctx.fillRect(0, 0, 1040, 1040);
        glow.ctx.beginPath();
        circle(glow.ctx, 520, 520, 62);
        glow.ctx.fillStyle = css(0xFFFFF3D6, strength);
        glow.ctx.fill();
        far.appendChild(glow.el);
        animate(glow.el, 'wsky-breathe', 4.5, 0, 'ease-in-out infinite alternate');
      } else {
        var sky = canvas(W, H * 0.62), rnd = random(11);
        stars(sky.ctx, rnd, 140, css(0xFFEBF2FF, 0.75));
        var mg = sky.ctx;
        mg.fillStyle = radial(mg, 1150, 150, 340, [[0, css(0x55BED2FF)], [1, css(0x00BED2FF)]]);
        mg.fillRect(1150 - 340, 0, 680, 490);
        moon(mg, kind === CLEAR ? 1 : 0.8);
        far.appendChild(sky.el);
        var tw = canvas(W, H * 0.62);
        stars(tw.ctx, rnd, 40, css(0xFFEBF2FF));
        far.appendChild(tw.el);
        animate(tw.el, 'wsky-twinkle', 2.25, 0, 'ease-in-out infinite alternate');
      }
    }

    // Fog: the sun or the moon as a soft disc behind the haze, then the hills with the mist drifting over them
    if (kind === FOG) {
      var disc = canvas(760, 760, 1150 - 380, 210 - 380), dx = disc.ctx;
      dx.fillStyle = radial(dx, 380, 380, 380, night ? [[0, css(0x40C8D2E6)], [1, css(0x00C8D2E6)]]
          : [[0, css(0x99FFF6E6)], [1, css(0x00FFF6E6)]]);
      dx.fillRect(0, 0, 760, 760);
      dx.beginPath();
      circle(dx, 380, 380, 70);
      dx.fillStyle = css(night ? 0x59D8E0EE : 0xB3FFFAF0);
      dx.fill();
      far.appendChild(disc.el);
      var haze = night ? 0xFF2C3442 : 0xFFECEEF0, hill = night ? 0xFF0B1018 : 0xFF7E8C9A;
      var streak = mist(night ? 0xFF5A6578 : 0xFFFFFFFF), depths = [far, mid, near];
      for (var i = 0; i < 3; i++) {
        var r = RIDGES[i], h = ridge(r), hx = h.ctx;
        hx.fillStyle = css(blend(haze, hill, r[4]));
        hx.fill();
        hx.fillStyle = linear(hx, r[0] - r[1], r[0] + 120, [[0, css(withAlpha(haze, 0))], [1, css(withAlpha(haze, 0.4))]]);
        hx.fillRect(-260, r[0] - r[1], 2440, H);
        depths[i].appendChild(h.el);
        var m = document.createElement('img');
        m.src = streak.toDataURL();
        m.className = 'wsky-mist';
        m.style.top = (r[0] - 150 + i * 10) + 'px';
        m.style.opacity = 0.55 - i * 0.1;
        transform(m, 'translate3d(-340px,0,0)');
        depths[i].appendChild(m);
        var period = 46 + i * 17;
        animate(m, 'wsky-mist', period / 2, -period * (i * 2 / (Math.PI * 2)) / 2, 'ease-in-out infinite alternate');
      }
    }

    // Middle: the clouds, crossing the screen
    if (cloudy) {
      var layout = kind === PARTLY ? SOME : MANY, alpha = argb((night ? CLOUD_NIGHT : CLOUD_DAY)[kind])[0] / 255;
      var shapes = [];
      for (var j = 0; j < 3; j++) shapes.push(cloudArt(j, (night ? CLOUD_NIGHT : CLOUD_DAY)[kind], top[0]).toDataURL());
      for (var n = 0; n < layout.length; n++) {
        var cl = layout[n], width = 640 * cl[1], travel = W + width, img = document.createElement('img');
        img.src = shapes[n % 3];
        img.className = 'wsky-cloud';
        img.style.width = width + 'px';
        img.style.height = 240 * cl[1] + 'px';
        img.style.opacity = alpha;
        var name = id + 'c' + n;
        rules.push('@-webkit-keyframes ' + name + ' { from { -webkit-transform: translate3d(' + -width + 'px,' + cl[0] +
            'px,0); } to { -webkit-transform: translate3d(' + W + 'px,' + cl[0] + 'px,0); } }');
        rules.push('@keyframes ' + name + ' { from { transform: translate3d(' + -width + 'px,' + cl[0] +
            'px,0); } to { transform: translate3d(' + W + 'px,' + cl[0] + 'px,0); } }');
        transform(img, 'translate3d(' + (cl[3] * travel - width) + 'px,' + cl[0] + 'px,0)');   // where it stands still
        animate(img, name, cl[2], -cl[3] * cl[2]);
        mid.appendChild(img);
      }
    }

    // Lightning: two strikes in turn, each lighting the sky up from where it lands
    if (kind === STORM) {
      var bolts = [[1180, -20, [150, 0, 118, 150, 162, 160, 96, 330, 140, 338, 60, 560], [118, 150, 70, 230]],
        [330, -10, [110, 0, 84, 120, 122, 128, 70, 270, 104, 276, 40, 440], null]];
      for (var b = 0; b < 2; b++) {
        // The flash lights the whole sky and stays put; the bolt is in the middle depth, which shifts with the focus.
        var flash = div('wsky-strike', s), strike = div('wsky-strike', mid), bolt = canvas(W, H), bx = bolt.ctx;
        flash.style.background = css(0xFFE8EEFF, 0.5);
        s.insertBefore(flash, near);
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
        animate(flash, 'wsky-flash', 7.5, b ? -3.9 : 0);   // a still storm is only dark (.wsky-strike starts hidden)
        animate(strike, 'wsky-flash', 7.5, b ? -3.9 : 0);
      }
    }

    // Near: the rain, falling on the slant (a tile scrolled down inside a skewed layer)
    if (kind === RAIN || kind === STORM) {
      var heavy = kind === STORM;
      for (var k = 0; k < 2; k++) {
        var slant = div('wsky-rain', near), sheet = div('wsky-sheet', slant), nearOne = k === 1;
        sheet.style.backgroundImage = 'url(' + rainTile(nearOne, heavy, night ? 1 : 0) + ')';
        var speed = (nearOne ? 2600 : 1600) * (heavy ? 1.25 : 1);
        animate(sheet, 'wsky-fall', Math.round(540 / speed * 1000) / 1000, 0);
      }
    }

    // Wash: lighter at the bottom by day (the shelf reads on it), darker at the top and bottom at night and in the rain.
    var wash = canvas(W, H), wx = wash.ctx, dim = night || kind === STORM || kind === RAIN;
    wx.fillStyle = dim ? linear(wx, 0, H, [[0, css(0x40040810)], [0.3, css(0x00040810)], [0.6, css(0x00040810)], [1, css(0x73040810)]])
        : linear(wx, H * 0.55, H, [[0, css(0x00F0F4FA)], [1, css(0x8CF0F4FA)]]);
    wx.fillRect(0, 0, W, H);
    if (kind === RAIN || kind === STORM) {   // the spray where the rain lands, rising from the bottom
      var spray = night ? 0x1E788CAF : 0x26DCE4EE;
      wx.fillStyle = linear(wx, H * 0.6, H * 0.8, [[0, css(spray, 0)], [1, css(spray)]]);
      wx.fillRect(0, H * 0.6, W, H * 0.4);
    }
    if (kind === FOG) {   // a veil of haze over everything
      wx.fillStyle = css(night ? 0xFF2C3442 : 0xFFECEEF0, night ? 0.12 : 0.18);
      wx.fillRect(0, 0, W, H);
    }
    wash.el.className = 'wsky-wash';
    s.appendChild(wash.el);

    if (rules.length) {
      var style = document.createElement('style');
      style.textContent = rules.join('\n');
      s.appendChild(style);
    }
    s.setAttribute('data-code', code);
    return s;
  }

  function place(s) {
    var depth = [['.wsky-far', FAR], ['.wsky-mid', MID], ['.wsky-near', NEAR]];
    for (var i = 0; i < depth.length; i++) {
      var el = s.querySelector(depth[i][0]);
      if (el) transform(el, 'translate3d(' + Math.round(-parallax * depth[i][1]) + 'px,' + (i ? 0 : Math.round(-Math.abs(parallax) * 4)) + 'px,0)');
    }
  }

  // MARK: - The sky, whichever it is

  function kind(code) {
    if (code === null || code === undefined || code < 0) return PARTLY;
    if (code <= 1) return CLEAR;
    if (code === 2) return PARTLY;
    if (code === 45 || code === 48) return FOG;
    if (code >= 95) return STORM;
    if (code >= 51 && code <= 67 || code >= 80 && code <= 82) return RAIN;
    return CLOUDY;   // overcast, and snow (a heavy grey sky)
  }

  return {
    /** Whether this weather darkens the sky enough that the home screen's text turns light (rain, storms). */
    dark: function (code) { var k = kind(code); return k === RAIN || k === STORM; },

    /**
     * Shows the sky for this weather code (Open-Meteo's, or null while there's none yet) at this time of day, in
     * `into`. The same sky again changes nothing; another fades in over 2 s, and the last one goes.
     */
    show: function (into, code, night) {
      var key = kind(code) + (night ? 'n' : 'd');
      if (into === holder && key === sceneKey) return;
      holder = into;
      sceneKey = key;
      var old = scene;
      scene = build(kind(code), !!night, code);
      place(scene);
      holder.appendChild(scene);
      void scene.offsetWidth;   // laid out transparent first, so it fades in
      scene.className += ' on';
      if (old) setTimeout(function () { if (old.parentNode) old.parentNode.removeChild(old); }, 2200);
    },

    /** Takes the sky away (Background > Picks). */
    hide: function () {
      if (scene && scene.parentNode) scene.parentNode.removeChild(scene);
      scene = null;
      sceneKey = '';
    },

    /** -1 (the first app on the shelf) to 1 (the last): the three depths shift a little, near ones the most. */
    parallax: function (p) {
      if (still || p === parallax) return;
      parallax = p;
      if (scene) place(scene);
    }
  };
})();
