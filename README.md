<div align="center">

<img src="linux/icon.png" width="96" alt="">

# Free My TV for Linux

**A fast, ad-free home screen for a Linux PC on the TV.**

Your PC's apps on a glass shelf, the weather at a glance, and a live sky that follows the real sun over your city.<br>
Run from the sofa with a game controller or the TV's own remote.

<img src=".github/preview.webp" width="880" alt="The Free My TV home screen on a PC: a glass shelf of apps, shortcuts, and the weather over the live sky">

</div>

This is a Linux-only fork of [Free My TV](https://github.com/simbasjungles/free-my-tv) by its contributors (MIT): the
original also runs on Google TV, Android TV, LG and Samsung TVs. Here only the home screen for a PC on the TV's HDMI is
kept, tuned to run light on small PCs (an Intel i5-7500T with its HD 630, at 1080p or 4K).

## What you get

- **Your apps, front and center.** The PC's apps from [linux/apps.json](linux/apps.json) (Moonlight, Nightjar, Stremio,
  Kodi, Plex HTPC, Jellyfin, Steam, RetroArch, Spotify and a kiosk browser), as Flatpaks or installed packages,
  whichever the PC has. Pick which ones the shelf shows, and their order, in *Home Settings* → *Apps on the shelf*
  (OK shows or hides an app, ← → move it); the hidden ones stay in *All Apps*. Each tile shows the app's own logo, the
  one it installs on the PC.
- **Trending picks.** Three fresh picks every hour from what's trending this week and the latest releases (with a
  free [TMDB key](#the-tmdb-key)), from the streaming services you pick in *Home Settings* → *Picks from*. OK opens
  the title's page in [Stremio](https://www.stremio.com/) (it needs to be installed, with the addons you use), or the
  service's own app if `apps.json` has one.
- **Weather, one press away.** The hour-by-hour forecast (or the next 5 days), rain in the next two hours,
  sunrise and sunset, the UV index and the air quality.
- **A live sky.** Mountains under the sky that's really over your city: the sun as high as it is, the twilights, the
  real stars turning about the pole, the moon in its phase, the weather and the seasons.
- **A screensaver to match**, and dimming for a dark room.
- **Light on the GPU.** The live sky is drawn into one small canvas, only as often as what's moving in it needs (a few
  times a second for drifting clouds, never more than 30), redrawing only the places that changed, and scaled up; it
  stops when nothing moves and whenever an app is in front. After a few minutes with
  nobody at the controls (*Home Settings* → *Calm sky after*) it calms down to next to no power, and wakes at the next key. *Home Settings* →
  *Lighter animations* lowers it further. On a 4K TV, setting the PC's display to 1080p (GNOME's *Displays*) lightens it further: the TV
  scales the picture up by itself.

## Install

Tested on Debian 13 with GNOME; other distributions work with the same packages.

1. **Install the apps** you want on the shelf, for example Moonlight and Stremio from Flathub:
   ```bash
   flatpak install flathub com.moonlight_stream.Moonlight com.stremio.Stremio
   ```
