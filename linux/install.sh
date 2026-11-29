#!/usr/bin/env bash
# Sets Free My TV up as the home screen of this PC (Debian 12+ and Ubuntu with GNOME; others with the same packages):
#
#   linux/install.sh                    # packages, the controller's and CEC's system settings, the app, start with the session
#   linux/install.sh --remove           # only stops it starting with the session (everything else stays)
#   linux/install.sh --uninstall        # undoes all of the install: back to how the PC was before it
#   linux/install.sh --uninstall --purge   # ...and Free My TV's own data too (Home Settings, the TMDB key, apps.json)
#   add --yes to answer the questions with yes
#
# It needs Node.js 22.12 or newer with npm (Electron 45 asks for it; Debian 13's own is 20): install it first, from
# NodeSource for instance. It asks for sudo for the system part: the packages (v4l-utils for cec-ctl, python3-evdev
# for padkeys.py), the udev rules (linux/udev: also the TV remote's OK, Return, digits, Channel), uinput loaded at
# boot, and CEC over DisplayPort kept while the TV sleeps. The app itself runs from this folder: build again
# (python3 linux/build.py) after changing config.properties or pulling a new version.
#
# Everything it changes is written down in ~/.local/state/freemytv/install.log as it happens: the packages that weren't
# there before (only those go again), the files it made, a copy of any file it replaced, and the kernel setting it
# changed with its old value. --uninstall reads that and undoes each one. Running the install again adds to it.
# What it can't undo: packages apt upgraded to install the new ones stay at their new version.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
AUTOSTART="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/freemytv.desktop"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/freemytv"
LOG="$STATE/install.log"
BACKUP="$STATE/backup"
PACKAGES="v4l-utils python3-evdev"

# Whether what a package is there for already works, wherever it came from (another repository, pip, a build of
# one's own): then apt isn't asked for it. v4l-utils is there for cec-ctl, python3-evdev for Python's evdev module.
provided() {
  case "$1" in
    v4l-utils) command -v cec-ctl >/dev/null ;;
    python3-evdev) python3 -c 'import evdev' >/dev/null 2>&1 ;;
    *) is_installed "$1" ;;
  esac
}
CEC_PARAM=/sys/module/drm_display_helper/parameters/drm_dp_cec_unregister_delay
# Electron keeps the page's data (localStorage: Home Settings, the TMDB key) under the app's name.
APP_DATA="${XDG_CONFIG_HOME:-$HOME/.config}/Free My TV"
USER_APPS="${XDG_CONFIG_HOME:-$HOME/.config}/freemytv"

mode=install yes=false purge=false
for arg in "$@"; do
  case "$arg" in
    --remove) mode=remove ;;
    --uninstall) mode=uninstall ;;
    --purge) purge=true ;;
    --yes|-y) yes=true ;;
    *) echo "Usage: linux/install.sh [--remove | --uninstall [--purge]] [--yes]" >&2; exit 2 ;;
  esac
done
if $purge && [ "$mode" != uninstall ]; then echo "--purge goes with --uninstall." >&2; exit 2; fi

# MARK: - The record

