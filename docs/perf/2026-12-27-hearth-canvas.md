# Hearth's first view and large canvases (December 27, 2026)

Measured in a session container with 4 cores and no graphics card, on built
web apps: `main` at `3c43f91` before, this branch after. Synthetic vaults. The
numbers are medians, or frames per second over a gesture of 60 steps.

## Hearth

Four starter cards over 300 notes with tasks, Chromium. Milliseconds from the
opening of Hearth, or from the first frame with cards when the app starts.

| | Before | After |
|---|---|---|
| Hearth opened again: every card shows something | 224 | 81–91 |
| the first card can be used | 217 | 93–102 |
| all cards can be used | 319 | 173–190 |
| App start: every card shows something | 366 | 159–163 |
| the first card can be used | 371 | 153–156 |
| all cards can be used | 519 | 391–403 |

With the processor slowed down 4 times (5 runs): opened again 363 → 178, 363 → 204
and 540 → 363; at a start 598 → 244, 601 → 244 and 1,056 → 896.

Where the time went, for each card: 30–140 ms of reading one thing after the
other, 90–115 ms to load the sandbox (2.1 MB of script, with the interpreter
inside it as text, parsed and compiled anew for each card), about 60 ms to set
up and run the card, 50–90 ms for its questions to the vault.

What changed: the interpreter is a file of its own, compiled once, and each
sandbox makes its own instance of it; sandboxes are made ready while Hearth
still reads its layout, and one that waits holds nothing of any page; a card
shows what it last showed in this session, without taking input, until its own
code has drawn. Each card still has a worker of its own, used once, and asks
for the same permissions. **Not faster:** `query.tasks`, which reads all of the
vault's tasks and is now most of what is left at a start.

## Canvas

300 and 1,000 cards, a third of them photographs, the rest text, with arrows.
Frames per second for pan / zoom / drag, before → after, all in one order,
since a gesture is slower after another one.

| | Whole board | At 20% | At 60% |
|---|---|---|---|
| WebKitGTK, 300 | 0/0/4 → 57/24/38 | 0/0/5 → 44/14/19 | 1/3/22 → 41/14/23 |
| WebKitGTK, 1,000 | 0/0/1 → 47/20/31 | 0/0/4 → 17/14/20 | 1/2/26 → 32/12/22 |
| Chromium, 1,000 | 41/40/31 → 57/47/55 | 28/19/59 → 39/24/60 | 52/29/46 → 53/35/53 |
| Phone, 300 | 38/49/22 → 56/59/38 | 32/12/29 → 44/20/36 | 45/16/31 → 55/26/35 |
| Phone, 1,000 | 12/15/11 → 18/31/13 | 11/4/16 → 19/7/22 | 14/9/23 → 20/13/13 |

WebKitGTK is WebKitWebDriver's window with software GL: a step of a pan took
2,806 ms and takes 17 ms (300 cards, whole board), 9,853 → 20 ms with 1,000.
Dragging one card at 60% was not slow before and is as it was. The
phone is Chromium at 412×915 with the processor slowed down 4 times. In Chromium
on a desktop 300 cards were near 60 before (zoom at 20%: 32) and are now (39).
Repeated runs differ by some 20%; the last drag of the phone, 23 → 13, was
15 and 17 → 20 and 18 when repeated in turns.

What cost the time:

- **WebKit made and dropped the board's layer over and over.** The layer came
  with the first step of a move and went at rest, and painting it took longer
  than the 120 ms after which the board counted as at rest. Now it stays. A
  lasting layer is painted at 100% and enlarged, so words were soft at rest:
  so the layer is a camera around the board, and the board in it is painted at
  the zoom of the last rest. Text at rest has the same edges as before
  (7,219 of 7,220 strong steps in one picture at 139%).
- **Blurred shadows, SVG markers and guides as tall as the board** had WebKit
  paint every card again. Cards have a crisp edge instead of a soft shadow,
  arrowheads are shapes, and guides have a layer of their own.
- **Style rules about "any child".** With one `x:has(…) > :not(.y)` in any style
  sheet Chromium works out the style of the whole page again for every element
  that comes or goes: 9,733 elements for one, now 417. A test keeps such rules out.
- **The outline of a chosen card** changed its size with every step of a zoom,
  and Chromium painted the board for it. On the way it now follows roughly.
- Below 20% zoom the words of a card, under 3 points high, are not drawn.

**Still slow:** a zoom in WebKit without a graphics card (12–24 frames per
second, with pauses of 0.4–0.9 s when zooming out brings many cards back, or the
board is painted for its new size), zoom
and drag on a phone with 1,000 cards, and choosing a card among 1,000 (150 ms,
as before). Not measured: the Linux app on a real graphics card, a real phone.

`scripts/web_canvas_speed_probe.mjs` counts what one step has the browser work
out, so that it says the same on a busy machine.
