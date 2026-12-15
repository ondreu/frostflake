# Documentation index

One entry point for the Frostflake docs. The list links existing documents;
it does not duplicate them. Start with the [file-format contract](format/README.md)
if you are an agent, a script or a tool working on vault files.

## Writing and notes

- [Notes and Markdown: the on-disk rules](format/README.md) — frontmatter, byte patches, comments and daily notes; [attachments](attachments.md) for embed and import behaviour.
- [Tables and formulas](table-formulas.md) — CSV is the only grid with formulas: `.csv` files and `csv`/`tsv` fences.
- [Table parity](table-parity.md) — what Markdown tables and CSV grids can each do.
- [Tasks query syntax](tasks-query.md) — checkboxes, filters, dates and query blocks.
- [Tags](tags.md) — nested tags, matching and subtree rename.
- [Templates: Knap decision](design/knap.md) — Obsidian's MIT template language, port design and conformance corpus.
- [Excalidraw drawings](excalidraw.md), [Mermaid editor](mermaid-editor.md), [web embeds](web-embeds.md).

## Structure

- [Vault file format — the agent contract](format/README.md) — notes, frontmatter, `.base`, object templates, `frostflake:`, `.obsidian/types.json`, CSV, daily notes, tasks, comments, trash, and what lives outside the vault.
- [Object types](objects.md) — template definitions, plural folders, generated bases and vault-wide property kinds.
- [Bases evaluation](design/PARITY.md) — host and core parity for properties and editors.
- [UI specification](ui-spec.md) and [design foundations](design/FOUNDATIONS.md) — Glacier shell and components.
- [Design index](design/README.md), [coverage](design/COVERAGE.md), [workflows](design/flows/), [state and locks](design/state-locks.md).

## Keeping it safe

- [Known limitations — template and current list](releases/known-limitations.md) — read before claiming a release behaviour is tested.
- [Verification log](verification.md) — dated results for every check.
- [Security at rest](security/at-rest.md), [cryptography](crypto.md), [self-hosting](self-hosting.md).
- [Sync](sync.md), [auto-merge](sync-auto-merge.md), [pairing](sync-pairing.md).
- [Windows status](windows.md), [nightly builds](nightly.md).

## Handover and process

- [Branch inventory and handover notes](handover/) — final non-main branch audit and merge evidence.
- [Dana reports and test walkthroughs](testing/) — novice walkthroughs and dated UI test reports.
- [Bug reports index — status on `origin/main`](bugs/README.md) — one table per report with severity and status.
- [Latest verification results](verification.md) — the dated log for every check.
- [Roles](roles/README.md) — orchestrator, architect, Dev, Reviewer and Dana: duties, hand-offs and report formats.

## Apps

- [MCP connection and consent model](design/mcp-connect.md), [MCP tool gaps](design/mcp-tool-gaps.md).
- [Artifact runtime](design/artifacts.md), [Hearth](design/hearth.md).
- [Web server mode](web-server-mode.md), [syntax tree](syntax-tree.md).
- [Plainva comparison](design/plainva-comparison.md) — the study and ranked task briefs this work comes from; no Plainva text was copied.

## Agents

- [Vault file format](format/README.md) — the canonical document, served read-only as `frostflake://format`.
- [Optional vault `AGENTS.md` template](format/AGENTS.md.template) — opt-in, never written automatically.
- [Working rules](../AGENTS.md) and [plan / decisions](../plan.md) — repository-side context, not vault files.
- [Project README](../README.md) — status tables and entry points.

Every link above is relative to this file or to the repository. If a link
breaks, fix the index rather than leaving a dead pointer.
