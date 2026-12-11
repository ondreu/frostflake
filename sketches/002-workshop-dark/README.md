## Variant: Workshop (002)

### Design stance
A professional desktop tool: everything visible, nothing more than one click away.
SolidCraft's CAD shell applied to a vault.

### Key choices
- Layout: menu bar, ribbon tabs (Write / Read / Organize / Agent / Sync), grouped
  commands with captions, 250 px browser, editor, 304 px inspector.
- Bottom: vault history strip (saves, agent writes, sync, recoveries) + status bar.
- Typography: Inter 15.5 px prose; JetBrains Mono for paths, revisions, citations.
- Colour: graphite (#1E2228 / #252A31), single blue accent, green for sync.
- Interaction: ribbon tabs switch, inspector tabs, ⌘K palette, active tree row.

### Trade-offs
- Strong at: discoverability, keyboard + menu parity, revision/agent transparency.
- Weak at: writing calm — 138 px of chrome before the text; the ribbon competes
  with the editor for the same Markdown actions.
- Densest of the three; needs a large window to breathe.

### Best for
A power user with a folder vault who treats the app as an operator console,
not a notebook.
