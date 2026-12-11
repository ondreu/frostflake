# UI change workflow

Applies to every UI change, not just the December redesign. Scale the evidence to the change; a typo does not need a full screenshot matrix.

1. Read the affected design contract, UI spec and review, then inspect the existing shared implementation and coverage row. Preserve core contracts, write permissions, byte preservation and working functionality. Identify scope and missing states before coding.
2. For a new or changed visual pattern, update the relevant component/interaction example and normative design rule first. Do not copy the full prototype into production. For a bug that restores an existing contract, no design change is needed.
3. Implement in shared UI, with responsive desktop/mobile behavior, semantic tokens, keyboard/touch support and English i18n defaults. Avoid duplicating host-specific components.
4. Exercise a fresh copy of Snowbox or a focused fixture. Test behavior, persisted bytes where relevant, and permission/error states. Keep existing targeted regression fixtures.
5. Capture real rendered app screenshots and relevant reference examples under matching theme, density, viewport, state and content where possible. Inspect differences, correct regressions, repeat. Reference mock content and production data need not be pixel-identical; do not use blind whole-screen pixel equality as a gate.
6. Run targeted tests and required repository gates under the existing resource policy (run_heavy.sh). Report actual results, screenshots and unverified states. Update coverage and plan as appropriate; merge through the coding agent's normal CI gate.

## Visual evidence

Default desktop 1440x900; narrow desktop 1280x720; phone 412x915 and narrow 360x800. Tablet when affected. Both Glacier themes and both densities for affected shared components; representative combinations, not the Cartesian product. Include focus, empty, loading, failure, read-only and reduced motion where relevant. Freeze test time where supported; wait for fonts and application readiness. Avoid real credentials, vault data and recovery words in captures. Store generated evidence under test-results, not committed screenshots by default. Native Android/Linux checks remain necessary for touch, IME, window chrome and platform-specific behavior.

## Retire the migration mock

The complete desktop/mobile HTML and standalone reference are temporary redesign aids. Retain them until the relevant production screens pass acceptance, then remove the full-app mock pages, navigation and unused mock-only code together. Keep small component, foundation, motion and isolated interaction examples, plus normative rules and Snowbox as the durable reference. Do not remove examples required for still-pending work. Record the retirement in plan.md; Git history preserves the old mock. The production app, not an aging duplicate shell, becomes the comprehensive demo.

## Authority

AGENTS.md defines agent rules, plan.md owns current work and ordering, UI spec/review own behavior, the design kit owns visual contracts. COVERAGE.md is an evidence index, not a second implementation plan.
