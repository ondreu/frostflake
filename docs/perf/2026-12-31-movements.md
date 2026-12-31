# Movements in the Linux app (December 31, 2026)

Panels, menus, dialogs and scrolling felt choppy in the Flatpak on a small
laptop, and smooth in a browser on the same laptop.

Measured in a session container with 4 cores and **no graphics card**: the real
app (WebKitGTK 2.52.6, X11, software OpenGL), with the page's thread held to a
quarter of a core (4 times slower), on a synthetic vault with a long note.
Pictures are counted where WebKit hands them to the window, not by the page's
own frames: an accelerated movement goes on while the page is busy. Before is
`main` at `fe574f7`.

## The user's recordings

30 pictures a second, looked at one by one; Hearth only. The loss is stated in
frames of 60 Hz.

| Movement | App | Browser |
|---|---|---|
| Left panel opens | twice one picture is shown again in the middle, then a jump: about 2 frames lost each | even |
| Right panel closes | once a jump from 13 to 74 ms of the way: about 3 frames lost | even |
| Every panel | the first picture is often 30–65 % of the way | starts near the beginning |
| Scrolling by wheel | each notch is a push of its own: 48, 36, 16, 47, 35, 29 pixels a picture | one bell: 7, 24, 44, 65, 59, 41, 13 |

At 30 pictures a second a single lost frame of 60 Hz cannot be seen, so these
are lower bounds.

## Cause

1. **Movements changed sizes.** `width`, `flex-basis`, `max-width`, `height` and
   `display` were animated, so the page's thread had to lay out, paint and hand
   over each picture. A closing panel broke the note's lines anew.
2. **The clock ran before the first picture.** A movement of 100–240 ms was over
   while the page still worked out its style and layout. That is why the whole
   way was often not seen at all. This holds for `transform` and `opacity`, too.
3. **Each start had the style of the whole note worked out** (up to 437 ms at
   2880x1800): custom properties on the window that every word inherits,
   `:not(:has(…))` rules over the page, `caret-color` and `cursor` changed on a
   large ancestor.
4. **Moved by a plain style, WebKit paints a thing anew** each time, and a
   blinking caret inside a moving layer takes it off the fast way.
5. **A blurred backdrop** (the library of cards, the graph's tools): with the
   embers behind the library a picture cost the software renderer 515–544 ms
   with it and 119–121 ms without, three times in turn.

Not the cause, as far as it can be told here: the Flatpak asks for the graphics
card and Wayland, nothing of ours switches acceleration off. Masks on Hearth's
cards could not be measured: no card there was long enough to scroll.

## What changed

Everything has its new size at once and is laid out once; the way there is a
`transform` and `opacity` on the browser's own clock. A movement stands at its
start until its first picture is out (`holdStart`, `playTogether` in
`motion.ts`; `movement.ts` does it for the style sheets). An edge in the hand
moves a picture; the page is laid out when it is let go.

## Every movement, 4 times slower, beside a long note

Pictures the window got during the movement, 1150x500, two or three runs. A
short movement needs 7–15 for 60 Hz. Lost: without what the software renderer
itself took.

| Movement | Before: pictures | After: pictures | After: lost |
|---|---|---|---|
| Left panel closes | 6, 0, 0 | 14, 14, 16 | 0 |
| Left panel opens | 2, 0, 5 | 13, 15, 15 | 0 |
| Right panel closes | 0, 0, 0 | 13, 15, 15 | 0 |
| Right panel opens | 1, 1, 1 | 15, 15, 15 | 1, 0, 0 |
| Menu of New | 1, 0 | 7 | 0 |
| View options | 3, 4 | 7, 6 | 0 |
| Insert | 0, 0 | 10, 6 | 0 |
| Block style | 0, 0 | 5, 7 | 0 |
| Command menu opens | 1, 5 | 17, 15 | 0, 1 |
| Command menu closes | no movement | no movement | – |
| Switch vault (dialog) | 13, 13 | 15, 15 | 0, 1 |
| Deep search (fades) | 4 | 3 | 0 |
| Properties unfold and fold | no movement in WebKitGTK | 8, 11, 8, 10 | 0 |
| New tab (fades) | 5, 2 | 3, 3 | 1, 0 |
| Tab closes | with the page | with the page | 1, 1 |
| Settings open (fades) | 9, 5 | 17, 4 | 0 |

The first menu of New ran into the opening of the page and is left out.

By hand, and in the page:

| Movement | Before | After |
|---|---|---|
| A side panel's edge dragged | lines broken 12 times, style of the page 14 times | once each, when it is let go |
| The AI dock's edge dragged | laid out in 10 heights, longest stall 663 ms | 2 heights, longest stall 269 ms (at the start) |
| Canvas, the board dragged | 250–317 ms of style at the start | 76–133 ms |
| Scrolling over a note | the block under the pointer lit up and the note was painted again: 6.6 million pixels | about 1 million |
| Hearth, a card in another size | `width` and `height` each frame | its size at once, `translate` and `opacity` |
| Phone: a sheet between half and full, the writing tools | `height` each frame | its size at once, `translate` |
| Phone: a sheet in the hand | a render of React per move | none |
| Phone: pages, sheets of Add and More, scrolling | nothing laid out | the same |
| A lifted block, rows of a list, arrows and cards on the canvas | `transform` | `transform`, from the first picture |

At 2880x1800 at 2x, a panel (one toggle): style 285–391 → 71–330 ms, layout
129–311 → 117–148 ms. The rest of such a toggle was software compositing, 75–124
ms a picture, which says nothing about a graphics card.

## Where the goal is not met

The goal was no more than one lost frame at 60 Hz with the processor 4 times
slower. Every panel, menu, dialog and fold above meets it. These do not:

- **Opening a page.** While a long note, the graph or a large canvas is first
  built, fades beside it miss pictures: about 10 for the note, 8–19 for canvas
  and graph on the first opening. That is loading, not a movement, and this
  change does not make it faster.
- **The wait before a movement.** At 4 times slower 0.4–0.8 s pass between the
  click and the first picture of a panel, 0.6 s for the command menu: one style
  and one layout of the page. The movement is whole after that, not sooner.
  A modal dialog makes everything behind it inert, and the browser tells each
  element of the page once.
- **The wheel.** WebKitGTK gives each notch a push of its own; an empty page
  does the same. Three ways to smooth it in the app lost more pictures than they
  gained, so none is in.

## Not measured

A graphics card, Wayland, the packaged Flatpak, a fractional scale, a screen
above 60 Hz, the user's laptop, a real phone. The numbers for compositing are
those of a software renderer. The recorder below is for that.

## The recorder

Settings, About, "Does something move unevenly?", Record: up to 30 seconds, then
a text file with each movement, the times between its pictures (in the Linux app
those the window got), when the page was busy, the renderer, scale, refresh rate
and whether the graphics card is in reach. Each movement is named by one of a
fixed list of words; no text, name or path is read.

## Checks

- `scripts/web_movement_probe.mjs`: fails when a movement animates what is laid
  out, lays the note out more than once, or works out the page's style more often
  than it must. On the build before, 4 panel movements and 3 edges fail; with one
  bad rule added it fails, too.
- `packages/ui/tests/movement-css.test.ts`: reads every style sheet for the same.
- `scripts/web_movement_recorder_probe.mjs`, `movement-report.test.ts`.
