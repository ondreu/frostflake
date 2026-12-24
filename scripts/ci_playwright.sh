#!/usr/bin/env bash
# Installs Playwright with one browser and the packages it needs, on a
# GitHub-hosted Ubuntu runner: scripts/ci_playwright.sh chromium|firefox
#
# The runner's Ubuntu mirror sometimes sends a few kilobytes a minute. apt sees
# data coming and waits, and the job's time runs out before a check has
# started. So each download has a limit, and the next try leaves that mirror
# out (the runner's list has the main Ubuntu archive after it). The last
# failure still fails the job.
set -euo pipefail
browser="${1:?chromium or firefox}"
here="$(cd "$(dirname "$0")" && pwd)"
mirrors="${PKM_APT_MIRRORS:-/etc/apt/apt-mirrors.txt}"
limit="${PKM_DOWNLOAD_LIMIT:-240}"

sudo bash "$here/ci_apt_prepare.sh"

try() {
  local name="$1" attempt; shift
  for attempt in 1 2 3; do
    if "$@"; then return 0; fi
    echo "$name: try $attempt of 3 failed or took longer than ${limit}s" >&2
    if [ "$name" = packages ]; then
      # What a stopped run has left half done, then the other mirror.
      sudo dpkg --configure -a || true
      if [ -f "$mirrors" ] && grep -qv 'azure' "$mirrors"; then sudo sed -i '/azure/d' "$mirrors"; fi
    fi
  done
  return 1
}

try npm timeout "$limit" npm install --global playwright@1
# As root, so that the limit also stops apt and frees its lock.
try packages sudo env "PATH=$PATH" timeout -k 10 "$limit" playwright install-deps "$browser"
try browser timeout "$limit" playwright install "$browser"
