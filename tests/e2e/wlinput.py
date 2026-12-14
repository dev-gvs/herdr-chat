"""Real keys and pointer for the e2e run's own headless KWin on Linux, through
org_kde_kwin_fake_input, with no dependencies. keys.py and click.py use it
there. XDG_RUNTIME_DIR and WAYLAND_DISPLAY name the run's KWin (lib.sh),
which runs with KWIN_WAYLAND_NO_PERMISSION_CHECKS=1; nothing here can reach
the person's desktop, whose socket is in another runtime dir."""
import os
import socket
import struct
import sys
import time

REQ_AUTH, REQ_BUTTON, REQ_AXIS, REQ_MOVE, REQ_KEY = 0, 2, 3, 9, 10
LEFT = 0x110

# macOS virtual keycodes (what keys.py's specs are written in) to evdev codes.
MAC_TO_EVDEV = {
    0: 30, 1: 31, 2: 32, 3: 33, 4: 35, 5: 34, 6: 44, 7: 45, 8: 46, 9: 47, 11: 48, 12: 16, 13: 17, 14: 18, 15: 19,
    16: 21, 17: 20, 18: 2, 19: 3, 20: 4, 21: 5, 22: 7, 23: 6, 24: 13, 25: 10, 26: 8, 27: 12, 28: 9, 29: 11,
    30: 27, 31: 24, 32: 22, 33: 26, 34: 23, 35: 25, 36: 28, 37: 38, 38: 36, 39: 40, 40: 37, 41: 39, 42: 43,
    43: 51, 44: 53, 45: 49, 46: 50, 47: 52, 48: 15, 49: 57, 50: 41, 51: 14, 53: 1, 55: 125, 56: 42, 57: 58,
    58: 56, 59: 29, 60: 54, 61: 100, 62: 97, 115: 102, 116: 104, 117: 111, 119: 107, 121: 109,
    123: 105, 124: 106, 125: 108, 126: 103,
    122: 59, 120: 60, 99: 61, 118: 62, 96: 63, 97: 64, 98: 65, 100: 66, 101: 67, 109: 68, 103: 87, 111: 88,
}
# GPUI's "cmd" is the Super key on Linux.
MODS = {"cmd": 125, "shift": 42, "ctrl": 29, "alt": 56}


def _pad(b):
    return b + b"\0" * ((4 - len(b) % 4) % 4)


def _wl_str(s):
    b = s.encode() + b"\0"
    return struct.pack("<I", len(b)) + _pad(b)


class FakeInput:
    def __init__(self):
        path = os.path.join(os.environ["XDG_RUNTIME_DIR"], os.environ["WAYLAND_DISPLAY"])
        self.s = socket.socket(socket.AF_UNIX)
        self.s.connect(path)
        self.next = 2
        self.buf = b""
        registry = self._new()
        self._req(1, 1, struct.pack("<I", registry))
        cb = self._new()
        self._req(1, 0, struct.pack("<I", cb))
        self.fake = None
        for obj, op, data in self._events(0.5):
            if obj == registry and op == 0 and self.fake is None:
                name, n = struct.unpack("<II", data[:8])
                iface = data[8:8 + n - 1].decode()
                ver = struct.unpack("<I", data[8 + ((n + 3) & ~3):][:4])[0]
                if iface == "org_kde_kwin_fake_input":
                    self.fake = self._new()
                    self._req(registry, 0, struct.pack("<I", name) + _wl_str(iface) + struct.pack("<II", min(ver, 4), self.fake))
            elif obj == cb and op == 0:
                break
        if self.fake is None:
            sys.exit("no org_kde_kwin_fake_input (is this the run's KWin?)")
        self._req(self.fake, REQ_AUTH, _wl_str("herdr-chat e2e") + _wl_str("test"))
        self._sync(0.5)
        warmup = float(os.environ.get("E2E_WL_WARMUP_MS", "30")) / 1000.0
        if warmup > 0:
            time.sleep(warmup)

    def _req(self, obj, op, payload=b""):
        self.s.sendall(struct.pack("<II", obj, ((8 + len(payload)) << 16) | op) + payload)

    def _new(self):
        self.next += 1
        return self.next - 1

    def _sync(self, timeout=0.5):
        cb = self._new()
        self._req(1, 0, struct.pack("<I", cb))
        for obj, op, _ in self._events(timeout):
            if obj == cb and op == 0:
                return

    def _events(self, timeout):
        self.s.settimeout(timeout)
        try:
            while True:
                chunk = self.s.recv(65536)
                if not chunk:
                    return
                self.buf += chunk
                while len(self.buf) >= 8:
                    obj, so = struct.unpack("<II", self.buf[:8])
                    size = so >> 16
                    if len(self.buf) < size:
                        break
                    yield obj, so & 0xffff, self.buf[8:size]
                    self.buf = self.buf[size:]
        except socket.timeout:
            return

    def key(self, code, down):
        self._req(self.fake, REQ_KEY, struct.pack("<II", code, 1 if down else 0))

    def move(self, x, y):
        self._req(self.fake, REQ_MOVE, struct.pack("<ii", int(x * 256), int(y * 256)))

    def button(self, code, down):
        self._req(self.fake, REQ_BUTTON, struct.pack("<II", code, 1 if down else 0))

    def axis(self, axis, value):
        self._req(self.fake, REQ_AXIS, struct.pack("<Ii", axis, int(value * 256)))

    def close(self):
        # A sync round trip, so every request is handled before the socket closes.
        self._sync(0.5)
        self.s.close()


