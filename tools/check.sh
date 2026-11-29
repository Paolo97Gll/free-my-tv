#!/usr/bin/env bash
# What CI runs on every pull request (.github/workflows/check.yml). Run it before you push: the translations, the
# home screen's build, its tests, and the syntax of every script. Needs Python 3 and Node.
set -euo pipefail
cd "$(dirname "$0")/.."

python3 tools/translate.py --check
node tests/WebPrefsTest.js

# The build lands where your own does (with your city and TMDB key): keep yours and put it back afterwards.
kept=""
if [ -d out/linux ]; then kept="$(mktemp -d)"; cp -R out/linux "$kept/"; fi
trap 'if [ -n "$kept" ]; then rm -rf out/linux; mv "$kept/linux" out/linux; rm -rf "$kept"; fi' EXIT
python3 linux/build.py --generic

for f in web/*.js linux/electron/*.js; do node --check "$f"; done
python3 -m py_compile linux/build.py linux/padkeys.py tools/translate.py tools/make_zones.py tools/make_stars.py
bash -n linux/install.sh

echo "All checks passed."
