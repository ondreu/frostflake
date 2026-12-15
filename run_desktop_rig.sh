#!/usr/bin/env bash
set -u
D=/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/checkouts/property-editor-kinds
RIG_TARGET=/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake/target/desktop-rig-property-editor-kinds
mkdir -p "$RIG_TARGET"
podman run --rm --security-opt label=disable \
  -v "$D:/repo" -v "$RIG_TARGET:/repo/target" \
  -v /var/home/ondreu/.cargo:/cargo \
  -v /var/home/ondreu/.rustup:/rustup:ro \
  -v /var/home/ondreu/pkm-a2-tools:/tools:ro \
  -e HOME=/repo -e XDG_CACHE_HOME=/repo/.cache -e XDG_CONFIG_HOME=/repo/.config \
  -e CARGO_HOME=/cargo -e RUSTUP_HOME=/rustup \
  -e PATH=/rustup/toolchains/1.100.1-x86_64-unknown-linux-gnu/bin:/cargo/bin:/tools/bin:/usr/local/bin:/usr/sbin:/usr/bin:/bin:/sbin \
  -e CARGO_TARGET_DIR=/repo/target \
  -e CARGO_PROFILE_DEV_DEBUG=0 -e CARGO_PROFILE_TEST_DEBUG=0 -e CARGO_INCREMENTAL=0 \
  -e PKM_TEST_KEYRING_DIR=/tmp/iris-pk-keyring \
  localhost/pkm-a2-rig:1 \
  bash -c 'mkdir -p /tmp/iris-pk-keyring && chmod 700 /tmp/iris-pk-keyring; rm -f /tmp/.X97-lock /tmp/.X11-unix/X97; for t in cargo tauri-driver Xvfb WebKitWebDriver; do command -v "$t" >/dev/null || { echo "missing $t"; exit 98; }; done; cd /repo && scripts/desktop_checks.sh'
code=$?
echo "DESKTOP_RIG_EXIT=$code"
echo DESKTOP_RIG_DONE
