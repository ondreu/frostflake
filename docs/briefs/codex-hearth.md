# Codex task: Hearth (home page)

Read first: `AGENTS.md`, `docs/design/WORKFLOW.md`, `docs/design/COVERAGE.md`, the Home page section of `docs/design/artifacts.md`, and `plan.md` (December 12 Hearth decisions). Hearth cards are artifacts. They depend on the artifact runtime (`docs/briefs/codex-artifact-runtime.md`). Build the layout and shell first, then switch the cards to real artifacts once the runtime has merged.

## Look

Hearth should feel as calm and subtle as the current Quick access view, but warm and cozy rather than snowy and cold: fireplace-like. Use shared semantic tokens. It works in both themes and both density modes, on desktop and phone. Respect reduced motion. Design it first and get approval as `WORKFLOW.md` describes.

## Behaviour (decided)

- Hearth is a grid of artifact cards stored in `.frostflake/home/`: `layout.json` holds the grid, with its own phone order, and `cards/<id>.html` holds one artifact per card. Each card keeps its own state inside itself.
- The layout and cards sync with the vault. Concurrent edits never drop a card.
- An edit mode lets the user add, move, resize and remove cards.
- Card actions (tick a task, append to the daily note) apply on the click and can be undone.
- A new vault starts with Today's tasks, Recent notes, Quick capture, a card that displays a chosen note, and a quick access bar (it can reuse today's quick access).
- Hearth is the start screen by default. A setting changes this, and phone and desktop may differ.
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