def press_specs(specs):
    """keys.py's specs, already reduced to `<mac keycode>:<mods>`, as real key presses."""
    default_hold = float(os.environ.get("E2E_KEY_HOLD_MS", "4"))
    gap_s = float(os.environ.get("E2E_KEY_GAP_MS", "4")) / 1000.0
    mod_gap_s = float(os.environ.get("E2E_MOD_GAP_MS", "4")) / 1000.0
    wl = FakeInput()
    for spec in specs:
        code, _, mods = spec.partition(":")
        key = MAC_TO_EVDEV.get(int(code))
        if key is None:
            sys.exit(f"no evdev code for macOS keycode {code}")
        tokens = list(filter(None, mods.split(",")))
        # `hold=<ms>`: the key stays down that long, so the client's key repeat runs.
        hold = next((int(m[5:]) for m in tokens if m.startswith("hold=")), default_hold)
        held = [MODS[m] for m in tokens if not m.startswith("hold=") and MODS[m] != key]
        for m in held:
            wl.key(m, True)
            if mod_gap_s > 0:
                time.sleep(mod_gap_s)
        wl.key(key, True)
        if hold > 0:
            time.sleep(hold / 1000.0)
        wl.key(key, False)
        for m in reversed(held):
            if mod_gap_s > 0:
                time.sleep(mod_gap_s)
            wl.key(m, False)
        if gap_s > 0:
            time.sleep(gap_s)
    wl.close()


def pointer(x, y, action=None, dy=0):
    """click.py on Linux: X, Y are screen points, which in the run's KWin are
    the maximized window's own (its top-left is 0,0)."""
    wl = FakeInput()
    wl.move(x, y)
    wl._sync()
    time.sleep(0.008)
    if action == "wheel":
        # macOS scroll units: positive DY moves the content down; Wayland's positive axis scrolls down the page.
        wl.axis(0, -dy)
    elif action != "move":
        wl.button(LEFT, True)
        time.sleep(0.015)
        wl.button(LEFT, False)
    wl.close()


def drag(x1, y1, x2, y2, steps=12):
    """A press at X1,Y1, moved to X2,Y2 in STEPS, released there: a text selection."""
    wl = FakeInput()
    wl.move(x1, y1)
    wl._sync()
    time.sleep(0.015)
    wl.button(LEFT, True)
    time.sleep(0.015)
    for i in range(1, steps + 1):
        wl.move(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps)
        time.sleep(0.008)
    time.sleep(0.015)
    wl.button(LEFT, False)
    wl.close()
