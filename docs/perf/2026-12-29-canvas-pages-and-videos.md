# A canvas with web pages and videos (December 29, 2026)

Measured in a session container with 4 cores and no graphics card: `main` at
`4ae32e6` before, this branch after. Frames per second over a gesture of 90 steps at
60% zoom, on 15 and on 1,000 cards (a third of them pictures). "Live" has two
web pages and two videos in view, one of them playing. Linux: the real window under
Xvfb, debug build, `scripts/desktop_canvas_speed.mjs`; the builds took turns, and each number is
the median of 2 to 5 runs. Repeated runs differ by some 20%.

| Linux (WebKitGTK), before → after | Pan | Zoom | Drag a card |
|---|---|---|---|
| 15 cards | 26 → 27 | 14 → 13 | 20 → 21 |
| 15 cards, live | 14 → 20 | 9 → 8 | 15 → 16 |
| 1,000 cards | 27 → 27 | **2 → 11** | 17 → 18 |
| 1,000 cards, live | 20 → 15 | 9 → 7 | 14 → 13 |

| Chromium, before → after | Pan | Zoom |
|---|---|---|
| 15 cards | 60 → 60 | 60 → 60 |
| 15 cards, two videos, one playing | 60 → 60 | 59 → 58 |
| 1,000 cards | 59 → 60 | 55 → 53 |
| 1,000 cards, two videos, one playing | 59 → 60 | 53 → 53 |

**What became faster.** The board counted as at rest 120 ms after its last move. On a
slow machine one frame takes longer than that, so the board was painted anew, for
about 500 ms, between two steps of the hand, which made the next frame late as well. A
zoom of 1,000 cards went at 2 frames a second for this alone. The rest now counts from
the frame that shows the last move.

**What is slower.** 1,000 cards with a video that plays, in the Linux app without a
graphics card. The same board with its videos paused takes 92 ms for a step of a zoom,
against 101 before, and 47 ms for a step of a pan, against 43. While a video plays WebKit
draws the window again for each of its pictures, and here that is the processor's work,
which it has no room left for. Removing the round corners, the clipping or the pages
changed nothing. Whether anything is left of it with a graphics card was not measured.
Before, the board gained its speed from being painted at 100% and enlarged: that is
the blur this change removes.
