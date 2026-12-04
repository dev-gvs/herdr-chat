# Images in an answer (T3 Code's ChatMarkdownMedia), sourced by run.sh: flow `mdimages`.
# A Pi answer mixes a remote image (from a local HTTP server, one of them slow so its
# loading frame shows), a local PNG, a missing file, and four images in one paragraph.
# Then the viewer opens one with the answer's others as a gallery, and → pages.

if want mdimages; then
  step "mdimages: an answer's markdown images draw inline, loading first, from the host's cache"
  IMG="$BASE/mdimages"
  mkdir -p "$IMG/www" "$PROJ/shots"
  # Gradient PNGs, distinct colors (no dependencies).
  python3 - "$IMG/www" "$PROJ/shots" <<'EOF'
import struct, sys, zlib
def png(path, w, h, rgb):
    rows = b"".join(b"\0" + b"".join(bytes(((rgb[0] * x) // w, (rgb[1] * y) // h, rgb[2])) for x in range(w)) for y in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    open(path, "wb").write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))
www, shots = sys.argv[1], sys.argv[2]
png(f"{www}/cover.png", 800, 450, (240, 120, 60))
png(f"{www}/slow.png", 300, 200, (60, 200, 240))
for i, c in enumerate([(250, 80, 80), (80, 250, 120), (90, 120, 250), (240, 220, 70)]):
    png(f"{www}/g{i + 1}.png", 220, 160, c)
png(f"{shots}/local.png", 360, 240, (200, 90, 230))
EOF
  # The server: /slow.png answers after 4 s; it logs each request.
  cat >"$IMG/serve.py" <<'EOF'
import http.server, os, sys, time
class H(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        open(os.path.join(sys.argv[2], "requests.log"), "a").write(self.path + "\n")
        if self.path == "/slow.png": time.sleep(4)
        super().do_GET()
    def log_message(self, *a): pass
os.chdir(sys.argv[1])
s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
open(os.path.join(sys.argv[2], "port"), "w").write(str(s.server_address[1]))
s.serve_forever()
EOF
  rm -f "$IMG/port" "$IMG/requests.log"
  python3 "$IMG/serve.py" "$IMG/www" "$IMG" & IMG_SERVER=$!
  until_ '[ -s "$IMG/port" ]' 5 || fail "the image server didn't start"
  U="http://127.0.0.1:$(cat "$IMG/port")"
  python3 - "$IMG/scenario.json" "$U" "$PROJ" <<'EOF'
import json, sys
path, u, proj = sys.argv[1:]
text = "\n".join([
  "## The art, in the order it appears", "",
  f'![Cover](<{u}/cover.png> "The cover")', "",
  "A local screenshot, relative to the chat's folder:", "",
  "![Local](shots/local.png)", "",
  "And one that was moved away:", "",
  f"![Gone]({proj}/shots/gone.png)", "",
  f"![Late]({u}/slow.png)", "",
  "Four in one paragraph:", "",
  f"![One]({u}/g1.png) ![Two]({u}/g2.png)", f"![Three]({u}/g3.png) ![Four]({u}/g4.png)", "",
  "That's all.",
])
json.dump({"prompts": [{"match": "pictures", "steps": [{"assistant": {"text": text, "chunk": 24, "every": 12}}]}]}, open(path, "w"))
EOF
  CHAT=$(open_chat mdimages "$IMG/scenario.json")
  ready
  send_text "show the pictures"
  ans() { host | python3 -c 'import json,sys; v=[i for i in json.load(sys.stdin)["items"] if i["kind"]=="assistant"]; i=v[-1] if v else {}; ims=[m for b in i.get("blocks",[]) if b["type"]=="images" for m in b["images"]]; print(eval(sys.argv[1]))' "$1"; }
  expect '[ "$(ans "sum(1 for m in ims if m[\"alt\"]==\"Late\" and m[\"status\"]==\"loading\")")" = 1 ]' "the slow image is loading while the rest is there" 15
  shot mdimages-1-loading 0.6
  expect '[ "$(ans "all(m[\"status\"]!=\"loading\" for m in ims) and len(ims)")" = 8 ]' "all eight images settled" 15
  [ "$(ans '[m["alt"] for m in ims if m["status"]=="ready"]')" = "['Cover', 'Local', 'Late', 'One', 'Two', 'Three', 'Four']" ] && ok "seven drawn" || fail "ready: $(ans '[m["alt"] for m in ims if m["status"]=="ready"]')"
  [ "$(ans '[m["error"] for m in ims if m["status"]=="error"]')" = "['no such file']" ] && ok "the moved file is unavailable" || fail "errors $(ans '[m.get("error") for m in ims]')"
  [ "$(ans '[b["standalone"] for b in i["blocks"] if b["type"]=="images"]')" = "[True, True, True, True, False]" ] && ok "four alone in their paragraphs, one row of four" || fail "standalone $(ans '[b.get("standalone") for b in i["blocks"]]')"
  [[ "$(ans 'ims[0]["path"]')" == "$STATE/media/"*-800x450.png ]] && ok "the remote image is a file in the app's media cache, sized" || fail "path $(ans 'ims[0].get("path")')"
  shot mdimages-2-done 1
  cmd scroll:up; cmd scroll:up; cmd scroll:up; shot mdimages-3-top 0.8
  cmd scroll:down; shot mdimages-3-unavailable 0.8

  step "mdimages: a click opens the viewer with the answer's images; → goes to the next one"
  ID=$(ans 'i["id"]')
  cmd "click:mdimg:$ID:3"
  expect 'overlay_open chat' "the viewer opens" 5
  vj() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1]))["viewer"]; v=eval(sys.argv[2]); print(v if isinstance(v,str) else json.dumps(v))' "$STATE/debug/viewer.json" "$1"; }
  expect '[ "$(vj "[d[\"name\"], d[\"index\"], d[\"count\"]]")" = "[\"One\", 3, 7]" ]' "it shows One, 4 of 7" 5
  shot mdimages-4-viewer 1
  cmd "viewer:key:right"
  expect '[ "$(vj "[d[\"name\"], d[\"index\"]]")" = "[\"Two\", 4]" ]' "→ shows Two" 5
  cmd "viewer:key:left"; cmd "viewer:key:left"; cmd "viewer:key:left"; cmd "viewer:key:left"
  expect '[ "$(vj "[d[\"name\"], d[\"index\"]]")" = "[\"Cover\", 0]" ]' "← back to the first, Cover" 5
  cmd "viewer:key:left"
  expect '[ "$(vj "[d[\"name\"], d[\"index\"]]")" = "[\"Four\", 6]" ]' "← past the first wraps to the last" 5
  shot mdimages-5-wrapped 1
  do_ overlay.close

  step "mdimages: a reload of the mod draws them again without fetching"
  N=$(wc -l <"$IMG/requests.log")
  printf '\n// e2e mdimages reload %s\n' "$RANDOM" >>"$HERDR_APP_HOME/mods/chat/main.js"
  sleep 3
  expect connected "the chat connected again after the mod's reload" 20
  expect '[ "$(d "len(d[\"items\"])")" -ge 2 ]' "the answer is back" 10
  sleep 1
  shot mdimages-6-reloaded 1
  [ "$(wc -l <"$IMG/requests.log")" = "$N" ] && ok "no request after the reconnect ($N in all)" || fail "requests $(cat "$IMG/requests.log" | tr '\n' ' ')"
  kill "$IMG_SERVER" 2>/dev/null || true
fi
