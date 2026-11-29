#!/usr/bin/env python3
"""The game controller while an app opened from Free My TV is in front (linux/electron/launcher.js runs it).

    python3 linux/padkeys.py          # a long press of the Home (Guide) button prints "home": the app closes
    python3 linux/padkeys.py --keys   # also types keys for apps that take the keyboard, not a controller (Stremio)

With --keys: the d-pad and the left stick are the arrows, A Enter, B and View/Select Escape, X Space (play and pause),
Y F (full screen). Held, an arrow repeats. The controller isn't taken from anyone (no grab): an app that reads it too
still gets it.

Needs python3-evdev (Debian: apt install python3-evdev), read access to the controller (logged-in users have it) and,
for --keys, write access to /dev/uinput (linux/udev/70-freemytv.rules). Without them it says why and stops: the app
then runs without these, and closes as it always does.
"""
import math
import os
import selectors
import sys
import time

try:
    import evdev
    from evdev import ecodes as e
except ImportError:
    sys.exit('padkeys: python3-evdev is missing (apt install python3-evdev).')

HOLD = 1.0                   # seconds on Home before the app closes
DELAY, REPEAT = 0.4, 0.11    # a held arrow: its first repeat, then each next one
SCAN = 3.0                   # seconds between looks for controllers connected meanwhile
STICK_ON = 0.55              # how far the stick (its distance from the centre, 0 to 1) goes to start an arrow
STICK_OFF = 0.35             # it must fall back below this to let go: a stick resting off-centre never presses
AXIS_BIAS = 1.25             # the other axis must beat the current one by this much to turn a held arrow (diagonals)

BUTTONS = {
    e.BTN_SOUTH: e.KEY_ENTER, e.BTN_EAST: e.KEY_ESC, e.BTN_SELECT: e.KEY_ESC,
    e.BTN_WEST: e.KEY_SPACE, e.BTN_NORTH: e.KEY_F,
    e.BTN_DPAD_UP: e.KEY_UP, e.BTN_DPAD_DOWN: e.KEY_DOWN, e.BTN_DPAD_LEFT: e.KEY_LEFT, e.BTN_DPAD_RIGHT: e.KEY_RIGHT,
}
ARROWS = (e.KEY_UP, e.KEY_DOWN, e.KEY_LEFT, e.KEY_RIGHT)


def stick_arrow(x, y, prev):
    """The arrow key a stick position (each axis -1 to 1) means, given the one it meant a moment ago (or None): a round
    dead zone that opens wider than it closes, and a held arrow keeps its axis until the other clearly wins."""
    if math.hypot(x, y) <= (STICK_OFF if prev else STICK_ON):
        return None
    if prev is None:
        horizontal = abs(x) >= abs(y)
    elif prev in (e.KEY_LEFT, e.KEY_RIGHT):
        horizontal = abs(y) <= abs(x) * AXIS_BIAS
    else:
        horizontal = abs(x) > abs(y) * AXIS_BIAS
    if horizontal:
        return e.KEY_LEFT if x < 0 else e.KEY_RIGHT
    return e.KEY_UP if y < 0 else e.KEY_DOWN


def controllers():
    """Every input device that is a game controller (it has the A button), by path."""
    out = {}
    for path in evdev.list_devices():
        try:
            dev = evdev.InputDevice(path)
        except OSError:
            continue
        if e.BTN_SOUTH in dev.capabilities().get(e.EV_KEY, []):
            out[path] = dev
        else:
            dev.close()
    return out


