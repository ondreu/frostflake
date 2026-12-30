# Where the repository of our own Flatpaks is, and the public half of the key
# that signs it (docs/flatpak.md). Read by build.sh and repo.sh.
FLATPAK_SITE=${FLATPAK_SITE:-https://ondreu.github.io/frostflake/flatpak}
FLATPAK_KEY=${FLATPAK_KEY:-$here/repo.gpg}
