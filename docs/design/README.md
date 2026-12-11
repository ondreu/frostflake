# Frostflake design kit

Author-approved revision 3, December 10, 2026. Visual contract, not production implementation.

Read [Principles](PRINCIPLES.md), [Foundations](FOUNDATIONS.md), [Components](COMPONENTS.md), [Patterns](PATTERNS.md), [Accessibility](ACCESSIBILITY.md), [Brand](BRAND.md), [Checklist](CHECKLIST.md) and [QA](QA.md).

Open [standalone reference](examples/standalone.html) offline, or serve the repository root with `python3 -m http.server 8000` and open [interactive examples](examples/index.html). The kit is the sole active visual and interaction reference. The UI review records approved behavior; update it when an approved design changes that behavior. Design the desired experience first, then adapt the implementation. Use shared semantic tokens and existing local fonts. Synthetic examples do not implement persistence, sync or security.

For every UI change follow [Workflow](WORKFLOW.md) and update [Coverage](COVERAGE.md) as applicable. The complete app mock is temporary; retain isolated examples after production acceptance. [Snowbox](../../scripts/fixtures/snowbox/README.md) is the reusable fixture seed and future sample vault.

[Supplemental interaction states](examples/interaction-states.html) are isolated visual proposals for missing states; review before adopting new patterns.
