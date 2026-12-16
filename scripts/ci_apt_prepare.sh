#!/usr/bin/env bash
# GitHub-hosted Ubuntu runners register packages.microsoft.com as an apt
# source. That host intermittently answers 403 during `apt-get update`, which
# aborts every apt step before a single needed package is installed. None of
# the CI setup steps need that repository, and the runner is thrown away after
# the job, so disable its entries and keep `apt-get update` strict: an unrelated
# update failure or a missing package must still fail the job.
#
# PKM_APT_SOURCES_DIR and PKM_APT_SOURCES_LIST exist so the logic can be
# verified against a synthetic source tree; CI uses the system defaults.
set -euo pipefail

sources_dir="${PKM_APT_SOURCES_DIR:-/etc/apt/sources.list.d}"
sources_list="${PKM_APT_SOURCES_LIST:-/etc/apt/sources.list}"
pattern='packages\.microsoft\.com'

disabled=0
shopt -s nullglob
for source_file in "$sources_dir"/*; do
  [ -f "$source_file" ] || continue
  if grep -q "$pattern" "$source_file" 2>/dev/null; then
    rm -f -- "$source_file"
    printf 'Disabled apt source file: %s\n' "$source_file"
    disabled=$((disabled + 1))
  fi
done

if [ -f "$sources_list" ] && grep -q "$pattern" "$sources_list"; then
  sed -i "/$pattern/s|^|# disabled by CI apt setup: |" "$sources_list"
  printf 'Disabled apt source lines in: %s\n' "$sources_list"
  disabled=$((disabled + 1))
fi

printf 'Microsoft apt sources disabled: %d\n' "$disabled"
