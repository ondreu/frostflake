# Documentation index

One entry point for the Frostflake docs. The list links existing documents;
it does not duplicate them. Start with the [file-format contract](format/README.md)
if you are an agent, a script or a tool working on vault files, and with
[open issues](open-issues.md) for what is still open.

## Start here

- [Open issues](open-issues.md) — findings still open from earlier reports, each with its source and current status.
- [Verification log](verification.md) — dated results for every check.
- [Known limitations — template and current list](releases/known-limitations.md) — read before claiming a release behaviour is tested.
- [Project plan and decisions](../plan.md) and [working rules](../AGENTS.md) — repository-side context, not vault files.

## Writing and notes

- [Notes and Markdown: the on-disk rules](format/README.md) — frontmatter, byte patches, comments and daily notes; [attachments](attachments.md) for embed and import behaviour.
- [Tables and formulas](table-formulas.md) — CSV is the only grid with formulas: `.csv` files and `csv`/`tsv` fences.
- [Table parity](table-parity.md) — what Markdown tables and CSV grids can each do.
- [Tasks query syntax](tasks-query.md) — checkboxes, filters, dates and query blocks.
- [Tags](tags.md) — nested tags, matching and subtree rename.
- [Pinned notes](pinned.md) — the synced `.frostflake/pinned.json` pin list.
- [Import](import.md) — keeping notes or turning them into objects, preview and report.
- [Excalidraw drawings](excalidraw.md), [Mermaid editor](mermaid-editor.md), [web embeds](web-embeds.md).

## Structure and design

- [Vault file format — the agent contract](format/README.md) — notes, frontmatter, `.base`, object templates, `frostflake:`, `.obsidian/types.json`, CSV, daily notes, tasks, comments, trash, and what lives outside the vault.
- [Object types](objects.md) — template definitions, plural folders, generated bases, property kinds, dates and bulk changes.
- [Bases evaluation](design/PARITY.md) — host and core parity for properties and editors.
- [UI specification](ui-spec.md) and [design foundations](design/FOUNDATIONS.md) — Glacier shell and components; [UI review record](ui-review-2026-12-10.md).
- [Design index](design/README.md), [workflow](design/WORKFLOW.md), [coverage](design/COVERAGE.md), [workflows](design/flows/), [state and locks](design/state-locks.md).
- [Right side panel](design/side-panel.md), [AI workspace](design/ai-workspace.md), [artifacts](design/artifacts.md), [artifact vault API](design/artifact-vault-api.md), [Hearth](design/hearth.md).
- [Conventional UI](design/conventional-ui.md), [object notebook](design/object-notebook.md), [grid parity](design/grid-parity.md), [diagrams](design/diagrams.md), [folder operations](design/folder-operations.md), [note embeds](design/note-embeds.md), [safety net](design/safety-net.md), [sync device graph](design/sync-mesh-graph.md), [graph force](design/graph-force.md), [p2p internet](design/p2p-internet.md).
- [Knap template language](design/knap.md), [MCP connection](design/mcp-connect.md), [MCP tool gaps](design/mcp-tool-gaps.md), [Plainva comparison](design/plainva-comparison.md), [live UI refinement](design/UI-LIVE.md).
- [Artifact skill notes](agent-skills/artifacts/SKILL.md).

## Keeping it safe

- [Security at rest](security/at-rest.md), [cryptography](crypto.md), [crypto and mesh review](security/2026-12-12-crypto-mesh-review.md), [self-hosting](self-hosting.md).
- [Sync](sync.md), [auto-merge](sync-auto-merge.md), [pairing](sync-pairing.md), [device-to-device sync](p2p.md).
- [Windows status](windows.md), [nightly builds](nightly.md), [updates of installed apps](updates.md), [the Flatpak](flatpak.md).

## Apps and reference

- [MCP HTTP transport](mcp-http.md), [private session](private-session.md), [web server mode](web-server-mode.md), [syntax tree](syntax-tree.md), [Comrak upstream notes](comrak-upstream.md).
- [RAG evaluation](rag-evaluation.md) and its [results](rag-results/).
- [Performance notes](perf/).

## Handover and process

- [Roles](roles/README.md) — orchestrator, architect, Dev, Reviewer and Dana: duties, hand-offs and report formats.
- [Handover notes](handover/) — current handover notes; older inventories are in git history.
- [History](history/) — dated archives of the plan and verification log.
- [Testing evidence](testing/) — remaining evidence linked from the design docs and scripts: phone walkthrough, tasks, diagrams and note embeds.
- [Bug reports kept for code references](bugs/) — reports still named by tests or code comments.
- [Documentation index](README.md).

## Agents

- [Vault file format](format/README.md) — the canonical document, served read-only as `frostflake://format`.
- [Optional vault `AGENTS.md` template](format/AGENTS.md.template) — opt-in, never written automatically.
- [Working rules](../AGENTS.md) and [plan / decisions](../plan.md) — repository-side context, not vault files.
- [Project README](../README.md) — what the app does, how to get it and build it.

Every link above is relative to this file or to the repository. If a link
breaks, fix the index rather than leaving a dead pointer.
