# Encryption at rest and a stolen device

The threat this page is about is a **stolen device**, not a compromised sync
server. Sync encrypts notes before they leave a device
([crypto.md](../crypto.md)); that does not encrypt the copy that stays on the
device. Frostflake does not add a second layer of file encryption in this step.
What protects the local copy is the operating system, and how much it protects
depends on one fact: **were the keys still in memory when the device was
taken?**

## 1. Device off, or locked since boot

This is the case OS encryption is good at.

- **Linux:** a LUKS/dm-crypt block device cannot be read without its
  passphrase or key file. The mount is unusable after a shutdown; the disk's
  bytes are ciphertext. On the build desktop, the home disk is a btrfs
  subvolume on `/dev/mapper/luks-…` with sysfs UUID `CRYPT-LUKS2-…`;
  the read-only detector reports **encrypted** there.
- **Android:** file-based encryption (FBE) is on by default. Before the first
  unlock after a reboot, the vault's app-storage files are credential-encrypted;
  the app reports **encrypted** on Android as a platform fact, not a per-device
  measurement.
- **Web:** there is no device-level answer. The browser profile belongs to an
  OS account; see §3.

The app's Settings → Vault line reports `encrypted`, `not encrypted` or
`unknown` with the reason. It reads `/proc/self/mountinfo` and sysfs only; it
never changes a disk, mount or system setting. It cannot see the backing device
through an overlay, bind, fuse or network mount, and says `unknown` rather than
guessing.

## 2. Device stolen while running or asleep

This is the case OS encryption does **not** save. After the first unlock, LUKS
and Android FBE keys are in memory and the filesystem is mounted; a laptop that
was merely suspended and a phone that was locked after its first unlock both
present plaintext to whoever has the device. The only thing standing between a
thief and the vault is the **screen lock**.

What is then readable on disk, without any Frostflake decryption:

| Data | Where (facts from the code) |
| --- | --- |
| Vault notes and `.frostflake/` config (`tasks.json`, `types.json`, `pinned.json`, `home/layout.json`, `sync.json`) | Plain files in the vault folder; only filesystem permissions protect them. |
| Search index | Derived from note text; cached under `XDG_CACHE_HOME/frostflake/index` (or `PKM_INDEX_CACHE`) on native builds (`crates/pkm-vault-fs/src/vector_store.rs:41-53`). It can contain note content. |
| Unsaved editor drafts | `drafts/<vault-id>/<note-hash>.json` under the app data folder, as plain JSON (`apps/desktop/src-tauri/src/drafts.rs:1-9,26-38`). |
| Recovery versions | Saved through the private recovery state directory (`PKM_TEST_RECOVERY_STATE` in tests and for Linux verification); they are files on the same device, protected by permissions only. |
| Sync state | Private state folder, 0700/0600: `rotation.json` holds the rotation checkpoint as hex, `wrapping.key` the device wrapping key (`crates/pkm-sync-native/src/lib.rs:330-358`). |
| Mesh state | `device.key` (32 raw bytes) and `mesh.log` are plain files in the mesh state folder, 0600 on the key (`crates/pkm-mesh-native/src/state.rs`). |
| Server credentials | OS keyring on desktop, Android Keystore on Android; a 0600 key file for the CLI (`apps/desktop/src-tauri/src/secret_store.rs`, `docs/crypto.md` §3). |

**Recommendation:** shut down or hibernate when the device is out of your
control — suspend keeps the keys in memory. Use a strong screen lock and lock
the screen immediately; set a short auto-lock. Keep the vault, its cache,
drafts and sync state on encrypted filesystems, including any external or Data
disk and any backup. Do not keep a vault in a cloud-synced folder: the copy in
that folder can leave the encrypted disk as plaintext, and the backup may be
unencrypted even when the laptop is not.

**What Frostflake does not yet protect:** a running or sleeping device whose
screen lock was bypassed, plaintext files on an unlocked machine, a vault or
backup on an unencrypted disk or in a cloud-synced folder, and data already
copied to a stolen device. There is no app-level at-rest encryption in this
step; an opt-in encrypted-vault mode is planned separately.

