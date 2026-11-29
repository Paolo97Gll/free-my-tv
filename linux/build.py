#!/usr/bin/env python3
"""Builds the home screen into out/linux/, which linux/electron opens.

    python3 linux/build.py            # with config.properties (created from config.example.properties the first time)
    python3 linux/build.py --config other.properties
    python3 linux/build.py --generic  # without config.properties: the PC's time zone picks the city (releases)

It copies web/ and adds what the page reads first: config.js (the settings) and i18n.js (the catalogues of web/i18n).
Then `npm start` in linux/electron opens it (linux/install.sh does all of it, and starts it with the session).
"""
import json
import os
import re
import shutil
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, 'web')
OUT = os.path.join(ROOT, 'out', 'linux')
SKIP = {'i18n'}   # packed into i18n.js instead

GENERIC = {'tmdbKey': '', 'tmdbRegion': '', 'latitude': '', 'longitude': '', 'city': '', 'language': 'auto',
           'temperature': 'auto', 'theme': 'auto', 'hideAnimation': False,
           'hideApps': [], 'hideServices': [], 'shelfApps': [], 'drawerFirst': False, 'clockFormat': 'auto', 'background': 'ink', 'skyMotion': True, 'skySeasons': True,
           'skyQuality': 'normal', 'skyLight': False,
           'skyIdle': 180}


def config_from_args(args):
    """The settings for these command-line arguments (--generic, --config PATH or config.properties)."""
    if '--generic' in args:
        return dict(GENERIC)
    path = os.path.join(ROOT, 'config.properties')
    if '--config' in args:
        path = os.path.abspath(args[args.index('--config') + 1])
    return read_config(path)


def read_config(path):
    if not os.path.exists(path):
        shutil.copy(os.path.join(ROOT, 'config.example.properties'), path)
        print('Created config.properties: add your TMDB key and your city there (optional), then build again.')
    values = {}
    try:
        with open(path, encoding='utf-8-sig') as f:
            lines = f.readlines()
    except UnicodeDecodeError:
        sys.exit('config.properties is saved as UTF-16. Save it as UTF-8 and build again.')
    for line in lines:
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        values[key.strip()] = value.strip().strip('"')

    def number(key, default):
        v = values.get(key, '') or default
        if not re.match(r'^-?\d+(\.\d+)?$', v):
            sys.exit('config.properties: %s must be a number (got "%s")' % (key, v))
        return v

    def flag(key, default):
        v = values.get(key, '').strip().lower()
        return default if not v else v == 'true'

    def items(key):
        return [s.strip() for s in values.get(key, '').split(',') if s.strip()]

    clock = values.get('clock_format', '').strip()
    quality = values.get('sky_quality', '').strip().lower()
    return {
        'tmdbKey': values.get('tmdb_key', ''),
        'tmdbRegion': values.get('tmdb_region', 'US') or 'US',
        'latitude': number('latitude', '40.7128'),
        'longitude': number('longitude', '-74.0060'),
        'city': values.get('city', ''),
        'language': values.get('language', 'auto') or 'auto',
        'temperature': values.get('temperature', 'auto') or 'auto',
        'theme': values.get('theme', 'auto') or 'auto',
        # Behind the home screen: ink (the mountains) or picks (the focused pick's photo).
        'background': 'picks' if values.get('background', '').strip().lower() == 'picks' else 'ink',
        'skyMotion': flag('sky_motion', True),
        'skySeasons': flag('sky_seasons', True),
        'skyLight': flag('sky_light', False),
        'skyIdle': idle_seconds(values.get('sky_idle', '')),
        # How sharp the live sky is drawn: low (960 px wide), normal (1280) or high (1920), then scaled to the screen.
        'skyQuality': quality if quality in ('low', 'normal', 'high') else 'normal',
        'hideAnimation': flag('hide_animation', False),
        'hideApps': items('hide_apps'),
        'hideServices': [s.lower() for s in items('hide_services')],
        'shelfApps': items('shelf_apps'),
        'drawerFirst': flag('drawer_first', False),
        # 24 or 12 forces the clock; auto follows the language's catalogue.
        'clockFormat': clock if clock in ('24', '12') else 'auto',
    }


IDLE = {'30s': 30, '1m': 60, '3m': 180, '5m': 300, '10m': 600, '30m': 1800, '1h': 3600, 'never': 0}


def idle_seconds(value):
    """sky_idle (30s, 1m, 3m, 5m, 10m, 30m, 1h or never) in seconds; 3 minutes when empty."""
    v = value.strip().lower()
    if not v:
        return 180
    if v not in IDLE:
        sys.exit('config.properties: sky_idle must be one of %s (got "%s")' % (', '.join(IDLE), value))
    return IDLE[v]


def catalogues():
    """Every catalogue in web/i18n: {lang: {key: text}}."""
    folder = os.path.join(WEB, 'i18n')
    out = {}
    for name in sorted(os.listdir(folder)):
        if name.endswith('.json'):
            with open(os.path.join(folder, name), encoding='utf-8') as f:
                out[name[:-5]] = json.load(f)
    return out


def build(config, out_dir=OUT):
    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    shutil.copytree(WEB, out_dir, ignore=lambda d, names: SKIP if os.path.samefile(d, WEB) else set())
    with open(os.path.join(out_dir, 'config.js'), 'w', encoding='utf-8') as f:
        f.write('/* Generated by linux/build.py. */\nwindow.CONFIG = %s;\n' % json.dumps(config, ensure_ascii=False))
    with open(os.path.join(out_dir, 'i18n.js'), 'w', encoding='utf-8') as f:
        f.write('/* Generated by linux/build.py from web/i18n. */\nwindow.I18N_CATALOGUES = %s;\n'
                % json.dumps(catalogues(), ensure_ascii=False, separators=(',', ':')))
    print('Built out/linux (start it: cd linux/electron && npm install && npm start)')
    if not config['tmdbKey']:
        print('No TMDB key built in: the picks come once one is typed in Home Settings > TMDB key.')


if __name__ == '__main__':
    build(config_from_args(sys.argv[1:]))
