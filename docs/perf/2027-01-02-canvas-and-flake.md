# Canvas and Flake on a graphics card (January 2, 2027)

Measured on a desktop with an AMD Radeon RX 6600. The app: WebKitGTK 2.54.3 in
Wayland, a window of 2880x1768, its pictures counted where the window gets them
(`wl_surface.commit`). Flake: Chromium, the processor slowed down 5 times.
Synthetic vaults.

## Canvas in the Linux app, 80 cards

Pauses of more than 25 ms between two pictures, in 2 seconds.

| | Before | Now |
|---|---|---|
| zoom with a mouse wheel, 5 notches a second | 9, of 26–46 ms | none |
| the board moved with a mouse wheel | 10, of 41–64 ms | none |
| pan and zoom without a pause | none near, one of 130 ms when zoomed out 7 times | the same |

1. **At each notch the board was painted anew.** It counted as at rest 120 ms
   after the last step, and a new zoom has all of it drawn sharp. It now waits
   450 ms after a zoom (`REST_ZOOMED`); moving it paints nothing.
2. **A glide was over before the next notch.** It now slows down without an end
   in sight of the eye, and the next notch adds to it.

## Flake

Notes, links and arrows are drawn by the graphics card (`graph-gl.ts`): their
places go there once for each step of the notes, a pan or a zoom is four
numbers. Names are drawn once and then moved. Without a card, or when five
pictures in a row take it more than 14 ms, the page paints as before.
`scripts/web_graph_card_probe.mjs` compares the two pictures.

Time between two pictures with 6,000 notes, ms, middle / longest:

| | Painted | By the card |
|---|---|---|
| settling | 17 / 33 | 17 / 17 |
| pan | 17 / 17 | 17 / 17 |
| zoom | 17 / 67 | 17 / 50 |
| a note dragged | 17 / 383 | 17 / 17 |

The painted picture was also older than the notes: it was moved and enlarged
until the next one was ready. The card shows each step.