2. **Install Free My TV.** It needs Node.js 22.12 or newer first (Debian 13's own is too old: take it from
   [NodeSource](https://github.com/nodesource/distributions)). It asks for sudo once, for the packages (`v4l-utils`,
   `python3-evdev`) and the system settings below, then builds the app and starts it with your session. The app runs
   from this folder, so keep it where it is:
   ```bash
   git clone -b feat/linux https://github.com/Paolo97Gll/free-my-tv && cd free-my-tv
   linux/install.sh
   ```
   Fill in `config.properties` first if you want your city and your TMDB key built in (or type them later in
   *Home Settings*). To try it in a window first: `python3 linux/build.py`, then `npm install` and
   `npm start -- --windowed` in `linux/electron` (`--size=2560x1440` shows it as a 1440p TV would).
3. **Make the PC a TV box** in GNOME's settings: *Users* → *Automatic Login* on, and *Power* → *Screen Blank* to your
   liking. The TV's picture then starts on Free My TV when the PC turns on.
   GNOME opens its Activities overview after every login; Free My TV closes it by itself a moment after it starts. If
   it stays open on your GNOME version, the [No overview at start-up](https://extensions.gnome.org/extension/4099/no-overview/)
   extension does the same.

**The controller:** the d-pad or the left stick move, A opens, B goes back. In an app, the app has the controller to
itself (Moonlight passes it to your games); a long press of the controller's Home button closes the app and brings Free
My TV back. Stremio is run with the keyboard, so while it's open the controller types its keys (arrows, Enter, Escape;
X is play and pause, Y full screen), through `linux/padkeys.py`. An app closed in any other way brings Free My TV back
too.

**Your own apps:** copy [linux/apps.json](linux/apps.json) to `~/.config/freemytv/apps.json` and edit it. Each app has
an `id`, a `title`, the command to run as `exec` (a list), a `color` or an `icon` (a full path to a picture), and
`"keys": true` for apps that need the controller as keys. Only apps whose command is installed show. Pick apps that
close when you leave them: one that stays in the background (Steam) would keep Free My TV hidden until the Home button
closes it.

**The TV's remote (HDMI-CEC):** a PC's HDMI port, and DisplayPort, rarely carry CEC. Through a DisplayPort to HDMI
adapter it works only with an active adapter that passes CEC on (DP CEC tunneling: a Parade PS176/PS186 or MegaChips
2900 chip, such as the Club3D CAC-1080 or CableCreation CD0712) on an Intel, AMD or nouveau driver; plain or passive
adapters don't. With the TV on, `ls /dev/cec*` shows whether the PC has it. If it does, Free My TV turns the TV on and
onto the PC at start, and the remote's arrows, OK and Back move it and the apps it opens (install.sh keeps CEC through
the TV's standby, and turns OK, Return, the digits and Channel up and down into keys apps understand: Enter, Esc, 0-9,
Page up and down). If not, a USB CEC adapter on the HDMI cable (Pulse-Eight's, set up as the kernel's CEC documentation
says) gives the same `/dev/cec0`.

