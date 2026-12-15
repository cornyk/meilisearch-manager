#!/usr/bin/env bash
# GUI smoke test: starts Meilisearch (filled with sample data by scripts/seed.sh)
# and an SSH jump host, runs the Linux build on a virtual display (Xvfb) and
# takes screenshots.
# Usage: scripts/gui-smoke.sh <output dir> [steps script]
#   The steps script runs inside the container (bash) and can use:
#   launch <theme> <lang> | shot <name> [delay] | quit | x <xdotool args>
#   Without it, one screenshot per theme (light/dark) × language is taken.
# Requires `scripts/build.sh linux` first.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(mkdir -p "${1:?usage: gui-smoke.sh <output dir> [steps]}" && cd "$1" && pwd)"
STEPS="${2:-}"
bins=("$ROOT"/dist/msm-*-linux-amd64)
BIN="${bins[-1]}"
[ -x "$BIN" ] || { echo "no Linux build in dist/; run scripts/build.sh linux first" >&2; exit 1; }
if ! docker image inspect msm-guitest:latest >/dev/null 2>&1; then
  "$ROOT/scripts/dev.sh" true # builds msm-dev, the base image
  docker build -q -t msm-guitest:latest -f "$ROOT/build/docker/Dockerfile.guitest" "$ROOT/build/docker" >/dev/null
fi
# shellcheck source=scripts/lib-testserver.sh
source "$ROOT/scripts/lib-testserver.sh"
NET=msm-gui-net
MEILI_VERSIONS="v1.57.0 v1.20.0"
start_test_servers "$NET" msm-gui "$ROOT/build/testkeys"
NEW="${MEILI_URLS%%,*}" OLD="${MEILI_URLS##*,}"
for u in "$NEW" "$OLD"; do
  docker run --rm --network "$NET" -v "$ROOT/scripts/seed.sh":/seed.sh:ro "$TEST_IMAGE" sh -c "apk add -q bash >/dev/null && bash /seed.sh $u $MEILI_KEY"
done

mkdir -p "$OUT/cfg"
rm -f "$OUT/cfg/known_hosts"
cat > "$OUT/cfg/config.yaml" <<YAML
# Test connections (throw-away Docker network)
connections:
  - name: Production
    url: $NEW
    api_key: "$MEILI_KEY"
    ssh:
      host: ${SSH_ADDR%:*}
      user: $SSH_USER
      password: $SSH_PASSWORD
  - name: Legacy 1.20
    url: $OLD
    api_key: "$MEILI_KEY"
  - name: Production (read-only)
    url: $NEW
    api_key: "$MEILI_KEY"
    read_only: true
  - name: Staging (offline)
    url: http://${SSH_ADDR%:*}:1
YAML

if [ -n "$STEPS" ]; then cp "$STEPS" "$OUT/steps.sh"; else
cat > "$OUT/steps.sh" <<'STEPS'
for theme in light dark; do
  for lang in zh-CN zh-TW en; do
    launch "$theme" "$lang"
    x mousemove 150 172 click 1   # "Legacy 1.20" (no host key prompt)
    sleep 2
    shot "$theme-$lang" 2
    quit
  done
done
STEPS
fi

docker run --rm --network "$NET" -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -e MSM_CONFIG=/out/cfg/config.yaml -e WEBKIT_DISABLE_COMPOSITING_MODE=1 \
  -v "$OUT":/out -v "$BIN":/app/msm:ro msm-guitest:latest bash -c '
    Xvfb :99 -screen 0 1280x800x24 >/dev/null 2>&1 &
    export DISPLAY=:99; sleep 1
    APP=
    launch() {  # launch <theme> <lang>
      printf "{\"theme\":\"%s\",\"language\":\"%s\"}" "$1" "$2" > /out/cfg/settings.json
      /app/msm >>/out/app.log 2>&1 & APP=$!
      sleep 5
    }
    quit() { kill $APP 2>/dev/null; wait $APP 2>/dev/null; APP=; }
    shot() { sleep "${2:-1.5}"; import -window root "/out/$1.png"; }
    x() { xdotool "$@"; }
    source /out/steps.sh
    [ -n "$APP" ] && quit
    true
  '
ls "$OUT"/*.png
