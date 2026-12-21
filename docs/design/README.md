# Frostflake design kit

Revision 9, accepted by the author as the initial UI implementation reference, December 11, 2026. Visual contract, not production implementation.

Read [Principles](PRINCIPLES.md), [Foundations](FOUNDATIONS.md), [Components](COMPONENTS.md), [Patterns](PATTERNS.md), [Accessibility](ACCESSIBILITY.md), [Brand](BRAND.md), [Checklist](CHECKLIST.md) and [QA](QA.md). The right side panel is specified in [side-panel.md](side-panel.md).

Open [standalone reference](examples/standalone.html) offline, or serve the repository root with `python3 -m http.server 8000` and open [interactive examples](examples/index.html). The V9 standalone reference is the primary visual and interaction baseline for the first UI refactor. Use its HTML, CSS and interaction patterns directly; retain existing capabilities. Older component documentation is subordinate where it differs. See [V9 source and build notes](examples/README.md). The UI review records approved behavior; update it when an approved design changes that behavior. Design the desired experience first, then adapt the implementation. Use shared semantic tokens and existing local fonts. Synthetic examples do not implement persistence, sync or security.

For every UI change follow [Workflow](WORKFLOW.md) and update [Coverage](COVERAGE.md) as applicable. The complete app mock is temporary; retain isolated examples after production acceptance. [Snowbox](../../scripts/fixtures/snowbox/README.md) is the reusable fixture seed and future sample vault.

The older [supplemental interaction states](examples/interaction-states.html) are superseded by V9 and must not be used as an implementation baseline.
