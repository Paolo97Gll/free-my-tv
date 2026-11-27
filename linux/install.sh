#!/usr/bin/env bash
# Sets Free My TV up as the home screen of this PC (Debian 12+ and Ubuntu with GNOME; others with the same packages):
#
#   linux/install.sh             # packages, the controller's and CEC's system settings, the app, start with the session
#   linux/install.sh --remove    # takes this user's start-up entry away (the system settings stay; see the README)
#
# It asks for sudo for the system part: the packages (v4l-utils for cec-ctl, python3-evdev for padkeys.py), the udev
# rule (linux/udev), uinput loaded at boot, and CEC over DisplayPort kept while the TV sleeps. The app itself runs from
# this folder: build again (python3 linux/build.py) after changing config.properties or pulling a new version.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
AUTOSTART="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/freemytv.desktop"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"

if [ "${1:-}" = --remove ]; then
  rm -f "$AUTOSTART" "$APPS_DIR/freemytv.desktop"
  echo "Free My TV no longer starts with the session."
  exit 0
fi

echo "== Packages"
need=""
for p in v4l-utils python3-evdev nodejs npm; do
  dpkg -s "$p" >/dev/null 2>&1 || need="$need $p"
done
if [ -n "$need" ]; then sudo apt-get install -y $need; else echo "Already there."; fi

echo "== System settings"
sudo install -m 644 linux/udev/70-freemytv.rules /etc/udev/rules.d/70-freemytv.rules
echo uinput | sudo tee /etc/modules-load.d/freemytv.conf >/dev/null
sudo modprobe uinput || true
# CEC through a DisplayPort adapter: its /dev/cecN goes ~1 s after the TV's hotplug drops (the TV on standby), and the
# remote with it. 1000 or more keeps it (the kernel's drm_dp_cec.c). Set now, and at every boot.
echo "options drm_display_helper drm_dp_cec_unregister_delay=1000" | sudo tee /etc/modprobe.d/freemytv-cec.conf >/dev/null
param=/sys/module/drm_display_helper/parameters/drm_dp_cec_unregister_delay
if [ -e "$param" ]; then echo 1000 | sudo tee "$param" >/dev/null || true; fi
command -v update-initramfs >/dev/null && sudo update-initramfs -u >/dev/null || true
sudo udevadm control --reload-rules
sudo udevadm trigger

echo "== The app"
python3 linux/build.py
(cd linux/electron && npm ci --no-audit --no-fund 2>/dev/null || npm install --no-audit --no-fund)

mkdir -p "$(dirname "$AUTOSTART")" "$APPS_DIR"
exec_line="\"$ROOT/linux/electron/node_modules/.bin/electron\" \"$ROOT/linux/electron\""
sed -e "s#@EXEC@#$exec_line#" -e "s#@ICON@#$ROOT/tizen/icon.png#" linux/freemytv.desktop > "$AUTOSTART"
cp "$AUTOSTART" "$APPS_DIR/freemytv.desktop"

echo
echo "Done. Free My TV starts with your session from now on (or now: Free My TV in the app list)."
echo "CEC: $(ls /dev/cec* 2>/dev/null | tr '\n' ' ' || true)$(ls /dev/cec* >/dev/null 2>&1 || echo 'no /dev/cec device: the TV remote needs a CEC-capable adapter (see the README)')"
