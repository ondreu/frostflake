#!/usr/bin/env bash
set -euo pipefail
podman run --rm --security-opt label=disable --userns=keep-id \
  -v /home/ondreu/frostflake-slash-menu:/work \
  -v /var/home/ondreu/.cargo:/cargo \
  -v /var/home/ondreu/.rustup:/rustup:ro \
  -v /home/ondreu/pkm-a2-tools:/tools:ro \
  -e RUSTUP_HOME=/rustup -e CARGO_HOME=/cargo \
  -e PATH=/cargo/bin:/tools/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  -e DISPLAY=:97 \
  localhost/pkm-a2-rig:1 \
  bash -c '
    rm -f /tmp/.X97-lock /tmp/.X11-unix/X97; mkdir -p /tmp/.X11-unix
    Xvfb :97 -screen 0 1280x900x24 >/tmp/xvfb.log 2>&1 &
    sleep 2
    test -S /tmp/.X11-unix/X97
    mkdir -p /tmp/probe-vault && printf "# Probe\n" > /tmp/probe-vault/Note.md
    printf "#!/bin/sh\nexec /work/target/debug/pkm-desktop /tmp/probe-vault --allow-write\n" > /tmp/wrapper
    chmod +x /tmp/wrapper
    ls -l /work/target/debug/pkm-desktop
    ldd /work/target/debug/pkm-desktop | grep "not found" || true
    tauri-driver --port 4444 --native-port 4445 >/tmp/driver.log 2>&1 &
    sleep 2
    echo "=== status ==="; curl -s http://127.0.0.1:4444/status || true
    echo "=== session ==="
    curl -s --max-time 30 -X POST http://127.0.0.1:4444/session -H "content-type: application/json" \
      -d "{\"capabilities\":{\"alwaysMatch\":{\"tauri:options\":{\"application\":\"/tmp/wrapper\"}}}}" || true
    echo "=== driver log ==="; tail -40 /tmp/driver.log
  '
