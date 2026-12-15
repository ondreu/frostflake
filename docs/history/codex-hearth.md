# Codex task: Hearth (home page)

Read first: `AGENTS.md`, `docs/design/WORKFLOW.md`, `docs/design/COVERAGE.md`, the Home page section of `docs/design/artifacts.md`, and `plan.md` (December 12 Hearth decisions). Hearth cards are artifacts. The artifact runtime merged December 12. Build the layout and shell first, then connect real artifacts through dedicated Hearth host operations.

## Look

Follow the owner-approved [Hearth design handoff](../design/hearth.md) for visual and layout behavior. Keep the existing Glacier shell and scope the warmth to the Hearth workspace. Use shared semantic tokens, both themes and densities, responsive desktop and phone layouts, and reduced motion.

## Behaviour (decided)

- Hearth is a grid of artifact cards stored in `.frostflake/home/`: `layout.json` holds the grid, with its own phone order, and `cards/<id>.html` holds one artifact per card. Each card keeps its own state inside itself.
- The layout and cards sync with the vault. Concurrent edits never drop a card.
- An edit mode lets the user add, move, resize and remove cards.
- Card actions (tick a task, append to the daily note) apply on the click and can be undone.
- A new Frostflake vault starts with Tasks, Notes, Quick capture and Daily note. Search is part of the shared Hearth header. A chosen-note card remains available as a template.
- Hearth is the default home for new Frostflake vaults. Workspace settings offer Quick access as an alternative, with separate desktop and phone choices. Preserve existing choices and workspace restoration.
- In an external vault before editing is confirmed, Hearth runs session-only and writes nothing.
- "Add card with AI" opens the AI chat with a card-making skill. The result is inserted under the AI write mode (confirm before apply by default). Until the chat exists, show it as Planned.
- Sharing: copy a card to another vault as a self-contained artifact file, and Export. Public sharing is Planned.
- MCP gets dedicated Hearth tools for listing, adding, updating, moving and removing cards, under the AI write modes. Generic tools refuse hidden folders.

## Non-negotiables and delivery

These are the same as in the runtime brief:
- writes only through the shared core, with byte preservation and refusal on external changes;
- cards only through the runtime's permissions and bridges;
- every bug fix with a failing-first test;
- stable i18n keys with English defaults;
- `claude/hearth-*` branches that include current `main`, merged only with all six CI jobs green on the exact commit;
- inspect the actual desktop and phone screens in both themes before merging, with evidence tracked in `COVERAGE.md`;
- record results in `docs/verification.md`, `plan.md` and the README status table, and report SHAs, commands, exit codes and what remains unverified.
