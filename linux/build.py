#!/usr/bin/env python3
"""Builds Free My TV for a Linux PC on the TV: the web home screen in out/linux/, which linux/electron opens.

    python3 linux/build.py            # → out/linux/
    python3 linux/build.py --config other.properties
    python3 linux/build.py --generic  # without config.properties: the PC's time zone picks the city (releases)

The same home screen as on LG and Samsung (web/), with the settings from config.properties. Then
`npm start` in linux/electron opens it (linux/install.sh does all of it, and starts it with the session).
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import webapp  # noqa: E402

OUT = os.path.join(ROOT, 'out', 'linux')


def build(config):
    webapp.preview(webapp.files(config, 'linux/build.py'), OUT)
    print('Built out/linux (start it: cd linux/electron && npm install && npm start)')
    if not config['tmdbKey']:
        print('No TMDB key built in: the picks come once one is typed in Home Settings > TMDB key.')


if __name__ == '__main__':
    build(webapp.config_from_args(sys.argv[1:]))
