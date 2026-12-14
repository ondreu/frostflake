# Encryption at rest: design (step 1)

Status: approved by the user on December 14, 2026 (option 1). This document is
the design authority for the at-rest work; code follows it.

## Intent

Tell the user plainly whether the vault's bytes are protected at rest by the
operating system, and warn once when they are not. Frostflake already encrypts
sync in transit and on the server; it does not encrypt local vault files itself.
A user who assumes "encrypted sync" also means "encrypted disk" is exposed to
anyone with access to a logged-in machine, a cloud-synced folder, or a backup.

The user chose option 1 for this step: rely on the OS encryption, document the
boundary, and show a non-blocking warning when the vault's disk is not
encrypted. An opt-in encrypted-vault mode (option 2) is planned for later and
is explicitly out of scope here.

## Goals

- A truthful, read-only answer on each platform: `encrypted`, `not encrypted`,
  or `unknown`, with the reason in words.
- A Settings → Vault line and a one-time dismissible notice when the answer is
  `not encrypted`; never blocking, never repeated for the same vault.
- The same answer in the MCP vault status tool and in the documentation.
- Unit tests over synthetic mountinfo/sysfs data, and a step in the existing
  web and desktop window harnesses that reads the Settings line.

## Non-goals and anti-goals

- No new cryptography, no second vault format, no key management UI, no
  opt-in encrypted-vault mode.
- Never write to the vault, the disk, mounts, or system settings while
  detecting. No `lsblk`, `cryptsetup`, `udisksctl` or sudo: only reads of
  `/proc/self/mountinfo` and sysfs, plus the process's own path.
- Never claim protection we cannot prove. Unknown stays unknown.
- No new work for Windows and macOS in this step; they report `unknown`.

## Approaches considered

| Approach | Trade-off | Verdict |
| --- | --- | --- |
| Encrypt vault files inside Frostflake (option 2) | Real protection even on an unencrypted disk or cloud folder, but a new format, key recovery path, migration, and cross-platform rollout. | Later, separate project. |
| Shell out to `lsblk`/`cryptsetup` | Easier device naming, but needs extra binaries, permissions, and parsing of unstable human-readable output. | Rejected: read-only sysfs gives the same facts. |
| Parse `/proc/self/mountinfo` + `/sys/block/*/dm/{uuid,dev}` in the shared core, report the rest as unknown | Pure Rust, no dependencies, testable with string and directory fixtures, identical result on desktop and MCP; web and other OSes are honest about their limits. | Chosen. |

## How it works

1. **Core (`pkm-core::at_rest`).** A pure analyzer takes mountinfo text, the
   vault path, and sysfs device-mapper records (mapper name, `major:minor`,
   UUID). It picks the longest mount point that contains the vault path, then classifies:
   - a device-mapper UUID beginning `CRYPT-LUKS` or `CRYPT-PLAIN` whose
     `major:minor` or sysfs `dm/name` matches the mount → `encrypted`
     (LUKS/dm-crypt; btrfs subvolume mounts can carry a virtual `0:` device
     number and match by mapper name);
   - a filesystem mounted with the `fscrypt` option → `encrypted`
     (directory-level keys are not inspected, and the reason says so);
   - `overlay`, `tmpfs`, network or fuse mounts where the backing device is
     not visible → `unknown` or `not encrypted` as appropriate, with the
     reason naming the filesystem;
   - an ordinary device mount with no dm UUID → `not encrypted`.
   The OS-facing `read_linux(path)` only reads the two proc/sys locations;
   `android()` reports Android file-based encryption as on by default;
   `unknown(platform)` is used for Windows, macOS and web. Each result carries
   a stable `state`, a machine-readable `method`, and a human `reason`.
2. **Hosts.** The desktop/Tauri app adds one read-only command returning the
   status for the open vault (Android returns the FBE answer from the same
   code path). Web has no device view and passes an explicit web status whose
   reason explains that a browser profile cannot be inspected; it never
   guesses. MCP adds `at_rest` to `vault_access`, computed from the vault root.
3. **UI.** A shared `AtRestSection` renders "Encryption at rest" in
   Settings → Vault with the state in plain words and the reason. When the
   state is `not encrypted`, a small, inline, dismissible notice appears once
   per vault; the dismissal is a localStorage key derived from the vault key,
   and dismissal never hides the permanent Settings line. All strings use
   stable `t()` keys with English defaults.
4. **Docs and matrix.** `docs/security/at-rest.md` records what Frostflake
   writes where, what the OS does and does not cover, and the recommendation.
   README's security section links it; PARITY.md gains a row.

## Risks and limits

- A dm-crypt device only proves the block device is encrypted; an unlocked
  machine exposes the plaintext, and a cloud-synced folder or backup can copy
  plaintext outside the encrypted device. The UI reason and the docs say this.
- Android FBE is reported from the platform default, not measured per device.
- A container, bind mount or fuse mount hides its backing device: report
  `unknown`, never infer encryption from the host.
- The notice is device-local (localStorage), so it can reappear in a different
  browser profile; that is deliberate and non-blocking.

## Verification

- Rust unit tests over synthetic fixtures: LUKS ext4, plain ext4, btrfs on
  dm-crypt, overlay, tmpfs, fscrypt, longest-prefix mount selection.
- `web_spike.mjs` and `desktop_window.mjs` read the new Settings line.
- `scripts/check.sh`, `scripts/web_checks.sh`, `scripts/desktop_checks.sh`,
  plus all six GitHub CI jobs on the final pushed SHA.
