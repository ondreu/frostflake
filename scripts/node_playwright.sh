#!/usr/bin/env bash
# Install the pinned, user-level Playwright for scripts/web_checks.sh on the
# Bazzite desktop, under the Data disk:
#
#   $FROSTFLAKE_DATA_ROOT/tools/node-playwright/
#     node_modules/playwright   (exact version pinned below)
#     browsers/                 (PLAYWRIGHT_BROWSERS_PATH)
#
# scripts/run_heavy.sh exports NODE_PATH and PLAYWRIGHT_BROWSERS_PATH for
# this folder when it exists, so a fresh checkout's web_checks.sh finds
# Playwright with no symlink and no ad-hoc NODE_PATH. CI does not use this:
# it installs playwright@1 globally (see .github/workflows/check.yml).
#
# Run this once per desktop (and to bump): the install itself runs through
# run_heavy.sh. Never run it, check.sh, web_checks.sh, desktop_checks.sh or
# any cargo/npm/Playwright build outside run_heavy.sh.
set -euo pipefail

# The known-good version on the desktop (2026-12-11): the repo's
# package-lock.json files pin no playwright (CI floats playwright@1), so
# pin the exact version the desktop gates were verified with -- the
# 1.62/Chromium-1234 combination fails web_spike's quota assertion, the
# 1.65.2/Chromium-1255 combination passes. Bump both together.
PLAYWRIGHT_VERSION=${PKM_PLAYWRIGHT_VERSION:-1.65.2}

ff_root=${FROSTFLAKE_DATA_ROOT:-/var/mnt/4cacb96b-3b90-4cff-97de-2d5ce70dbafa/iris-frostflake}
dest=${PKM_NODE_PLAYWRIGHT_DIR:-$ff_root/tools/node-playwright}
repo=$(cd "$(dirname "$0")/.." && pwd)

mkdir -p "$dest/browsers"
cat > "$dest/package.json" <<EOF
{
  "name": "frostflake-node-playwright",
  "private": true,
  "description": "Pinned Playwright for scripts/web_checks.sh on the Bazzite desktop; installed by scripts/node_playwright.sh.",
  "dependencies": {
    "playwright": "$PLAYWRIGHT_VERSION"
  }
}
EOF

cd "$repo"
scripts/run_heavy.sh --exclusive --wait -- bash -lc '
  set -euo pipefail
  dest=$1; ver=$2
  export PLAYWRIGHT_BROWSERS_PATH="$dest/browsers"
  cd "$dest"
  npm install --no-audit --no-fund "playwright@$ver"
  # The headless-shell download can time out on this network after the
  # full chromium download succeeded; retry once, it skips what is present.
  node node_modules/playwright/cli.js install chromium || node node_modules/playwright/cli.js install chromium
  node -e "const {chromium}=require(\"playwright\"); console.log(\"playwright\", require(\"playwright/package.json\").version); console.log(\"chromium\", chromium.executablePath())"
' _ "$dest" "$PLAYWRIGHT_VERSION"

echo "Installed playwright@$PLAYWRIGHT_VERSION in $dest"
du -sh "$dest" "$dest/browsers" "$dest/node_modules" 2>/dev/null || true
