"""Persistent per-run helper for e2e flows (started as a bash coproc in lib.sh).

Eliminates per-call python3 startup (~25ms), KWin FakeInput reconnect+warmup (~35ms),
and herdr-app CLI binary startup (~15ms) by keeping one Python process + one Wayland
FakeInput socket alive for the duration of the run.

Line protocol (tab-separated request -> `OK <nlines>\\n<lines...>` or `ERR <msg>\\n`):
  ping
  dbg <chat> <expr>
  reg <chat> <key>
  keys <spec1> [<spec2> ...]
  pointer <x> <y> <action> <dy>
  drag <x1> <y1> <x2> <y2>
  app_do <command> [<arg> ...]
  app_status
  app_ls
"""
import json
import os
import socket
import sys
import time

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import keys as keys_mod
import wlinput


def parse_do_args(rest):
    if not rest:
        return None
    if len(rest) == 1 and rest[0].lstrip().startswith("{"):
        return json.loads(rest[0])
    out = {}
    i = 0
    while i < len(rest):
        flag = rest[i]
        if not flag.startswith("--") or i + 1 >= len(rest):
            raise ValueError(f"bad flag {flag!r}")
        key = flag[2:]
        raw = rest[i + 1]
        i += 2
        try:
            v = json.loads(raw)
            if isinstance(v, str):
                v = raw
        except Exception:
            v = raw
        out[key] = v
    return out


class Helper:
    def __init__(self, app_home: str, state_dir: str, use_kwin: bool):
        self.app_home = app_home
        self.state_dir = state_dir
        self.use_kwin = use_kwin
        self.wl = None

    def _wl(self):
        if self.wl is None:
            self.wl = wlinput.FakeInput()
        return self.wl

    def _reset_wl(self):
        if self.wl is not None:
            try:
                self.wl.s.close()
            except Exception:
                pass
            self.wl = None

    def do_dbg(self, chat: str, expr: str):
        path = os.path.join(self.state_dir, "debug", f"{chat}.json")
        with open(path, "r", encoding="utf-8") as f:
            d = json.load(f)
        v = eval(expr, {"__builtins__": __builtins__}, {"d": d})
        return v if isinstance(v, str) else json.dumps(v)

    def do_reg(self, chat: str, key: str):
        path = os.path.join(self.state_dir, "chats", f"{chat}.json")
        with open(path, "r", encoding="utf-8") as f:
            v = json.load(f).get(key)
        return "" if v is None else str(v)

    def do_keys(self, raw_specs):
        expanded = list(keys_mod.specs(raw_specs))
        default_hold = float(os.environ.get("E2E_KEY_HOLD_MS", "4"))
        gap_s = float(os.environ.get("E2E_KEY_GAP_MS", "4")) / 1000.0
        mod_gap_s = float(os.environ.get("E2E_MOD_GAP_MS", "4")) / 1000.0
        for attempt in range(2):
            try:
                wl = self._wl()
                for spec in expanded:
                    code, _, mods = spec.partition(":")
                    key = wlinput.MAC_TO_EVDEV.get(int(code))
                    if key is None:
                        raise RuntimeError(f"no evdev code for macOS keycode {code}")
                    tokens = list(filter(None, mods.split(",")))
                    hold = next((int(m[5:]) for m in tokens if m.startswith("hold=")), default_hold)
                    held = [wlinput.MODS[m] for m in tokens if not m.startswith("hold=") and wlinput.MODS[m] != key]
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
                wl._sync(0.5)
                if os.environ.get("E2E_WL_PERSIST", "0") == "0":
                    self._reset_wl()
                return ""
            except OSError:
                self._reset_wl()
                if attempt == 1:
                    raise

    def do_pointer(self, x: float, y: float, action="", dy: float = 0.0):
        for attempt in range(2):
            try:
                wl = self._wl()
                wl.move(x, y)
                wl._sync(0.5)
                time.sleep(0.008)
                if action == "wheel":
                    wl.axis(0, -dy)
                elif action != "move":
                    wl.button(wlinput.LEFT, True)
                    time.sleep(0.015)
                    wl.button(wlinput.LEFT, False)
                wl._sync(0.5)
                if os.environ.get("E2E_WL_PERSIST", "0") == "0":
                    self._reset_wl()
                return ""
            except OSError:
                self._reset_wl()
                if attempt == 1:
                    raise

    def do_drag(self, x1: float, y1: float, x2: float, y2: float, steps: int = 12):
        for attempt in range(2):
            try:
                wl = self._wl()
                wl.move(x1, y1)
                wl._sync(0.5)
                time.sleep(0.015)
                wl.button(wlinput.LEFT, True)
                time.sleep(0.015)
                for i in range(1, steps + 1):
                    wl.move(x1 + (x2 - x1) * i / steps, y1 + (y2 - y1) * i / steps)
                    time.sleep(0.008)
                time.sleep(0.015)
                wl.button(wlinput.LEFT, False)
                wl._sync(0.5)
                if os.environ.get("E2E_WL_PERSIST", "0") == "0":
                    self._reset_wl()
                return ""
            except OSError:
                self._reset_wl()
                if attempt == 1:
                    raise

    def do_app(self, payload: dict):
        sock_path = os.path.join(self.app_home, "herdr-app.sock")
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(45.0)
        try:
            s.connect(sock_path)
            s.sendall((json.dumps(payload) + "\n").encode("utf-8"))
            buf = b""
            while b"\n" not in buf:
                chunk = s.recv(65536)
                if not chunk:
                    break
                buf += chunk
            line = buf.split(b"\n", 1)[0].decode("utf-8")
            reply = json.loads(line) if line else {"error": "empty reply"}
            if isinstance(reply, dict) and reply.get("error") is not None:
                raise RuntimeError(str(reply["error"]))
            return json.dumps(reply)
        finally:
            s.close()

    def handle(self, parts):
        op = parts[0]
        if op == "ping":
            return "pong"
        if op == "dbg":
            return self.do_dbg(parts[1], parts[2])
        if op == "reg":
            return self.do_reg(parts[1], parts[2])
        if op == "keys":
            return self.do_keys(parts[1:])
        if op == "pointer":
            return self.do_pointer(float(parts[1]), float(parts[2]), parts[3] if len(parts) > 3 else "", float(parts[4]) if len(parts) > 4 else 0.0)
        if op == "drag":
            return self.do_drag(float(parts[1]), float(parts[2]), float(parts[3]), float(parts[4]))
        if op == "app_do":
            cmd = parts[1]
            args = parse_do_args(parts[2:])
            return self.do_app({"do": cmd, "args": args})
        if op == "app_status":
            return self.do_app({"status": True})
        if op == "app_ls":
            return self.do_app({"ls": True})
        raise ValueError(f"unknown op: {op}")


def main():
    app_home, state_dir, use_kwin = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
    h = Helper(app_home, state_dir, use_kwin)
    out = sys.stdout
    for raw in sys.stdin:
        line = raw.rstrip("\r\n")
        if not line:
            continue
        parts = line.split("\t")
        try:
            res = h.handle(parts)
            if res == "":
                out.write("OK 0\n")
            else:
                lines = res.split("\n")
                out.write(f"OK {len(lines)}\n")
                for l in lines:
                    out.write(l + "\n")
        except Exception as e:
            msg = str(e).replace("\n", " ")
            out.write(f"ERR {msg}\n")
        out.flush()
    h._reset_wl()


if __name__ == "__main__":
    main()
