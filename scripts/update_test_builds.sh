#!/usr/bin/env bash
# Builds the packages that the update checks go from and to: two debug builds
# that differ in their version, know a key made here and look for updates on
# this computer. Nobody else can use them: the key is thrown away with OUT.
#
#   scripts/update_test_builds.sh OUT appimage|nsis|apk
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
[[ $# -eq 2 ]] || { echo "usage: update_test_builds.sh OUT appimage|nsis|apk" >&2; exit 2; }
mkdir -p "$1"
out=$(cd "$1" && pwd) kind=$2
export FROSTFLAKE_UPDATE_BASE=${FROSTFLAKE_UPDATE_BASE:-http://127.0.0.1:18461} FROSTFLAKE_UPDATE_FIRST=1
[[ -d apps/desktop/node_modules ]] || npm --prefix apps/desktop ci --no-audit --no-fund
cd apps/desktop
if [[ ! -f "$out/test.key" ]]; then
  # An empty password: the key is worth nothing outside these checks.
  (umask 077 && npx tauri signer generate --ci -f -p "" -w "$out/test.key" >/dev/null)
  (umask 077 && npx tauri signer generate --ci -f -p "" -w "$out/other.key" >/dev/null)
fi
FROSTFLAKE_UPDATE_PUBKEY=$(cat "$out/test.key.pub")
export FROSTFLAKE_UPDATE_PUBKEY

# Versions of their own, far from any real one. The last number is the code on Android.
for number in 901 902; do
  export FROSTFLAKE_VERSION=0.0.$number FROSTFLAKE_CHANNEL=nightly
  # Plain HTTP is refused without this, so a release cannot be built so by mistake.
  config=$(printf '{"version":"%s","plugins":{"updater":{"dangerousInsecureTransportProtocol":true}},"bundle":{"active":true,"icon":["icons/32x32.png","icons/128x128.png","icons/icon.png","icons/icon.ico"],"android":{"versionCode":%s}}}' "$FROSTFLAKE_VERSION" "$number")
  target=${CARGO_TARGET_DIR:-src-tauri/target}
  case $kind in
    appimage)
      rm -rf "$target/debug/bundle/appimage"
      npx tauri build --debug --features custom-protocol -b appimage --config "$config"
      cp "$target"/debug/bundle/appimage/*.AppImage "$out/Frostflake-$number.AppImage" ;;
    nsis)
      rm -rf "$target/debug/bundle/nsis"
      # The check talks to the page through this port. WebView2 does not take it
      # from the environment of an administrator, which CI is.
      window=$(node -p 'const { app } = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"));
        JSON.stringify({ app: { windows: app.windows.map((one) => ({ ...one, additionalBrowserArgs: "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=9333" })) } })')
      npx tauri build --debug --features custom-protocol -b nsis --config "$config" --config "$window"
      cp "$target"/debug/bundle/nsis/*-setup.exe "$out/Frostflake-$number.exe" ;;
    apk)
      apks=src-tauri/gen/android/app/build/outputs/apk
      rm -rf "$apks"
      npx tauri android build --debug --target x86_64 --apk --config "$config"
      cp "$(find "$apks" -name '*-debug.apk' | head -n 1)" "$out/Frostflake-$number.apk" ;;
    *) echo "no such package: $kind" >&2; exit 2 ;;
  esac
done
ls -l "$out" | grep -v key
cd "$root"
