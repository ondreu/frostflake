# Accessibility

Target WCAG 2.2 AA across supported platforms and every factory theme. This is an acceptance goal, not a claim of certification. Test real implementation; prototypes are not a substitute for assistive-technology testing.

- Normal text >= 4.5:1; large text >= 3:1 (WCAG large text definition, not arbitrary headings). Meaningful non-text boundaries, icons and focus indicators >= 3:1 against adjacent colors where required. Decorative dividers can be subtle. Never use color alone.
- Use `--color-accent` for fills, `--color-on-accent` for their labels, `--color-accent-ink` for text and `--color-focus` for focus. Light icy fill alone is not a sufficient boundary; use a contrast-safe stroke where control identification requires it. Selected states also have text, indicator or semantics. Neutral inputs with low-contrast surface differences get `--color-border-strong`. Use muted rather than faint on the strongest pressed surface, especially Dark surface-4; disabled controls may be exempt but must not be the only source of information. Brand logo and purely decorative snow are exempt, not essential copy. Syntax colors must be checked against code surfaces. See the review contrast matrix for tested combinations.
- Keyboard: logical tab order, visible focus (`:focus-visible`), no traps except correctly managed modal focus, Escape and focus restoration. Arrow navigation in tabs/menus, Enter/Space activation, alternatives to dragging/resizing. Distinguish selected/focused/pressed. Do not rely on hover for access.
- Screen readers: use semantic headings, buttons, form labels, tablist/tab/tabpanel, menu/listbox where behavior matches, expanded/selected/checked, named icon-only actions, live status for meaningful completion/errors. Decorative SVG hidden from accessibility tree; graph/canvas accessible alternatives. Test with platform AT. Avoid over-announcing progress.
- Touch: aim 44–48 CSS px, keep hit targets nonoverlapping and respect safe areas. Desktop targets generally 32px or larger, compact rows 28px; WCAG 2.2 minimum target criteria still apply. Larger text and zoom (200%, reflow at 320 CSS px where applicable) must not clip controls; two-dimensional data views may scroll locally.
- Motion: system reduced motion or user setting disables decoration, transitions and smooth caret; no flashing. Preserve actual input and selection/IME. Provide meaningful status without motion. Animated welcome snow can be stopped and never delays interaction.
- Error and consent: describe consequence with plain language, provide repair action, don't hide data-loss risk. Support undo when reliable. Never announce success prematurely.

## Verification

Check both themes, both densities, all meaningful states, keyboard traversal, focus visibility, larger fonts, 320px layout, real touch/safe areas, screen reader and reduced motion. Check colors with actual composited backgrounds, including selection/hover/pressed, semantic tints, SVG controls, code and user theme imports. Theme import/validation must identify missing tokens and failing required contrast pairs without silently altering the original theme. Require explicit acceptance of the final production UI after fixes. A static contrast test only covers specified pairs, not all rendered interactions.

## Review-specific interactions

Verify rounded-square task checkbox semantics, compact metadata menu keyboard navigation, horizontal AI separator with Up/Down resizing, and focus management in the mobile Properties surface. Mobile task chips may use compact visuals only if accessible interaction targets or equivalent accessible editing paths are retained.
