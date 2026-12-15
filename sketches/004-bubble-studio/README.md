## Variant: Bubble Studio (004)

### Design stance
Capacities' "a sheet of paper on a desk": every region is its own rounded panel
floating on a calm canvas. The document is the largest, brightest bubble; chrome
never touches it.

### Key choices
- Layout: 48 px top-bar bubble · sidebar bubble · document bubble · context bubble;
  10 px gaps, 12 px outer margin. All panels have 18 px radii.
- Colour: **grey canvas (#E8E5DF) with a teal accent (#127A72)**; light panels are a
  dirty white (#FBFAF7), not pure white. Dark is a grey-black canvas with panels
  separated by lightness, and the accent brightens to #5CC2B4.
- Separation: no border lines between regions — gap + soft shadow + a slightly
  darker canvas do the work. Every action is a pill; tags are rounded chips.
- **Resizable:** drag the invisible grip on either side of a panel (a teal bar
  appears on hover). Sidebar 200–360 px, context 240–420 px.
- **Collapsible:** the top-bar panel icon collapses the sidebar to a 64 px icon
  rail; the context panel has an explicit close and reopens from a "Context" pill
  in the document header.
- **Editor toolbar:** formatting lives in three pill groups above the document
  (block type, inline format, blocks) plus Cite / Link on the right; the block
  picker is a bubble dropdown.
- **Settings:** a 880×600 floating window with an Appearance / Editor / Vault /
  Sync / Agents / Keyboard nav. Appearance exposes theme, accent swatches (teal
  default), canvas tone, shadows and a mini preview; Vault exposes the profile
  presets and the two plan sliders.
- **Agent panel:** the FAB or the “Ask Hermes” button opens a panel in the right
  column. With Context visible the column splits 50/50; with Context hidden the AI
  panel takes the whole column. The panel carries scope/permission pills, a run
  history button, an Attach / Cite / Search / Tools row, a Tools menu (search vault,
  create note, append task, review changes, run batch) and an input with attach + send.
- Theme and accent are applied on `<body>`, so overlays (chat, settings, palette)
  follow the same theme.

### Trade-offs
- Strong at: calm focus, modern feel, clear "document is the hero" hierarchy, and
  an explicit affordance for every panel.
- Weak at: three columns need ~1200 px; splitting the right column halves the
  Context panel, which then scrolls; all-panel separation costs ~20 px of usable width.
- Softness can read as less "pro" for heavy keyboard work; density is lower than
  the dark Workshop variant.

### Best for
The default shell when the target is "modern, rounded, separated windows" with
the document at the centre.

