#!/usr/bin/env bash
# Takes the signing key from $KEY (base64) into the empty folder $GNUPGHOME and
# prints its fingerprint, for FLATPAK_SIGN_KEY. Fails when repo.gpg beside this
# script is not its public half: nobody could install what it signs.
#
#   KEY=… GNUPGHOME=… packaging/flatpak/key.sh
set -euo pipefail
[[ -n "${KEY:-}" && -n "${GNUPGHOME:-}" ]] || { echo "key.sh: needs KEY and GNUPGHOME" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
source "$here/site.sh"
mkdir -m 700 "$GNUPGHOME"
printf '%s' "$KEY" | base64 -d | gpg --batch --quiet --import
fingerprint=$(gpg --list-secret-keys --with-colons | awk -F: '/^fpr/ { print $10; exit }')
gpg --show-keys --with-colons "$FLATPAK_KEY" | grep -q ":$fingerprint:" \
  || { echo "::error::$FLATPAK_KEY is not the public half of the signing key" >&2; exit 1; }
echo "$fingerprint"