class Pad:
    """One controller's state: which arrows its d-pad and stick hold, and since when Home is down."""

    def __init__(self, dev):
        self.dev = dev
        self.hat = {e.ABS_HAT0X: 0, e.ABS_HAT0Y: 0}
        self.pos = {e.ABS_X: 0.0, e.ABS_Y: 0.0}   # the stick, each axis -1 to 1 from its own centre
        self.stick = None                          # the arrow key it holds
        self.home_at = None
        self.centre = {}
        for code in (e.ABS_X, e.ABS_Y):
            try:
                info = dev.absinfo(code)
                self.centre[code] = ((info.min + info.max) / 2.0, (info.max - info.min) / 2.0 or 1.0)
            except (OSError, KeyError, AttributeError):
                pass

    def axis(self, code, value):
        if code in self.hat:
            self.hat[code] = (value > 0) - (value < 0)
        elif code in self.centre:
            mid, half = self.centre[code]
            self.pos[code] = max(-1.0, min(1.0, (value - mid) / half))
            self.stick = stick_arrow(self.pos[e.ABS_X], self.pos[e.ABS_Y], self.stick)

    def arrows(self):
        x, y = self.hat[e.ABS_HAT0X], self.hat[e.ABS_HAT0Y]
        held = set()
        if x:
            held.add(e.KEY_LEFT if x < 0 else e.KEY_RIGHT)
        if y:
            held.add(e.KEY_UP if y < 0 else e.KEY_DOWN)
        # The d-pad wins on an axis it holds.
        if self.stick == e.KEY_LEFT or self.stick == e.KEY_RIGHT:
            if not x:
                held.add(self.stick)
        elif self.stick is not None and not y:
            held.add(self.stick)
        return held


class Keys:
    """A virtual keyboard: presses, and arrows that repeat while held."""

    def __init__(self):
        self.ui = evdev.UInput({e.EV_KEY: sorted(set(BUTTONS.values()))}, name='Free My TV controller keys')
        self.next = {}   # held arrow: when it repeats

    def tap(self, key, down):
        self.ui.write(e.EV_KEY, key, 1 if down else 0)
        self.ui.syn()

    def hold(self, held):
        now = time.monotonic()
        for key in list(self.next):
            if key not in held:
                del self.next[key]
                self.tap(key, False)
        for key in held:
            if key not in self.next:
                self.next[key] = now + DELAY
                self.tap(key, True)
            elif now >= self.next[key]:
                self.next[key] = now + REPEAT
                self.ui.write(e.EV_KEY, key, 2)   # the kernel's own "repeat"
                self.ui.syn()


def main():
    keys = None
    if '--keys' in sys.argv[1:]:
        try:
            keys = Keys()
        except (OSError, evdev.UInputError) as err:
            print('padkeys: no keys for this app, /dev/uinput: %s' % err, file=sys.stderr)
    pads, sel = {}, selectors.DefaultSelector()
    pressed = set()   # buttons (as keys) down on any controller
    last_scan = 0.0
    while True:
        now = time.monotonic()
        if now - last_scan >= SCAN:
            last_scan = now
            for path, dev in controllers().items():
                if path in pads:
                    dev.close()
                    continue
                pads[path] = Pad(dev)
                sel.register(dev, selectors.EVENT_READ, path)
        for sk, _ in sel.select(timeout=0.05):
            pad = pads.get(sk.data)
            try:
                events = list(pad.dev.read())
            except OSError:   # unplugged
                sel.unregister(pad.dev)
                del pads[sk.data]
                continue
            for ev in events:
                if ev.type == e.EV_KEY and ev.code == e.BTN_MODE:
                    pad.home_at = time.monotonic() if ev.value else None
                elif ev.type == e.EV_KEY and ev.code in BUTTONS and keys and ev.value in (0, 1):
                    key = BUTTONS[ev.code]
                    if key in ARROWS:
                        (pressed.add if ev.value else pressed.discard)(key)
                    else:
                        keys.tap(key, ev.value == 1)
                elif ev.type == e.EV_ABS:
                    pad.axis(ev.code, ev.value)
        for pad in pads.values():
            if pad.home_at is not None and time.monotonic() - pad.home_at >= HOLD:
                pad.home_at = None
                print('home', flush=True)
        if keys:
            held = set(pressed)
            for pad in pads.values():
                held |= pad.arrows()
            keys.hold(held)


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
    except BrokenPipeError:   # Free My TV went first
        os._exit(0)