## 3. Web: the browser profile

The web app has no device view. Its vault lives in OPFS or IndexedDB and its
settings and web-secret store in IndexedDB; a no-trace server session keeps
nothing durable. The web secret store seals tokens and the vault key under a
fresh, non-extractable AES-GCM key that is stored **beside the ciphertext in
IndexedDB** (`apps/web/src/server-keys.ts:73-90`). That protects the stored
value from a casual read of the raw database, not from someone who can log in
to the OS account and open the browser profile: that person runs code as the
browser and can ask the page and the key to decrypt.

The UI therefore reports `unknown` on web with the plain browser-profile
explanation instead of claiming encryption it cannot verify. Browser profile
encryption varies by browser and platform and is not something Frostflake
checks.

## 4. Where sync and device keys live (facts, no secrets)

| Key or secret | Native desktop / Linux | Android | Web |
| --- | --- | --- | --- |
| Initial-epoch content key and server token | OS keyring, service `frostflake`, account `<vault>:<name>` (`secret_store.rs`). CLI: 0600 key file. | Android Keystore under an app-private encrypted file (`secret_store.rs` header and Android backend). | AES-GCM-wrapped secret in IndexedDB; a no-trace session keeps its key in memory for the lease. |
| Device wrapping key (X25519) | `wrapping.key`, hex, 0600 in the private sync state folder. | Same private state folder in app storage. | Wrapped secret store in IndexedDB; session: memory only. |
| Device signing key (Ed25519, server path) | Hex file in the same private state folder. | Same, in app storage. | IndexedDB; session: memory only. |
| Mesh device key (Ed25519) | `device.key`, 32 raw bytes, 0600 in the mesh state folder. | Same, in app storage. | n/a: browser mesh setup is not available. |
| Epoch rotation checkpoint | `rotation.json`, hex, 0600 in the private sync state folder. | Same. | Kept in the web sync state. |
| Recovery words (24 BIP39 words) | In memory during setup, then a plaintext file with mode 0600 at the path the user chooses (`Frostflake recovery kit.txt` by default). | Same user-chosen file. | User-chosen file from the setup flow. |
| Root and owner signing keys | Derived from the recovery words when needed, never stored long-term. | Same. | Same derivation. |
| Server-side token | Server keeps only `SHA-256(token)`; the device holds the token. | Same. | Same. |

The 24 words are the ultimate authority: anyone who has them can derive the
root and recovery keys. They cannot be revoked. Keep that file off a stolen
device.

## 5. If a device is stolen

1. **From another device, remove it.** In Settings → Sync, open the device map
   and remove the stolen device. On the mesh path this is `remove_stolen`: the
   removal also takes every device the stolen device had admitted, so an
   accomplice key is not left behind. A removed device cannot remove itself or
   re-approve itself; its later entries are hidden by membership cutoffs.
   Replace it by **pairing a new device**, not by re-adding the stolen key.
2. **Understand what that stops.** The removed device is out of future
   membership and future wraps; notes written after the removal do not reach
   it. Peers that had not yet heard of the removal may still hand it a few
   notes written in that window, and it keeps everything it already copied.
3. **Understand what it does not stop.** It cannot recover the plaintext
   already on the stolen disk, past epoch keys the device holds, or the notes
   it already synced. If the thief also has the recovery words, the words
   derive the root and recovery keys; removing a device cannot revoke them.
4. **If the thief removed your devices.** Use the recovery kit to restore the
   owner devices. The kit gives the data keys and root authority; it does not
   give server authentication, so re-establish a server session and check the
   device list. A kit re-add of the *same* stolen key restores that key, which
   is why a new pairing is the right replacement. Because the kit's root can
   re-add devices, keep the words where the theft did not reach them.

A removal is a future-access decision, not an erasure of someone else's disk.
Physical recovery of the device and its screen lock remain the only ways to
deal with bytes already there.
