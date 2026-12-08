#!/bin/sh
# Regenerates every icon and the share image in public/. Run from the repo root:
#   sh scripts/brand/build.sh
# Needs Google Chrome (renders the PNGs) and python3. Fonts and the two Python
# packages (fonttools, pillow) go into a temp dir, not the repo.
# Edit og.html for the share image's copy, mark.py for the icon.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
PUB="$HERE/../../public"
CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
T=$(mktemp -d)
trap 'rm -r "$T"' EXIT

GF=https://github.com/google/fonts/raw/main/ofl
mkdir "$T/fonts"
curl -sSLf -o "$T/fonts/InstrumentSerif-Regular.ttf" "$GF/instrumentserif/InstrumentSerif-Regular.ttf"
curl -sSLf -o "$T/fonts/IBMPlexMono-Regular.ttf"     "$GF/ibmplexmono/IBMPlexMono-Regular.ttf"
curl -sSLf -o "$T/fonts/IBMPlexMono-Medium.ttf"      "$GF/ibmplexmono/IBMPlexMono-Medium.ttf"
curl -sSLf -o "$T/fonts/Inter.ttf"                   "$GF/inter/Inter%5Bopsz,wght%5D.ttf"

python3 -m venv "$T/venv"
"$T/venv/bin/pip" -q install fonttools pillow
"$T/venv/bin/python" -I "$HERE/mark.py" "$T/fonts/InstrumentSerif-Regular.ttf" "$T"

# shot SOURCE WIDTH HEIGHT OUT: screenshot a file in Chrome at exact pixels.
shot() {
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --window-size="$2,$3" --virtual-time-budget=3000 --screenshot="$4" "file://$1" 2>/dev/null
}
img() { printf '<body style="margin:0"><img src="%s" width="%s" height="%s" style="display:block">' "$1" "$2" "$2" > "$T/w.html"; shot "$T/w.html" "$2" "$2" "$3"; }

img "$T/icon.svg"     512 "$T/icon-512.png"
img "$T/maskable.svg" 512 "$PUB/icon-maskable-512.png"
img "$T/favicon.svg"  256 "$T/favicon-256.png"
cp "$HERE/og.html" "$T/og.html"
shot "$T/og.html" 1200 630 "$PUB/og.png"
cp "$T/favicon.svg" "$PUB/favicon.svg"

"$T/venv/bin/python" -I - "$T" "$PUB" <<'PY'
import sys
from PIL import Image
t, pub = sys.argv[1], sys.argv[2]
big = Image.open(f"{t}/icon-512.png").convert("RGB")
big.save(f"{pub}/icon-512.png", optimize=True)
for n, px in (("icon-192.png", 192), ("apple-touch-icon.png", 180)):
    big.resize((px, px), Image.LANCZOS).save(f"{pub}/{n}", optimize=True)
fav = Image.open(f"{t}/favicon-256.png").convert("RGB")
fav.save(f"{pub}/favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)])
PY
echo "public/: favicon.svg favicon.ico apple-touch-icon.png icon-192.png icon-512.png icon-maskable-512.png og.png"