**Uninstall:** the install writes down everything it changes in `~/.local/state/freemytv/install.log`, as it does it:
the packages that weren't on the PC before, the files it made, a copy of any file it replaced, and the kernel's CEC
setting with its old value. `linux/install.sh --uninstall` undoes all of it (packages something installed since needs
stay, and it says which) and deletes the built app. `--purge` also deletes Free My TV's own data (Home Settings, the
TMDB key, `~/.config/freemytv`). It asks before it starts (`--yes` doesn't ask). `linux/install.sh --remove` only stops
it starting with the session.

## Settings

The first values come from `config.properties`, created by the first build. Most of them can also be changed in
*Home Settings*, and that choice wins:

| Key | What it does | Default |
|---|---|---|
| `tmdb_key` | Your free TMDB key, for the picks | empty |
| `tmdb_region` | Your country (two letters): which titles are on which service | `US` |
| `latitude`, `longitude` | Your city, for the weather, the sunset and the sky | New York |
| `city` | The name on the weather card | `Weather` |
| `hide_animation` | Leave cartoons and anime out of the picks | `false` |
| `language` | `auto` (follows the system), or a language with a [translation](#translations) | `auto` |
| `clock_format` | `24`, `12` or `auto` (the language's own) | `auto` |
| `theme` | `auto` (dark from sunset to sunrise), `light` or `dark` | `auto` |
| `background` | `ink`, the live sky over the mountains; or `picks`, the focused pick's photo | `ink` |
| `sky_motion` | `false` keeps the live sky still (no drifting clouds, rain, snow or twinkling stars): the lightest on the GPU | `true` |
| `sky_quality` | How sharp the live sky is drawn before it's scaled to the screen: `low` (960 px wide), `normal` (1280) or `high` (1920). Higher costs the GPU more | `normal` |
| `sky_idle` | After how long with no key or mouse the live sky calms down, to use next to no power: rain, snow, falling leaves, fireflies and twinkles fade out over 10 seconds, and clouds, mist and the sky's colors slow to a crawl (the sun, the moon and the stars stay where they really are). Any key brings it back the same way. `30s`, `1m`, `3m`, `5m`, `10m`, `30m`, `1h` or `never`. Home Settings > *Calm sky after* | `3m` |
| `sky_light` | `true`: lighter animations for a small GPU. The live sky runs at 24 frames a second at most (30 otherwise), and the falling leaves, petals and fireflies at 12. Home Settings > *Lighter animations* | `false` |
| `sky_seasons` | `false` leaves the seasons out of the live sky | `true` |
| `hide_services` | Streaming services to leave out of the picks (`netflix`, `prime`, `disney`…), comma separated | empty |
| `hide_apps` | Apps to leave out of the shelf and All Apps, by id or name (part of it), comma separated | empty |
| `shelf_apps` | The shelf's apps in this order, by id or name (part of it), comma separated | empty |
| `drawer_first` | `true` opens the home screen with the drawer already out | `false` |

Changed something? Run `python3 linux/build.py` (or `linux/install.sh` again) and restart Free My TV.

### The TMDB key

The picks come from [TMDB](https://www.themoviedb.org/). Create a free account, then *Settings* → *API* → create a key
(the "API Read Access Token" or the "API Key" both work). Put it after `tmdb_key=` in `config.properties`, or type it in
*Home Settings* → *TMDB key*. Keep it private: never commit it. Without a key, everything works except the picks.

## How it works

- `web/` is the home screen: plain HTML, CSS and JavaScript on a 1920 × 1080 stage that scales to the screen.
  `web/sky.js` draws the live sky, `web/data.js` fetches the weather and picks, `web/home.js` is the screen.
- `linux/build.py` copies `web/` into `out/linux/` with `config.js` (the settings) and `i18n.js` (the translations).
- `linux/electron/` opens it full screen in Electron: `launcher.js` starts the apps, `cec.js` talks to the TV over
  HDMI-CEC, `preload.js` is all the page may ask of the PC.
- `linux/install.sh` installs it for the session, `linux/padkeys.py` turns the controller into keys for apps that need
  them.
- `tools/check.sh` runs every check; run it before you push.

## Translations

Each language is one file, [`web/i18n/<lang>.json`](web/i18n), keyed by the English text in the code. *Automatic*
follows the system's language, and falls back to English when that is neither. Only English (the code itself) and
Italian ship; Italian is translated by hand and is the reference, and corrections are welcome.

- **Add a language:** `python3 tools/translate.py --new fr`, then fill `web/i18n/fr.json` by hand, or with
  `ANTHROPIC_API_KEY` set, `python3 tools/translate.py --fill --lang fr` (only the strings go to the API). A language
  that needs more plural forms than English and Italian also needs a rule in `web/strings.js`, and one written right
  to left needs the screen mirrored again.
- **After changing text in the code:** `python3 tools/translate.py` lists what each language lacks; `--fill` translates
  only that, `--prune` drops strings the code no longer uses, `--check` validates without writing.

## Privacy

No accounts, no analytics, no tracking. The app talks to TMDB (with a key), Open-Meteo (the forecast, the city search
and the air quality, with the coordinates you set or your time zone's main city). Your settings stay on your PC.

## Credits

- [Free My TV](https://github.com/simbasjungles/free-my-tv) and its contributors (MIT): the home screen's design,
  code and translations this fork keeps. Built with [Claude Code](https://claude.com/claude-code).
- The web home screen first built on what [@danielthejoker18](https://github.com/danielthejoker18) found in
  [FreeMyTvWebOS](https://github.com/danielthejoker18/FreeMyTvWebOS) (MIT).
- The live sky's ridges, cloud washes, drops on the glass and lightning are after
  [Weatherglass TV](https://github.com/faizaldjoo/weatherglass-tv) by Faizal Djulianto (MIT). The stars come from the
  Yale Bright Star Catalogue, 5th revised edition (Hoffleit & Warren, 1991), as the
  [Smithsonian Astrophysical Observatory](http://tdc-www.harvard.edu/catalogs/bsc5.html) distributes it
  (`tools/make_stars.py` writes `web/stars.js`).
- This product uses the TMDB API but is not endorsed or certified by [TMDB](https://www.themoviedb.org/).
- Weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0). Time zones from the tz database (public domain).
- Icons: [Material Symbols](https://fonts.google.com/icons) (Apache 2.0, `web/symbols/LICENSE-material-symbols.txt`).
  Font: [Inter](https://rsms.me/inter/) (SIL OFL 1.1, `web/fonts/OFL.txt`). App logos:
  [Simple Icons](https://simpleicons.org) (CC0).
- Not affiliated with any streaming service. App names and logos belong to their owners.

## License

[MIT](LICENSE).
