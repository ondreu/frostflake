# Snowbox fixture source

A synthetic guide vault and reusable UI-test seed. Open `Start here` first: its path leads through one short guide note per area, and each guide note has a live example to try. Copy the contents of vault/ to a new disposable directory before opening; never edit the canonical seed during a test. Users may keep and edit their own copy. Everything in the vault is fictional and invented: names, places and projects do not refer to real people or places. The manifest lives outside the vault so it is not shown as a note. No private data, credentials or network dependencies.

The seed contains examples, not a promise that every feature works. Feature support is recorded in manifest.json; pending host scenarios are not real sync or agent state. The pictures, PDF, audio and CSV files in `Assets/` are generated synthetic samples; nothing is downloaded. Formulas appear only in CSV tables and blocks, never in Markdown tables.

Dates are fixed in December 2026 for repeatability. Tests needing relative dates should use a controlled clock or explicitly derive their assertions from the fixture date. Do not replace existing regression fixtures until equivalent assertions pass. Packaging a user-facing sample-vault option is a separate implementation task.

Run `node scripts/check_snowbox.mjs` for seed integrity checks; it checks manifest paths, Canvas endpoints and every wikilink target. Functional parser, UI and write tests must still run separately. Static evidence does not establish feature support; run the actual local integrity and application tests on a fresh checkout.
