# AI dock and AI workspace — audit and fixes

Audit of the AI dock (under the side panel) and the AI workspace (the AI tab; the phone's AI dock tab) against `docs/ui-spec.md` ("Agent") and the V9 design kit (`docs/design/examples/standalone.html`, Desktop | AI and Mobile | AI), on desktop 1440×900, a 1000×800 window and a 412×915 phone, light and dark. Synthetic vault only. No generated WASM committed.

Both surfaces are placeholders: no agent can connect yet (the MCP client is delivery step 7 in the spec). Every control is disabled.

## Fixed here (obvious bugs)

| # | Finding | Fix |
|---|---|---|
| 1 | The workspace promised "Connect a model in Settings to ask about your vault"; Settings has no such option. | "Chatting with an agent connected over MCP is planned. Until then nothing here reads or sends your notes." |
| 2 | The spec says Tools, Skills, Connections and Context are labelled **Planned** in the workspace; the code defined that list but never showed it, and showed a "Prompt library" the kit does not have. | The kit's workspace bar under Conversations: Tools, Skills, Connections, AI settings, each disabled and labelled Planned. (Context belongs to the composer in the kit and comes with the chat.) |
| 3 | The message box used the Source view's monospace font. | Interface font. |
| 4 | The hint under the message box sat 8 px left of the message text, against the frame. | Aligned with the text. |
| 5 | Phone: the AI screen was a card ending halfway down the screen; the spec and kit have a full-screen chat. | Fills the screen above the dock. |
| 6 | Phone: Conversations opened beside the chat in a 168 px column ("Conversatio ns" broke mid-word). The kit shows one pane at a time. | Conversations replaces the chat; *Back to chat* returns. |
| 7 | Phone: the AI dock tab used the same spark icon as Quick access; desktop uses the chat icon. | Chat icon. |

## Probe (`scripts/web_ai_surfaces_probe.mjs`, wired into `scripts/web_checks.sh`)

Desktop: no "Connect a model in Settings"; the workspace bar is exactly Tools, Skills, Connections, AI settings, each "Planned" and disabled; the message box font equals the page font; the hint lines up with the message text (±2 px). Phone: the workspace reaches the dock; history hidden at first and the chat takes the width; the AI tab's icon is the chat icon; Conversations takes the width and hides the chat; Back to chat returns.

- RED (`main`): 4 of 4 fail — `'"JetBrains Mono", ui-monospace, monospace' !== 'Inter, system-ui, sans-serif'`, `the workspace reaches the dock (570 vs 843)`, `the history takes the width (168)`, and the copy/planned check.
- GREEN: 4/4; `web_mobile.mjs` and `web_shell.mjs` pass; UI unit tests pass; `tsc` web and desktop.

## Not changed: questions for the user

1. **The open dock while nothing can connect.** Opening the dock gives half the right column to "Not connected" and a disabled message box, and squeezes the inspector. Option A (recommended): until an agent is connected the dock stays a one-line header ("AI · Not connected") that opens the workspace, and the inspector keeps the height. Option B: keep it as now.
2. **The "Local only" chip** in the workspace header repeats "Not connected" and will be wrong once an agent on the NAS is connected. The kit's V9 header has no chip (it shows "AI workspace" over the chat's title, New chat, Activity & changes, and chat options). Recommended: drop it now and follow the kit's header when the chat arrives.
3. **Disabled starters** ("Summarize the open note", …) look like actions but do nothing. The kit's empty state offers capability starters (Web search, Vault search, Past chats, File tools). Recommended: keep them disabled until the chat exists, then switch to the kit's.

## Screenshots

`ai-surfaces/before-*` (main) and `after-*`, light and dark: desktop workspace, phone workspace, phone conversations.
