#!/usr/bin/env bash
# Makes the repository that installed Flatpaks update from, out of one .flatpak
# file for each channel. The same files give the same commits, so a channel
# whose file did not change updates nobody.
#
#   packaging/flatpak/repo.sh OUT_DIR FILE.flatpak…
#
# FLATPAK_SIGN_KEY is the fingerprint of the signing key, whose private half is
# in GNUPGHOME. OUT_DIR is served as it is under $FLATPAK_SITE (site.sh).
set -euo pipefail
[[ $# -ge 2 && -n "${FLATPAK_SIGN_KEY:-}" ]] || { echo "usage: FLATPAK_SIGN_KEY=… repo.sh OUT_DIR FILE.flatpak…" >&2; exit 2; }
out=$(realpath -m "$1")
shift
here=$(cd "$(dirname "$0")" && pwd)
id=dev.frostflake.Frostflake
source "$here/site.sh"
[[ -s "$FLATPAK_KEY" ]] || { echo "repo.sh: no public key at $FLATPAK_KEY" >&2; exit 1; }
[[ ! -e "$out/repo" ]] || { echo "repo.sh: $out/repo is there already" >&2; exit 1; }
mkdir -p "$out"
sign=(--gpg-sign="$FLATPAK_SIGN_KEY")
[[ -z "${GNUPGHOME:-}" ]] || sign+=(--gpg-homedir="$GNUPGHOME")

ostree init --repo="$out/repo" --mode=archive-z2
for file in "$@"; do flatpak build-import-bundle "${sign[@]}" "$out/repo" "$file"; done
# One file for each download instead of thousands of small ones.
flatpak build-update-repo "${sign[@]}" --title=Frostflake --homepage=https://github.com/ondreu/frostflake \
  --generate-static-deltas "$out/repo"

# What a person opens to install a channel; a software centre knows both kinds.
key=$(base64 -w0 "$FLATPAK_KEY")
mapfile -t channels < <(ostree refs --repo="$out/repo" --list "app/$id" | sed 's|.*/||' | sort -u)
[[ ${#channels[@]} -gt 0 ]] || { echo "repo.sh: the files hold no $id" >&2; exit 1; }
for channel in "${channels[@]}"; do
  cat > "$out/frostflake-$channel.flatpakref" <<EOF
[Flatpak Ref]
Title=Frostflake ($channel)
Name=$id
Branch=$channel
Url=$FLATPAK_SITE/repo
Homepage=https://github.com/ondreu/frostflake
RuntimeRepo=https://dl.flathub.org/repo/flathub.flatpakrepo
SuggestRemoteName=frostflake
IsRuntime=false
GPGKey=$key
EOF
done
printf 'channels: %s\n' "${channels[*]}"
du -sh "$out/repo"
