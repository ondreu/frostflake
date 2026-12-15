#!/usr/bin/env bash
# Runs scripts/desktop_checks.sh inside the existing WebKitGTK rig on Bazzite.
set -euo pipefail
podman run --rm --security-opt label=disable --userns=keep-id \
  -v /home/ondreu/frostflake-slash-menu:/work \
  -v /home/ondreu/frostflake-tasks-core:/deps:ro \
  -v /var/home/ondreu/.cargo:/cargo \
  -v /var/home/ondreu/.rustup:/rustup:ro \
  -v /home/ondreu/pkm-a2-tools:/tools:ro \
  -e RUSTUP_HOME=/rustup -e CARGO_HOME=/cargo \
  -e PATH=/rustup/toolchains/1.100.1-x86_64-unknown-linux-gnu/bin:/cargo/bin:/tools/bin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
  -e NODE_PATH=/tools/node_modules \
  -e CARGO_TARGET_DIR=/work/target \
  -e CARGO_PROFILE_DEV_DEBUG=0 -e CARGO_PROFILE_TEST_DEBUG=0 -e CARGO_INCREMENTAL=0 \
  localhost/pkm-a2-rig:1 \
  bash -c '
    set -e
    rm -f /tmp/.X97-lock /tmp/.X11-unix/X97
    ln -sfn /deps/apps/web/node_modules /work/apps/web/node_modules
    ln -sfn /deps/apps/desktop/node_modules /work/apps/desktop/node_modules
    cd /work
    command -v cargo tauri-driver Xvfb WebKitWebDriver
    pkg-config --modversion webkit2gtk-4.1
    bash scripts/desktop_checks.sh
  '
