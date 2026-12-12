# UI change workflow

Applies to every UI change, not just the December redesign. Scale the evidence to the change; a typo does not need a full screenshot matrix.

## Design first

The desired user experience drives the functionality, not the existing component tree. Begin with the user's goal, a clear default interaction, and the intended responsive design. The current implementation is evidence of capabilities and technical constraints, not a visual or interaction contract. Do not retain obsolete controls merely because they exist. Most current capabilities were requested deliberately. Retain them by default; simplify or relocate their controls, and combine overlapping interactions only where the full capability remains available and discoverable. Extend or replace functionality only when justified by the approved experience. Favor proportionate changes and reuse working code; do not refactor the core or APIs merely for stylistic consistency. Removing, materially restricting or changing the purpose of an existing capability requires explicit author approval, even when the reference omits it. Changes to feature scope and consequential behavior need explicit approval; do not silently remove capabilities or claim that a mock works. Preserve local-first operation, format compatibility, byte preservation, permission boundaries, security, accessibility and recovery. Refactor core/host contracts when needed, with coordinated changes and regression tests; never bend those safety invariants to fit a mock.

1. Define the intended user journey and design, including meaningful states and mobile behavior. Review existing design rules and user decisions; for a bug restoring an approved contract no new design is needed.
2. Compare the desired design with current capabilities and document gaps, including which functions to retain, reshape, add or retire. Update the isolated interaction example and behavioral spec when the user approves a changed pattern. Treat implementation constraints as problems to solve, not reasons to copy the old interface. Coordinate changes to core/host APIs with their owners.
3. Implement in shared UI, with responsive desktop/mobile behavior, semantic tokens, keyboard/touch support and English i18n defaults. Avoid duplicating host-specific components.
4. Exercise a fresh copy of Snowbox or a focused fixture. Test behavior, persisted bytes where relevant, and permission/error states. Keep existing targeted regression fixtures.
5. Capture real rendered app screenshots and relevant reference examples under matching theme, density, viewport, state and content where possible. Inspect differences, correct regressions, repeat. Reference mock content and production data need not be pixel-identical; do not use blind whole-screen pixel equality as a gate.
6. Run targeted tests and required repository gates under the existing resource policy (run_heavy.sh). Report actual results, screenshots and unverified states. Update coverage and plan as appropriate; merge through the coding agent's normal CI gate.

## Visual evidence

Default desktop 1440x900; narrow desktop 1280x720; phone 412x915 and narrow 360x800. Tablet when affected. Both Glacier themes and both densities for affected shared components; representative combinations, not the Cartesian product. Include focus, empty, loading, failure, read-only and reduced motion where relevant. Freeze test time where supported; wait for fonts and application readiness. Avoid real credentials, vault data and recovery words in captures. Store generated evidence under test-results, not committed screenshots by default. Native Android/Linux checks remain necessary for touch, IME, window chrome and platform-specific behavior.

## Retire the migration mock

The complete desktop/mobile HTML and standalone reference are temporary redesign aids. Retain them until the relevant production screens pass acceptance, then remove the full-app mock pages, navigation and unused mock-only code together. Keep small component, foundation, motion and isolated interaction examples, plus normative rules and Snowbox as the durable reference. Do not remove examples required for still-pending work. Record the retirement in plan.md; Git history preserves the old mock. The production app, not an aging duplicate shell, becomes the comprehensive demo.

## Authority

AGENTS.md defines agent rules, plan.md owns current work and ordering, UI spec/review record approved behavior, the design kit owns visual and interaction contracts. When a new approved design changes behavior, update the affected spec/review in the same change; resolve contradictions explicitly. COVERAGE.md is an evidence index, not a second implementation plan.
