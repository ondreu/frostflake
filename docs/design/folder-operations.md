# Folder operations

The Explorer supplies a source folder and a complete vault-relative destination. Moving and renaming share the same operation. The host previews the complete tree, link replacements and blockers. Apply rechecks the preview revision and returns a receipt for Undo. Undo refuses a changed tree, changed link file or occupied original path. It restores the original link bytes, including any BOM and line endings.

The shared Rust planner resolves links against the full before and after trees. Relative links that still point to the same file keep their spelling. It uses the single-file planner's Markdown and wikilink rules for required replacements. Attachment bytes and empty directories travel with the tree. Portable naming rules reject hidden, invalid and colliding entries. Native directory walks open each component without following symlinks.

Desktop, Android and MCP use a sealed intent and receipt in the vault's existing private batch state. A no-replace directory rename moves the whole tree. A case-only rename uses a journaled intermediate name. An interrupted intent without a committed receipt rolls back on writable open. Safe rollback checks current bytes before reversing rewrites. A conflicting external write is preserved.

OPFS and IndexedDB use one Web Lock per vault. IndexedDB commits the changes and receipt in one transaction. OPFS installs copies before removing originals and saves a private recovery record before the first change. The next store access recovers an interrupted operation under the same lock. Picked-directory and memory stores currently omit the optional folder methods. The native host requires confirmed write access for external vaults.

Folder deletion moves the whole tree to a free `.trash/<folder name>` path. Existing per-file Trash sidecars record original paths, including when a name is numbered. The folder receipt also restores empty directories. Undo state is device-local. The Markdown vault and sync formats require no migration.
