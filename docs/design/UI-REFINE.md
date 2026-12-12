# UI refinement with Iris

How the user and Iris close the gap between the app and the approved design
draft (`docs/design/examples/`). There are two phases. First, the user writes a
full gap list and Iris fixes as much as she can in one pass. Then they go
through the list item by item with live reload.

## Brief to paste into Iris's chat

```text
/goal Finish the Frostflake UI so it matches the approved design.

Go strictly by the design rules: docs/design/ (README, PRINCIPLES, FOUNDATIONS, COMPONENTS, PATTERNS, WORKFLOW) and the draft in docs/design/examples/ (HTML + reference.css). Copy the draft's values, don't guess them. Both themes, both densities.

1. Audit first, change nothing yet: go through the whole UI against the design rules and common sense, keeping in mind it must be beginner friendly. Send me the findings as a numbered list.
2. Then fix everything: the points I paste below plus your audit findings. If something I ask for has no backend yet, build the UI for it and mark it as prepared; it gets connected later.
3. Then go through it with me one item at a time on the live setup (docs/design/UI-LIVE.md) until it's done.

Push to iris/ui-refine branches; a batch is done when all six CI jobs are green.

My points:
```

## How to report a gap

One message per screen area. Include:

1. A screenshot with numbered marks. On Bazzite, Spectacle (PrintScreen) has
   Annotate for arrows, boxes and numbers.
2. A numbered list matching the marks, one line each: what is wrong and what
   the draft does.
3. The context: desktop or phone, light or dark, which screen, and what was
   open.

## Starting gap list (coding session, December 12, nightly 0f74e77)

This comes from comparing `desktop.html` with the web build of 0f74e77 at
1440x900 on a fresh vault, with the Start here note open in Glacier light.
The user's own list takes precedence.

Bugs that look like design problems:

1. The vault name in the vault card is unreadable: light text on a light
   background, top left. The draft shows the name and "Local vault" clearly.
2. Line breaks inside a paragraph vanish in the rich editor: "edit or
   delete" shows as "edit ordelete" and "Person, Project" as
   "Person,Project". The source has a newline there. A soft break must render
   as a space or a break, never as nothing. This is a real bug: it needs a
   test.
3. "Note loaded." shows as permanent plain text in the tab bar. The draft has
   no status text there; transient status belongs in a quiet toast or the
   status area.

Missing or different from the draft:

4. Toolbar: the draft shows "Paragraph" with a chevron, bold, italic, strike,
   heading, bullet list, task list, quote, link, table, image, undo, redo,
   insert (+) and more (…), in grouped pills. The app shows a native
   "Block style" select and fewer buttons, ungrouped.
5. The breadcrumb above the title (for example "Research / Note") is missing.
6. Tag chips under the title (#research #pkm) are missing. Tags appear only
   in Context.
7. The Pinned section in the sidebar is missing (draft: PINNED above
   EXPLORER).
8. The Context header shows internals (word count, `rev 3830ce2`). The draft
   shows "Research · Note", the title, the path in mono, then
   Encrypted / Synced status. Properties are a clean two-column list (Type,
   Status as a pill, Tags) with "+ Add property".
9. Backlinks in the draft are cards with a title link and a snippet with the
   match in bold. In the app they are a plain list with folder labels.
   Similar notes, with percentages, are missing from Context.
10. Explorer: `.base` files (Books, Ideas, Inbox, …) are listed like notes at
    the top level and Templates comes first. The draft shows folders with
    counts (Research 12, Projects 6, …) and nested notes.
11. The tab bar: the draft has icons per tab type, with Graph as a tab. The
    app shows "Quick access" as a tab, and Graph sits at the bottom of the
    sidebar.
12. Spacing and type: the draft has more air (line height, paragraph spacing,
    panel padding) and stronger hierarchy (title weight, section labels). The
    app is tighter and flatter. Copy the values from reference.css.
13. The shell: the draft's three panels have consistent radii, gaps and panel
    backgrounds. Compare gap widths and panel padding exactly.
14. The AI bar at the bottom right ("AI · Not connected") has no counterpart
    in the draft's workspace. Keep the capability, but match the draft's
    treatment of planned features (quiet, not a permanent bar), or ask the
    user.
