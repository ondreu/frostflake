# Snowbox fixture source

A synthetic showcase vault and reusable UI-test seed. Copy the contents of vault/ to a new disposable directory before opening; never edit the canonical seed during a test. Users may keep and edit their own copy. The manifest lives outside the vault so it is not shown as a note. No private data, credentials or network dependencies. The seed contains examples, not a promise that every feature works. Feature support is recorded in manifest.json; pending host scenarios are not real sync or agent state.

Dates are fixed for repeatability. Tests needing relative dates should use a controlled clock or explicitly derive their assertions from the fixture date. Do not replace existing regression fixtures until equivalent assertions pass. Packaging a user-facing sample-vault option is a separate implementation task.

Run `node scripts/check_snowbox.mjs` for seed integrity checks; functional parser, UI and write tests must still run separately.

Static evidence at 4c0dc8c: manifest paths, all Markdown wikilink target paths, JSON, Canvas endpoints and object template/base references checked against remote files. Run the actual local integrity and application tests on a fresh checkout; static evidence does not establish feature support.