logged() { [ -f "$LOG" ] && grep -qxF -- "$1" "$LOG"; }
note() { make_state; logged "$1" || printf '%s\n' "$1" >> "$LOG"; }
entries() { [ -f "$LOG" ] && sed -n "s/^$1 //p" "$LOG" || true; }   # the rest of each line that starts with $1
backup_of() { printf '%s/%s' "$BACKUP" "$(printf '%s' "$1" | sed 's#/#%#g')"; }
as_for() { case "$1" in "$HOME"/*) ;; *) printf sudo ;; esac; }   # files outside the home folder need sudo

# The folders that aren't there yet on the way to $1, the outermost first.
missing_dirs() { local d="$1"; while [ ! -d "$d" ]; do printf '%s\n' "$d"; d="$(dirname "$d")"; done | sed '1!G;h;$!d'; }

# A folder, and its parents, made and written down where they weren't there: the uninstall takes them away if empty.
make_dir() {
  local d as
  as="$(as_for "$1")"
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    $as mkdir "$d"
    note "dir $d"
  done <<< "$(missing_dirs "$1")"
}

# The record's own folder (~/.local/state/freemytv): the folders made for it are written in it once it exists.
make_state() {
  [ -d "$STATE" ] && return 0
  local made
  made="$(missing_dirs "$STATE")"
  mkdir -p "$STATE"
  [ -z "$made" ] || printf '%s\n' "$made" | sed 's/^/dir /' >> "$LOG"
}

confirm() {
  $yes && return 0
  local answer
  read -r -p "$1 [y/N] " answer < /dev/tty || return 1
  case "$answer" in y|Y|yes|Yes|s|S|si|Si|sì) return 0 ;; *) return 1 ;; esac
}

# Installs a file where it goes. The first time: a copy of what was there (if anything) and a note that it's ours.
put() {
  local src="$1" dest="$2" as
  as="$(as_for "$dest")"
  if ! logged "file $dest"; then
    if [ -e "$dest" ]; then
      make_state
      mkdir -p "$BACKUP"
      # As it was: its owner, permissions and date (cp -p), so the uninstall puts back the very same file.
      $as cp -p "$dest" "$(backup_of "$dest")"
      note "backup $dest"
    fi
    note "file $dest"
  fi
  make_dir "$(dirname "$dest")"
  $as install -m 644 "$src" "$dest"
}

# dpkg's state of a package, in its two letters: "ii" installed; a second letter n (not installed) or c (only its
# configuration left behind) means it isn't there; any other (U unpacked, F half-configured...) is an install that
# stopped halfway, whose files are on the disk all the same.
state() { dpkg-query -W -f='${db:Status-Abbrev}' "$1" 2>/dev/null | cut -c1-2; }
is_installed() { [ "$(state "$1")" = ii ]; }
is_present() { case "$(state "$1")" in ?n|?c|'') return 1 ;; *) return 0 ;; esac; }
installed_packages() { dpkg-query -W -f='${db:Status-Abbrev} ${binary:Package}\n' 2>/dev/null | awk 'substr($1, 2, 1) !~ /[nc]/ {print $2}' | sort; }

# Package names as apt takes them: libc6:amd64 is libc6 on an amd64 PC (dpkg writes the one, apt the other).
plain() { sed "s/:$(dpkg --print-architecture 2>/dev/null || echo none)\$//"; }

# Packages in the record that aren't on the PC come out of it again: those planned by an install that failed or was
# stopped, or by one that was killed outright before it could do this itself (the next run does it, at its start).
PLANNED=""
forget_missing() {
  local p rest
  [ -f "$LOG" ] || return 0
  for p in "$@"; do
    is_present "$p" && continue
    rest="$(mktemp)"
    grep -vxF -- "package $p" "$LOG" > "$rest" || true
    mv "$rest" "$LOG"
  done
}

# MARK: - Install

# Not named install: that would shadow the install command the functions here use.

do_install() {
  # Node.js first, before anything changes: Electron 45 needs 22.12 or newer, and npm with it. Not from apt: Debian's
  # is too old, and its npm package would pull its own nodejs over one installed from NodeSource.
  local node_v
  node_v="$(node --version 2>/dev/null | sed 's/^v//')"
  if [ -z "$node_v" ] || ! command -v npm >/dev/null || [ "$(printf '%s\n' 22.12.0 "$node_v" | sort -V | head -1)" != 22.12.0 ]; then
    echo "Free My TV needs Node.js 22.12 or newer, with npm (found: ${node_v:-none}). Nothing was changed." >&2
    echo "Install it first, from NodeSource for instance (https://github.com/nodesource/distributions), then run this again." >&2
    exit 1
  fi
  echo "== Node.js $node_v"

  local tmp
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN

  echo "== Packages"
  local need="" p
  forget_missing $(entries package)
  for p in $PACKAGES; do provided "$p" || need="$need $p"; done
  if [ -n "$need" ]; then
    installed_packages > "$tmp/before"
    # What apt is about to add (their dependencies too), written down before it starts: an install that fails or is
    # stopped halfway still leaves a record of what went in. Only new packages ("Inst x (...)"), not the upgrades of
    # ones already there ("Inst x [old] (...)"). Without what they only recommend.
    PLANNED=""
    for p in $(LC_ALL=C apt-get -s install --no-install-recommends $need | awk '$1 == "Inst" && $3 !~ /^\[/ {print $2}' | plain); do
      logged "package $p" || { note "package $p"; PLANNED="$PLANNED $p"; }
    done
    trap 'forget_missing $PLANNED; exit 130' INT TERM
    if ! sudo apt-get install -y --no-install-recommends $need; then
      forget_missing $PLANNED
      echo "apt couldn't install$need: nothing else was changed, and what it did install is in $LOG." >&2
      exit 1
    fi
    trap - INT TERM
    # And whatever apt added beyond its plan (a trigger, a package another one asked for at the last moment).
    installed_packages > "$tmp/after"
    for p in $(comm -13 "$tmp/before" "$tmp/after" | plain); do note "package $p"; done
  else
    echo "Already there."
  fi

  echo "== System settings"
  put linux/udev/70-freemytv.rules /etc/udev/rules.d/70-freemytv.rules
  put linux/udev/90-freemytv-cec.rules /etc/udev/rules.d/90-freemytv-cec.rules
  echo uinput > "$tmp/uinput.conf"
  put "$tmp/uinput.conf" /etc/modules-load.d/freemytv.conf
  if ! lsmod 2>/dev/null | grep -q '^uinput ' && [ ! -d /sys/module/uinput ]; then
    sudo modprobe uinput 2>/dev/null && note "module uinput" || true
  fi
  # CEC through a DisplayPort adapter: its /dev/cecN goes ~1 s after the TV's hotplug drops (the TV on standby), and
  # the remote with it. 1000 or more keeps it (the kernel's drm_dp_cec.c). Set now, and at every boot.
  echo "options drm_display_helper drm_dp_cec_unregister_delay=1000" > "$tmp/cec.conf"
  put "$tmp/cec.conf" /etc/modprobe.d/freemytv-cec.conf
  if [ -e "$CEC_PARAM" ]; then
    local old
    old="$(sudo cat "$CEC_PARAM" 2>/dev/null || true)"   # readable by root only
    [ -n "$(entries param)" ] || [ -z "$old" ] || note "param $CEC_PARAM $old"
    echo 1000 | sudo tee "$CEC_PARAM" >/dev/null || true
  fi
  if command -v update-initramfs >/dev/null; then sudo update-initramfs -u >/dev/null && note "initramfs" || true; fi
  if command -v udevadm >/dev/null; then sudo udevadm control --reload-rules; sudo udevadm trigger; fi

  echo "== The app"
  python3 linux/build.py
  (cd linux/electron && { npm ci --no-audit --no-fund 2>/dev/null || npm install --no-audit --no-fund; })

  local exec_line="\"$ROOT/linux/electron/node_modules/.bin/electron\" \"$ROOT/linux/electron\""
  sed -e "s#@EXEC@#$exec_line#" -e "s#@ICON@#$ROOT/linux/icon.png#" linux/freemytv.desktop > "$tmp/freemytv.desktop"
  put "$tmp/freemytv.desktop" "$AUTOSTART"
  put "$tmp/freemytv.desktop" "$APPS_DIR/freemytv.desktop"

  echo
  echo "Done. Free My TV starts with your session from now on (or now: Free My TV in the app list)."
  echo "What changed is in $LOG; linux/install.sh --uninstall undoes it."
  if ls /dev/cec* >/dev/null 2>&1; then
    echo "CEC: $(ls /dev/cec* | tr '\n' ' ')(the TV remote's OK, Return and digits work from the next login)"
  else
    echo "CEC: no /dev/cec device: the TV remote needs a CEC-capable adapter (see the README)."
  fi
}

# MARK: - Uninstall

# Installs made before the record existed: these files have names only Free My TV uses.
LEGACY_FILES="/etc/udev/rules.d/70-freemytv.rules /etc/modules-load.d/freemytv.conf /etc/modprobe.d/freemytv-cec.conf"

do_uninstall() {
  local files packages=() keep=() p f
  forget_missing $(entries package)
  if [ -f "$LOG" ]; then
    files="$(entries file)"
  else
    echo "No install record ($LOG): an install from before it existed."
    echo "Its files go; the packages stay, since there's no telling which ones it added."
    files="$(printf '%s\n' $LEGACY_FILES "$AUTOSTART" "$APPS_DIR/freemytv.desktop")"
  fi
  for p in $(entries package); do is_present "$p" && packages+=("$p"); done

  # The packages: only when removing them takes nothing else away (nothing installed since depends on them).
  if [ ${#packages[@]} -gt 0 ]; then
    local extra
    # Compared without the architecture (dpkg names libc6:amd64 where apt says libc6).
    extra="$(LC_ALL=C apt-get -s purge "${packages[@]}" 2>/dev/null | awk '$1 == "Purg" || $1 == "Remv" {print $2}' \
      | sed 's/:.*//' | sort -u | comm -23 - <(printf '%s\n' "${packages[@]}" | sed 's/:.*//' | sort -u) || true)"
    if [ -n "$extra" ]; then
      echo "The packages Free My TV installed stay: removing them would also remove $(echo $extra), installed since."
      keep=("${packages[@]}")
      packages=()
    fi
  fi

  echo "This undoes the Free My TV install:"
  echo "  - start-up entry and app list entry, udev rules (with the TV remote's keys), uinput at boot, the CEC setting"
  [ ${#packages[@]} -gt 0 ] && echo "  - the packages it installed (${#packages[@]}): ${packages[*]}"
  echo "  - the built app (out/linux) and its downloads (linux/electron/node_modules)"
  $purge && echo "  - Free My TV's data: Home Settings, the TMDB key, ~/.config/freemytv (apps.json)"
  confirm "Go ahead?" || { echo "Nothing changed."; exit 1; }

  local etc_udev=false initramfs=false
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    local as
    as="$(as_for "$f")"
    case "$f" in /etc/udev/*) etc_udev=true ;; /etc/modprobe.d/*|/etc/modules-load.d/*) initramfs=true ;; esac
    if logged "backup $f" && [ -f "$(backup_of "$f")" ]; then
      $as cp -p "$(backup_of "$f")" "$f"
      echo "Put back: $f"
    elif [ -e "$f" ]; then
      $as rm -f "$f"
      echo "Removed: $f"
    fi
  done <<< "$files"

  # The kernel's CEC setting as it was (from the next boot it's the default anyway, with our file gone).
  local line
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    local path="${line% *}" value="${line##* }"
    if [ -e "$path" ]; then echo "$value" | sudo tee "$path" >/dev/null || true; fi
  done <<< "$(entries param)"
  logged "module uinput" && { sudo modprobe -r uinput 2>/dev/null || true; }
  if { logged initramfs || $initramfs; } && command -v update-initramfs >/dev/null; then sudo update-initramfs -u >/dev/null || true; fi
  if $etc_udev && command -v udevadm >/dev/null; then sudo udevadm control --reload-rules; sudo udevadm trigger; fi

  if [ ${#packages[@]} -gt 0 ]; then
    # An install stopped halfway leaves dpkg unfinished, and apt then refuses to do anything: dpkg finishes it first.
    [ -z "$(dpkg --audit 2>/dev/null)" ] || sudo dpkg --configure -a
    sudo apt-get purge -y "${packages[@]}"
  fi

  rm -rf "$ROOT/out/linux" "$ROOT/linux/electron/node_modules"
  rmdir "$ROOT/out" 2>/dev/null || true   # only when no other build is there
  if $purge; then
    rm -rf "$APP_DATA" "$USER_APPS"
  fi

  local dirs d
  dirs="$(entries dir)"
  if [ ${#keep[@]} -gt 0 ]; then
    # Kept for next time: the packages are still ours to take away once nothing else needs them.
    local rest
    rest="$(mktemp)"
    { printf 'package %s\n' "${keep[@]}"; [ -z "$dirs" ] || printf '%s\n' "$dirs" | sed 's/^/dir /'; } > "$rest"
    rm -rf "$STATE"
    mkdir -p "$STATE"
    mv "$rest" "$LOG"
  else
    rm -rf "$STATE"
  fi
  # The folders the install made, the innermost first, where nothing else has gone in since.
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    $(as_for "$d") rmdir "$d" 2>/dev/null || true
  done <<< "$(printf '%s\n' "$dirs" | sed '1!G;h;$!d')"
  echo
  echo "Free My TV is uninstalled.$($purge || echo ' Its data stays in ~/.config ("Free My TV", freemytv): --uninstall --purge takes it too.')"
}

case "$mode" in
  install) do_install ;;
  remove)
    rm -f "$AUTOSTART" "$APPS_DIR/freemytv.desktop"
    echo "Free My TV no longer starts with the session (linux/install.sh --uninstall undoes the rest)."
    ;;
  uninstall) do_uninstall ;;
esac
