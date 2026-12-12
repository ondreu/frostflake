## Variant: Daylight Workshop (003)

### Design stance
Capacities' surface and typography, SolidCraft's structure without the ribbon.
Calm where you read and write, precise where you navigate and inspect.

### Key choices
- Layout: 46 px top bar (vault, breadcrumb, command) · document tabs · 236 px left
  panel · editor sheet · 278 px inspector · 28 px status bar.
- Navigation: segmented **Files / Views** — the same vault profile switch the plan
  requires (flat → saved views, folders → tree, mixed → both).
- Inspector: Links / History / Agent tabs; properties, backlinks, outline, revisions.
- Agent: a dismissible "Hermes changed this note" banner, reviewable from the note.
- Typography: Inter 15.5 px prose inside a 700 px white sheet; mono for revisions.
- Colour: cool light grey chrome (#EEF0F2), white paper, spruce accent, small chips.

### Trade-offs
- Strong at: serving both flat and folder vaults; writing without losing structure;
  agent changes visible at the point of use.
- Weak at: more chrome than variant 1 (66 px of bars), and the banner can become
  noise if agents write often — it needs a per-client "quiet" policy.
- No ribbon: commands live in ⌘K and a contextual toolbar (not drawn here).

### Best for
The default product shell: a local-first vault that is edited by a human on desktop
and by agents over MCP, with mobile/web following the same navigation model.
