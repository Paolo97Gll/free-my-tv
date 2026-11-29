# Free My TV for Linux: notes for Claude

A home screen for a Linux PC on the TV's HDMI, run with a game controller or the TV's remote over HDMI-CEC. A
Linux-only fork of [Free My TV](https://github.com/simbasjungles/free-my-tv) (`upstream` remote): the Android, LG,
Samsung and website parts were removed. Keep the credits to the original projects (README's *Credits*, `LICENSE`, the
header of `web/sky.js`, the licence files in `web/fonts/` and `web/symbols/`).

The target is a small PC (an Intel i5-7500T with its HD 630) at 1080p or 4K: keep the GPU and the CPU idle when nothing
moves, and light when something does (see *Performance* below).

Before you push, run `tools/check.sh`: translations, the Prefs test, the build, and the syntax of every script. There
is no CI: this is the only check.

The person you're helping may not be technical. Keep it short and friendly, and say what you're about to do on their
PC before you do it.

## Always

- Never commit `config.properties` or any key.
- The TMDB key is theirs and secret: they paste it after `tmdb_key=` in `config.properties` themselves, or type it in
  *Home Settings* → *TMDB key*. Don't ask for it in the chat, never print it, never commit it.
- Don't change the PC's network, display or account settings beyond what `linux/install.sh` records in its log
  (`--uninstall` must be able to undo everything it did).

## Installing it for someone

1. **Ask** for their city, if they didn't say.
2. **Tools:** Python 3, Node.js 22.12+ (`node -v`; Debian 13's own is too old: NodeSource), git.
3. **Settings:** `python3 linux/build.py` once creates `config.properties`. Fill in `latitude`, `longitude`, `city`,
   `tmdb_region` and `temperature` for their city.
4. **Install:** `linux/install.sh` (sudo once, for `v4l-utils`, `python3-evdev`, the udev rule and the CEC setting).
   It builds the app, runs `npm install` in `linux/electron` and starts it with the session.
5. **Try in a window:** `python3 linux/build.py`, then in `linux/electron` `npm start -- --windowed`
   (`--size=3840x2160` for a 4K TV). Without Electron: `python3 -m http.server -d out/linux` and a browser (sample
   apps stand in for the PC's).

## The code

- `web/`: the home screen, plain HTML, CSS and JavaScript on a 1920 × 1080 stage (`#stage`, scaled by `fit()` in
  home.js). It runs only in Electron's Chromium, so modern JavaScript and CSS are fine; the existing code is ES5 and
  needn't be rewritten.
  - `tv.js`: the PC's side (apps, launch, settings, About) through `window.fmtvHost` (linux/electron/preload.js), or
    sample apps in a plain browser.
  - `data.js`: Prefs (localStorage), the weather (Open-Meteo), picks (TMDB).
  - `home.js`: the screen, the focus, the sheets, the screensaver. `gamepad.js`: a controller as the remote's keys.
  - `sky.js`: the live sky (*Performance*). `stars.js` (`tools/make_stars.py`), `zones.js` (`tools/make_zones.py`)
    are data.
  - `i18n/`: the catalogues. `symbols/`, `fonts/`, `icons/`: assets.
- `linux/build.py`: copies `web/` into `out/linux/` with `config.js` and `i18n.js`. `--generic` builds without
  `config.properties` (the city from the time zone).
- `linux/electron/`: `main.js` (the window, IPC, About; `closeOverview` shuts GNOME's Activities overview after the
  login through GNOME Shell's `OverviewActive` D-Bus property), `launcher.js` (apps from `linux/apps.json` or
  `~/.config/freemytv/apps.json`, one at a time; the window hides while one runs), `cec.js` (HDMI-CEC), `preload.js`
  (all the page may ask of the PC). `linux/padkeys.py`: a controller as keys for apps marked `"keys": true`.
- Picks (TMDB) open in Stremio when the PC has it (`Data.stremio`, `pickTarget` in home.js): `stremio:///detail/...`
  with the title's IMDb id, which main.js checks (`STREMIO_LINK`) before adding it to Stremio's command line.
- Network: only TMDB and Open-Meteo. Don't add network calls without the owner's OK.
- On-screen text: `tr('English')`, `trf('{n} min ago', {n: 12})`, `plural('plural|one:{n} season|other:{n} seasons', n)`,
  `formatDate('format|h:mm a', at)`. Only English (the code) and Italian ship. After changing text, run
  `python3 tools/translate.py` and translate what `it.json` lacks (or `--fill` with `ANTHROPIC_API_KEY`); Italian is
  hand-translated and the reference, never replaced with a machine translation. `--check` validates. To add a language:
  `--new <code>`, fill it, and add its name to `NAMES` in `web/strings.js`.
- Comments in English, short, only where the why isn't obvious.

## Performance

What costs the GPU in a Chromium page is compositing: every layer, at the screen's full size, on every frame where
anything changed. At 4K one full-screen layer is 8 M pixels, and the HD 630 has little fill rate to spare.

- The live sky is one `<canvas>` (`Sky` in `sky.js`, CSS `.wsky-surface`). A scene is built once as a tree of nodes
  (offscreen canvases as sprites, groups, tiles) shaped like the few DOM calls the builders make (`div`, `image`,
  `style.left`, `move`, `frames`), then `compile()`d to numbers. The renderer draws the tree at most `QUALITY` px wide
  (`sky_quality`: 960, 1280 or 1920), which CSS scales up to the stage. Nothing in the sky is a DOM element or a CSS
  animation.
- Each animation knows how fast it moves (`STEP` px per update) and updates on a grid of 120 ticks a second, every
  4, 8, 16... ticks (30, 15, 7.5 fps; `ticksFor`): rates nest, so things due together update on the same frame, and
  held keyframes (a shooting star's long wait) need none. Between its updates a thing keeps where it was, so a frame
  redraws only the changed places (`damaged`: a few pixel-aligned rectangles, or everything past half the screen).
  Groups that only hold things are taken apart into one flat list per scene (`prepare`), and runs of still items are
  drawn into one picture, made again only when the depths shift. It stops when nothing moves (Motion off), while the
  page is hidden (an app in front), or with no scene. The still star field is masked and cached, and turned every
  `CACHE_EVERY` ms. `Sky.stats()` reports frames drawn, partial ones, and each moving node's frame rate.
- `Sky.cover()`: under the drawer or a sheet the sky runs at 15 fps at most.
- `Sky.rest()` (home.js's `wake()`: after `Prefs.skyIdle()` seconds with no key or mouse, `sky_idle`): over `REST_MS`
  the `fast` nodes (rain, snow, particles, twinkles, shooting stars, lightning) fade out while they keep moving, and the
  rest slows to `REST_RATE` on the sky's own clock (`skyClock`, whose rate changes linearly, so nothing jumps). Turning
  things (the stars) keep the wall clock, cached every `REST_CACHE` ms. A new scene fades in over 12 s at `REST_FPS`.
  Waking does the same in reverse. A new `fast` thing in a scene must set `.fast = true` on its node.
- *Lighter animations* (`sky_light`, `Prefs.skyLight`): 24 fps at most (every 5, 10, 20... ticks), and the season's
  particles (falling leaves and petals, fireflies: `particle` on their nodes) at 12.
- A new scene (the sun half a degree on, a new weather) cross-fades in 3 to 4 seconds, not over the whole step: two
  scenes drawn together cost double.
- The glass's tint changes with a 2 s transition: a long background-color transition repaints the glass every frame.
- Focus shadows are `::before` layers whose opacity fades (*Focus shadows* in home.css), never a transitioned
  box-shadow. Tiles and app cells don't clip (`overflow: hidden` would cut the shadow off).
- The UI animates only transform and opacity, on focus changes. No `backdrop-filter`, no blur filters, no endless CSS
  animations, no `will-change` on things that don't move.
- Nothing polls while hidden: the 30 s refresh, the clock, the sky's 20 s check and the gamepad (a 25 ms timer, not
  animation frames) all stop on `document.hidden`.
- `linux/electron/main.js` turns on GPU rasterization and zero-copy, and keeps `backgroundThrottling` on.
- On a 4K TV, a 1080p desktop (GNOME's Displays) cuts the compositing work by four; the TV scales it up for free.
