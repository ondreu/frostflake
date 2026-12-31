# Known limitations

Frostflake is alpha software. This list says what to expect now. It is not a
change log and not a promise that a vault is safe: keep a backup.

- **Real use has only begun.** Everything is tested on synthetic vaults, and
  little on people's own notes.
- **Formats can still change.** Until the first stable release a new version
  may not read settings or sync data of an old one. Notes are plain Markdown
  and are not affected. Update all devices that sync together at the same time.
- **Android** opens a folder of the phone, such as an Obsidian vault, once you
  allow the app access to the phone's files. It is little tested on real phones
  and keyboards.
- **Windows** passes its automated tests and has hardly been used by hand. The
  installer is not signed.
- **macOS and iOS** are not available.
- **Web.** A folder on the disk opens only in Chrome and Edge; other browsers
  keep the vault in their own storage. Safari is little tested.
  A folder opened from the disk keeps no earlier versions on the device.
- **Sync** has had no outside security audit
  ([open points](../crypto.md)). Direct sync beyond the local network needs
  your own relay and is new. Devices that are never on at the same time need your
  own sync server between them ("Also use my server"), which is new, too. Some edits of the same words on two devices still
  ask which one to keep.
- **Notes on your own disk** are not encrypted by Frostflake
  ([details](../security/at-rest.md)).

## For a release note

Say in four short lists what changed, what was verified (check names and the
commit), what was not verified, and what in the list above is new or gone.
