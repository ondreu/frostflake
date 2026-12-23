# Phone: writing, moving blocks, Back, status bar (December 23, 2026)

Branch `claude/cool-thompson-ohod3s`. Synthetic vaults only.

## In a browser

`scripts/web_phone_touch.mjs` runs Chromium as Chrome for Android: its user agent, touch, and composition events over CDP. The on-screen keyboard is only its height. The first eleven checks were run on the build before the change, where ten fail; the eleventh, that a tap on a handle opens its menu and a swipe moves nothing, is a guard and passes on both.

| Request | Check | Before | After |
| --- | --- | --- | --- |
| Caret above the toolbar and the keyboard | the caret stays above the toolbar and the keyboard | fails | passes |
| Enter with every common keyboard | as a line end as text; as a key over an open composition; as a key after the word; as an unidentified key and a line end | fail | pass |
| The toolbar slides up | the toolbar slides up | fails | passes |
| Holding a handle moves the block | holding a block's handle picks it up and moves it | fails | passes |
| Back the way I came, then Home | Back goes the way it came, then Home, then out | fails | passes |
| Hearth under the status bar | Hearth keeps clear of the status bar | fails | passes |
| No line width on the phone | the phone's settings have no line width | fails | passes |

Added later and not run on the old build: one Enter on an iPhone is one Enter; Back returns to the tab a note was opened from. The second Back that leaves the app exists only in the Android app and has a unit test (`phone-way.test.ts`).

What the keyboards send is taken from the events they are known to send: no keyboard was typed on.

![The caret above the toolbar](android-phone-2026-12-23/caret.png)
![A block held by its handle](android-phone-2026-12-23/block-held.png)
![Hearth below the status bar](android-phone-2026-12-23/hearth.png)
![The phone's Editor settings](android-phone-2026-12-23/settings-editor.png)

## In the emulator

Android 16, app built from `28a03b2`, in a session container without hardware acceleration.

What was seen: the app starts, opens the synthetic vault and draws Home. Nothing more.

![Home in Android 16](android-phone-2026-12-23/android-home.png)

**None of the fixes is confirmed there.** Android was too slow to give the app's window focus, so no touch reached it. Not tried: the caret, typing on Gboard, the toolbar's slide, moving a block, Back. Hearth was opened, but Android showed no status bar, so it proves nothing.

- WebView crashed at first because the emulator's software processor computes `phaddd` and its relatives wrongly when both operands are the same register, which breaks WebView's checksums. Corrected in a private copy of the emulator; not a fault of the app.
- The build had longer time limits in private copies of wry and tao, because of the slow emulator. They are not in the repository.
- Seen on the way, not changed: while a vault is still opening, Home calls it "Read-only" and leaves out Inbox. Here that lasted at least several seconds.

An emulator with hardware acceleration, or a phone, is needed for the rest.

## Not tried on a real phone

Everything above. In particular: Gboard, Samsung Keyboard and SwiftKey (only their known events were simulated), how smoothly the toolbar slides, the vibration when a block is picked up, the phone's own long-press menu, and an iPhone.
