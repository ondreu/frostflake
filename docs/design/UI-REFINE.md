# UI refinement with Iris

How the user and Iris close the gap between the app and the approved design
draft (`docs/design/examples/`). There are two phases. First, the user writes a
full gap list and Iris fixes as much as she can in one pass. Then they go
through the list item by item with live reload.

## Brief to paste into Iris's chat

```text
/goal Make the Frostflake UI match the approved design draft, item by item from my gap list.

RULES
- ABSOLUTE: never delete my data, never damage the machines. No firewall,
  network or power changes, no sudo.
- No opencode subagents: do the work yourself.
- The design draft is the authority: docs/design/examples/*.html and
  reference.css. Copy values (spacing, sizes, radii, colours, font weights,
  line heights, icon choice, labels) from the draft's HTML/CSS for the same
  element. Never eyeball from a screenshot alone.
- Use shared semantic Glacier tokens, 8 px gaps, both density modes
  (Comfortable/Compact) and both themes (Glacier light and dark). Use stable
  i18n keys with English defaults for any new or changed text.
- Keep every capability that exists today, even if the draft omits it. Ask me
  before removing or hiding one.
- Work on branch iris/ui-refine-N from current origin/main and push often. A
  batch is done only when all six CI jobs (check, web, desktop, docker,
  windows, supply-chain) are green on its final SHA. The coding session
  merges it.
- Builds and dev servers run only on the Bazzite desktop through ssh-bazzite
  and scripts/run_heavy.sh. Use synthetic vaults only, never my notes.
- Stop the dev server and any browsers when we finish.

PHASE 1: FULL PASS
I attach my gap list (numbered). For each item: find the element in the draft,
make the app match, and note what you changed. Then run scripts/ui_compare.mjs
and send me the side-by-side images (draft left, app right) for every screen
you touched, in both themes, plus a table: item, status (done / partly / needs
my decision), files changed.

PHASE 2: ONE BY ONE
Start scripts/ui_live.sh (see docs/design/UI-LIVE.md) and give me the two URLs.
I open the app and the draft side by side. I name one item; you change it;
the page reloads; I say "good" or what to change. When a few items are good,
commit them with a message naming the items.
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
