# Hearth handoff

The supplied Hearth mockups and interaction specification establish the visual and layout direction. This page reconciles that direction with the Frostflake implementation. The attached `hearth-design-handoff.zip` contains the reference renderer, overview, and 20 screenshots. They are design references. Production verification belongs in [COVERAGE](COVERAGE.md). The [artifact contract](artifacts.md#home-page) governs storage, sync and trust.

## Workspace and visual direction

Hearth warms only the workspace inside the existing Glacier shell. Keep existing panel chrome, commands, shortcuts and responsive collapse. The home preference offers Hearth or Quick access, with separate desktop and phone choices. New Frostflake vaults default to Hearth. Preserve existing workspace restoration and user choices. Quick access remains available and does not mount Hearth cards. Keep the existing new-tab and no-tab Quick access behavior.

Use the supplied [Flamefold master](../../assets/brand/flamefold.svg) and [symbolic mark](../../assets/brand/flamefold-symbolic.svg). Flamefold identifies the feature. Hexafold remains the application mark. Use Inter, a 24 px / 650 populated heading and a 28 px / 650 empty heading. The marks are 32 px and roughly 88 px respectively. Check the mark at 16, 24 and 32 px.

| Scoped Glacier role | Dark | Light |
| --- | --- | --- |
| Canvas | `#192229` | `#E8E4DE` |
| Artifact surface | `#292E2E` | `#FFFAF2` |
| Decorative border | `#50443A` | `#BCAE9E` |
| Strong input boundary | `#96806B` | `#887464` |
| Primary ink | `#EEE6DB` | `#30261E` |
| Muted ink | `#C0B5A7` | `#665244` |
| Ember accent | `#FFB36B` | `#94451E` |
| On ember | `#211810` | `#FFFAF2` |
| Ambient tint reference | `#D3753638` | `#E3A15C17` |

Use shared semantic fallbacks for other themes and for focus, interaction and status roles. Check composed contrast after applying light and hover layers. Clip the warm radial light to Hearth and anchor it at the mark. Use sparse, slow embers with a much less luminous light mode. Reduced motion stops particles. Turning ambient effects off removes the particles and glow. Keep effects behind all controls and pause off-screen work.

## Layout and interactions

- With cards, keep the mark, Hearth title, compact search and trailing settings control in a fixed header. Use 32 px top, 24 px horizontal and 28 px bottom padding on desktop. The search caps at 320 px and uses 32 px compact or 36 px comfortable height. Phone puts title and settings on the first row and full-width search on the next, with 16 px horizontal padding and 44–48 px targets.
- At zero cards, center the large mark, title and search, preserving the top-right settings anchor. Settings remains the way to add or restore cards. Preserve focus when the first card is added or the last is removed.
- Use Quick access search, recents and commands, including the actual configured shortcut and the existing Deep search destination. Anchor bounded results to the field without changing dashboard geometry. Handle empty, loading, no matches and failure, plus pointer, keyboard, touch and IME behavior.
- Project the saved layout into a 12-column wide or 8-column medium grid using the workspace's actual width. Phone is one independently ordered scrolling column. Cards use 8 px gaps, 12 px radius and about 16 px padding. Default desktop geometry is a two-by-two grid.
- Fixed is the desktop default. When insufficient space would hide a card, allow temporary vertical scrolling without persisting projected geometry. Explicit Scrollable mode permits vertical growth and keeps the header fixed. Preserve cards when switching modes and offer rearrangement when the fixed layout overflows.
- Settings contains Add artifact, Edit layout, Scrollable dashboard, Ambient effects and Restore default layout. Show handles only while editing. Commit completed moves and resizes, support keyboard equivalents, cancel an active gesture on Escape and offer Undo. Phone reorders without resize. New cards append to phone order. Removing a card leaves its referenced note and any saved library definition intact. Preview and confirm a default restore that affects custom cards and preserve their recoverable source and state.
- Card menus expose applicable source edit, configure, export, copy to note, copy to another vault, permissions, Save to My artifacts and Remove. Use the existing permission and preview paths. Display public sharing as Planned.

## Default cards and library

Seed a new Frostflake vault once. An intentionally empty dashboard stays empty. Each starter is an independent artifact.

| Starter | Behavior |
| --- | --- |
| Tasks | Open tasks across the vault, including undated, in All by default. Today, Upcoming and Overdue use local due dates. Optionally show completed. Toggle through the existing task plan and offer Undo. |
| Notes | Recent uses actual note opens. Frequent is planned to rank opens in a rolling 30-day window, breaking ties by recency. Keep raw history local and exclude unavailable notes. |
| Quick capture | One input into the existing Inbox model. Keep the draft on failure or read-only refusal. Clear only when a revision-checked write succeeds. |
| Daily note | Preview today's configured note. Open it or offer explicit creation if absent. Refresh on local date rollover or resume. A selected-note card remains a separate template. |

Add artifact opens an accessible desktop dialog or mobile sheet, with search, Templates and My artifacts. Curated templates are the four starters, Pinned notes, selected Note, Habit tracker, Upcoming dates and Resurface a note. My artifacts uses independently reusable definitions. Re-add creates a new instance and defaults to clean state. Restoring a saved state snapshot is explicit and grants never travel. Start with vault-local library behavior once its storage contract is defined. Cross-vault personal history and library retention are open policy details. Explicit export/copy stays in scope through the normal permission and review paths.

Import accepts local supported HTML or self-contained exports, validates them and previews metadata and requested access before creating a new instance. Library previews never execute guest code. Newly inserted first-party templates may run under existing permission rules. Synced, imported and agent-produced cards require Run. Use the existing agent entry with the card-making skill only when review and insertion work end to end. Until then, show Create with AI as Planned.

## Implementation order and dependencies

| Slice | Reuse and remaining work |
| --- | --- |
| Shell | Reuse `packages/ui/src/editor.tsx`, `shell.tsx`, `settings.tsx`, `workspace.css` and `switcher.tsx`. The editor restores desktop tabs; the shared settings have no Hearth/Quick access startup preference. Add the preference without replacing restored tabs. Expose a shared search presentation suitable for the anchored results and preserve the existing palette. Use a focused test fixture for previewing shell states. |
| Layout and data | Add a shared, validated layout/operation contract and a bounded host API that addresses cards by ID. The normal artifact path validators in the web and Tauri hosts reject hidden paths. Route this specific directory through dedicated Hearth operations, using core write plans, revision checks and the per-card merge contract. Apply layout operations as user actions. Dashboard overflow is a view projection. |
| Artifacts and library | Reuse `artifact-view.tsx`, the worker and scoped permissions. Preserve visible-path validation and generic MCP isolation. Extend the named bridge where required for Inbox capture and bounded Daily/Note interactions. The current bridge exposes recent note tokens rather than a 30-day history. Add local usage tracking only for the Frequent behavior. Define vault-local catalog and recovery behavior before persisting reusable definitions. |
| Release evidence | Pair the reference states with actual app captures on synthetic vaults. Require green check, web, desktop, docker, windows and supply-chain CI on the exact candidate commit. Record results in `COVERAGE.md`, `docs/verification.md`, `plan.md` and the README. |

Use a session-only Hearth for an external vault before editing consent. Guest state, layout edits and card previews must leave vault files untouched. Run cards near the viewport and stop workers when leaving Hearth. Keep state, trust and failure isolated per card. Preserve content when layout merges, writes fail or card sources disappear. See the [Hearth brief](../briefs/codex-hearth.md) for tooling and delivery requirements.

## Acceptance coverage

Pair reference states 01–20 with production captures at 1440×900, 1280×720, 412×915 and 360×800, including light/dark, comfortable/compact and 320 CSS px reflow where applicable. Include populated/empty, Quick access, search, settings, edit mode, both library tabs, import, scrollable and fixed overflow, read-only and untrusted cards. Verify 200% zoom, keyboard/focus, touch and IME, screen reader behavior, composited contrast and reduced motion. Verify separate desktop and phone layout, settings persistence, concurrent add/add and remove/move, reset and recovery, failed writes, permission revocation, per-card watchdog and runtime teardown. Inspect native Linux and physical Android where the interaction depends on the platform.
