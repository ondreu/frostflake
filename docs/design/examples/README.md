# Frostflake V9 — local UI reference

This revision follows V8 and keeps the existing Glacier token system, welcome, graph, Mermaid catalogue, and general workspace structure. It is an interactive **offline design fixture**, not production functionality. Accepted by the author as the initial implementation reference on December 11, 2026.

## Run and build

Open `standalone.html` in a browser. `python build.py` regenerates it from `shell.html`, `reference.css`, `reference.js`, and `mermaid-importmap.json`. For full application-sized review, use `?page=desktop&surface=app&view=AI` or `?page=mobile&surface=app&view=AI` with an appropriate viewport. The source bundle contains the renderer import map retained from V8; no CDN is needed.

## V9 changes

- Stable Quick access geometry; the result area scrolls independently. Deep search replaces the Daily note shortcut, and the sole desktop sidebar Quick access button is immediately left of the magnifier.
- Semantic search explanation occupies the same row as the mode switch, with no change in results position.
- New object opens the existing compact type picker and creates the note from its template; no separate creation workspace tab.
- Settings → Editor → Properties placement: Side panel, Below title, Hidden. The inline section expands when needed. Phones use an inline disclosure in place of a desktop side panel.
- AI dock retains compact chat and a centered empty state. The AI workspace has a collapsible conversation rail, searchable chats, a central thread, concise source references and an activity/diff view. Tools, Skills, Connections and Context are nested pages, not overlapping dialog stacks. A custom skill or MCP configuration can be added/edited in the relevant page; selections are per conversation. Mobile exposes the same pages via the composer and history, not a second persistent tool dock.
- Mobile editor top bar and formatting pill are more compact. Keyboard-height simulation hides nonessential navigation while the composer is focused.
- Mermaid catalogue is unchanged from V8.

## Verification

The local V9 review passed `node --check reference.js` and targeted Playwright/Chromium checks. `verification.json` records nine test groups, including eight compact-density viewport cases, stable quick access, semantic search, custom skill/MCP configuration, file edit audit and Undo, mobile navigation, optional properties and object creation. Screenshots are native viewport PNGs. This is a targeted regression run, not exhaustive UI approval. The mobile keyboard check uses a reduced viewport, not a physical Android keyboard.

## Limits

AI responses, external web requests, MCP execution, file changes and audit are simulated. Configured MCP endpoints are never contacted, local processes are never executed, and the reference does not implement a real AI model, secret storage or production permission enforcement. Skills and configuration are in-memory demo state. Vault search and past chats are fixture-level demonstrations. V9 retains the V8 implementation limitations (including the Mermaid editor beyond the catalogue). No production source changes.