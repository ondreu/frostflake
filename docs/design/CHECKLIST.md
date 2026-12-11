# UI acceptance checklist

Use for every UI change. Mark only items actually verified; explain N/A and failures. Follow repository test/CI rules. Do not claim completion on code inspection alone.

## Design-first acceptance
- [ ] Start from the intended user journey and approved interaction, not the existing layout or APIs.
- [ ] Preserve deliberately requested capabilities by default, including those absent from the mock; use progressive disclosure rather than removal.
- [ ] Explain proportionate changes and obtain explicit author approval before removing, materially restricting or changing the purpose of a capability. Update behavior documentation for approved changes.
- [ ] Protect data integrity, format compatibility, local-first operation, permissions and recovery throughout any refactor.
- [ ] Distinguish approved design targets from implemented and verified functionality.

## Design consistency
- [ ] Use shared semantic tokens; no hardcoded UI colors (except brand/user content).
- [ ] Reuse shared components, icon registry and state rules.
- [ ] Follow approved spacing, typography, radii, elevation and 8px panel gaps.
- [ ] Both Glacier themes; Comfortable and Compact density; independent UI/editor text settings.
- [ ] Optical centering of labels and icons, tabs, search controls, and balanced padding.
- [ ] New theme requires only a theme module, not component edits.

## Interaction
- [ ] Self-explanatory interface, sensible defaults, obvious next step, plain words.
- [ ] All relevant states; no hover-only action; no approximate icon substitutes.
- [ ] Prefer undo for reversible work; confirm consequential operations; truthful statuses.
- [ ] Preserve context and local data; adapt to existing vault conventions and explicit consent.
- [ ] Keep advanced functions available without clutter; no brand name in ordinary shell.

## Responsive layout
- [ ] Actual Linux desktop, web, phone layout; Android emulator where touch matters, per UI review.
- [ ] Both themes/densities, narrow and wide, enlarged text, long labels, local scrolling.
- [ ] Discoverable panel restoration, direct resize and saved per-device widths.
- [ ] Edge-to-edge workspace (Graph, Canvas, Excalidraw, Grid); readable/full document width independent.
- [ ] Mobile safe areas, keyboard, touch and back navigation.

## Accessibility and motion
- [ ] WCAG 2.2 AA contrast; actual composite colors and semantic states.
- [ ] Keyboard and focus visibility, return focus, accessible names/roles, screen reader checks.
- [ ] Adequate nonoverlapping targets; no color-only meaning.
- [ ] Reduced motion, interrupted transitions, actual input unaffected; smooth caret 100ms only when safe.
- [ ] Loading/empty/error/disabled handled distinctly; real progress, no fake delay.

## Localization and delivery
- [ ] All repository material, UI default strings and new i18n keys in English; do not translate additional locales during frontier-agent implementation.
- [ ] Plan localization before release; delegate bulk translations to a low-cost subagent when available, preserve placeholders/plurals and review in context.
- [ ] Follow UI review/spec and approved design references; no stale duplicate specs.
- [ ] Run the six required CI jobs (check, web, desktop, docker, windows, supply-chain) and relevant repo tests; report exact commands, results and remaining blockers.

## Visual QA (mandatory)
- [ ] Render actual UI, not merely inspect source.
- [ ] Capture and inspect screenshots in light and dark, desktop and phone, alongside reference; inspect both densities and key interaction states.
- [ ] Visually inspect overflow, clipping, alignment, text sizing, spacing, focus, selection, loading, empty and error states.
- [ ] Observe motion and reduced-motion behavior in browser/application; verify no content jumps or delayed input.
- [ ] Correct defects and repeat verification before merging. Document deviations and seek author agreement for design changes. Do not merge an unreviewed new visual contract.

## Final UI review gates

- [ ] Verify desktop Files/Tags/Objects, native task fields and Matrix, Mermaid Visual/Source, unboxed embedded Base, and AI vertical resize.
- [ ] Verify phone task list density, Properties editing, Bases and distinct AI message styles.
- [ ] Visually inspect both Glacier themes at desktop and phone sizes; inspect actual screenshots, not just code.
