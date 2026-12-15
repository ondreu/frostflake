# Grid fix browser measurements (Chromium, production CSS from this checkout)

Harness: `test-results/grid-fixes/{before,after}` CSS copies live under
`/opt/data/cache/scratch/grid-evidence/`. Views are 1440x900 and 412x915,
Glacier Light/Comfortable and Glacier Dark/Compact. These are CSS/DOM
harness renders of the production styles, not full-app screenshots.

| case | before | after |
| --- | --- | --- |
| empty row height, light/comfortable desktop + phone | 13 px vs filled 34 px | 38 px = filled 38 px |
| empty row height, dark/compact desktop + phone | 13 px vs filled 34 px | 34 px = filled 34 px |
| note-table column widths before / during / after edit | 69.8 / 212.5 / 69.8 px (unstable) | 259 / 259 / 259 px desktop, 184 / 184 / 184 px phone (stable) |
| centre hit of empty cell | cell hit, 13 px tall | cell hit, 38 px tall |
| centre click starts editing | old input focused in cell | TD itself focused, `contentEditable=true`, no input |
| full-grid toolbar width vs pane width | — | 1424/1424 px desktop, 386/386 px phone, both themes/densities |
| full-grid tool buttons present | — | Undo, Redo, Sort, Filter, Add row, Add column, Column type, Formula, Freeze first column, Delete row or column |

Screenshots: `test-results/grid-fixes/{before,after}-{light-comfortable,dark-compact}-{desktop,phone}.png`
and `test-results/grid-fixes/after-toolbar-*.png`.
