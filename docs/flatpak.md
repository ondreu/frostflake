# The Flatpak

```bash
flatpak install --user https://ondreu.github.io/frostflake/flatpak/frostflake-beta.flatpakref
```

`frostflake-nightly.flatpakref` is the nightly build. A software centre opens
the same file. The GNOME runtime comes from Flathub. From then on the app says
when a new version is ready, and `flatpak update` or the software centre brings
it as well. The channel is the one it was installed from; to change it, install
the other one. Notes and settings stay.

The `.flatpak` file in a release is the same app and gets its updates from the
same place. One installed before December 30, 2026 knows no repository: install
it again once with the command above.

**This package is not for Flathub.** `packaging/flatpak/build.sh` packs a
finished program; it and the files beside it were written with AI, which
Flathub does not accept. See the last section.

## What the sandbox allows

| Permission | Why |
| --- | --- |
| Wayland, X11 where there is no Wayland, `ipc` | The window |
| `dri` | Drawing with the graphics card |
| `pulseaudio` | Sound of videos and recordings |
| Network | Sync between devices, web embeds, AI services |
| `org.freedesktop.secrets` | Keys in the system's keyring |
| `Documents/Frostflake` | New notebooks |

Nothing else of the home folder is visible. "Open a folder" shows the system's
dialog, and the app may then use that one folder, also after a restart.

`scripts/flatpak_checks.sh` uses the installed package in its real sandbox: a
new notebook, a folder from the dialog edited to the byte, changes from
outside, a saved file, a key in the keyring, a restart, a link in the browser,
video, and sync with another device.

## The user's own agents

The sandbox cannot start Claude Code or Codex, and the app does not get around
that. The package brings a second program, `files/bin/pkm-mcp`, which the user
runs outside: Settings → AI → Connect your agent gives one command, the agent
runs it, and from then on messages in the chat start the agent.

That command adds the vault's MCP server to the agent's settings and makes one
systemd service of the user's own for the vault
(`~/.config/systemd/user/frostflake-agents-….service`), without administrator
rights. The service (`crates/pkm-agents/src/keeper.rs`)

- starts only programs from a list in `~/.local/share/frostflake/agents`, where
  the sandbox cannot write. The app can cut an agent off or stop its work, like
  any other device; it cannot name a program or a folder. Only messages signed
  by a device that was allowed start anything;
- runs from the login to the logout, opens no port and loads no search model;
- ends after an update, when no agent works, and starts again as the new version;
- ends and takes away the service and the agent's MCP setting when the last
  agent is removed or Frostflake is uninstalled. Uninstalled while nobody is
  logged in, the unit file stays and starts nothing.

An agent connected before this existed runs its server in the sandbox
(`flatpak run dev.frostflake.Frostflake mcp FOLDER`) and is not started by
messages. Connecting it again replaces it. On a system without systemd the
command prints what has to be kept running.

## The repository (once, by the owner)

The `flatpak` job of `nightly.yml` makes it from the `.flatpak` of each
channel's release and puts it on GitHub Pages. It is signed with a key of its
own; without it the job says so and does nothing.

1. Make the key (no password: a job uses it, and GitHub keeps it closed).

   ```bash
   export GNUPGHOME=$(mktemp -d)
   gpg --batch --passphrase '' --quick-gen-key 'Frostflake Flatpak' ed25519 sign never
   gpg --export-secret-keys | base64 -w0 > ~/frostflake-flatpak.key
   gh secret set FLATPAK_GPG_KEY -R ondreu/frostflake < ~/frostflake-flatpak.key
   gpg --export > repo.gpg
   ```
2. Commit `repo.gpg` as `packaging/flatpak/repo.gpg`. That half is public.
3. GitHub, Settings, Pages: Source is "GitHub Actions".
4. Back up `~/frostflake-flatpak.key` like the other keys, then delete it from
   the computer.

A lost key means that everybody installs the Flatpak once more.

## What does not work

- **A new notebook elsewhere than in `Documents/Frostflake`.** The sandbox
  would keep it in memory and lose it, so the app refuses, also for an import and for backups. Make the folder
  first and open it with the dialog.
- **System notifications** (reminders of tasks) go through the notification
  portal, which needs no permission of its own. Not tried in the sandbox yet.
- Not tried: the camera for a pairing code (typing the code works), moving a
  whole vault to the system's Trash, a real GNOME or KDE session, and
  computers with an ARM processor (there is no build).

## What Flathub asks for

For the owner, who would write that manifest. Read the
[requirements](https://docs.flathub.org/docs/for-app-authors/requirements)
again before starting; this list is from December 29, 2026.

- **No AI in the submission.** The manifest must not contain content written
  with AI, and AI tools must not open the pull request or write its text,
  commits or replies. Say in it that the app's code was written with AI, and
  how much.
- **The app ID** is `dev.frostflake.Frostflake` (since December 30, 2026; before
  it was `cz.frostflake.desktop`, which Flathub refuses). The domain must be
  ours and `https://frostflake.dev` must answer. The ID is hard to change later.
- Built from source on their servers, without network during the build: every
  Rust and npm dependency listed as a source with its hash (their
  `flatpak-builder-tools` make these lists). No ready-made programs.
- Stable versions only, no nightly builds, and a real history of development.
- The newest runtime, and as few permissions as possible, portals first.
- A desktop file, an icon (SVG or at least 256 px), and AppStream metadata with
  the right licence and screenshots that pass `flatpak-builder-lint`.
- `flathub.json` when only one processor type is built.
- The submission is a pull request to `flathub/flathub` against its `new-pr`
  branch, made and answered by a person.
