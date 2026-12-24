# Phone: widget, bullets, caret, open notes, pinned notes, handles (December 24, 2026)

Branch `claude/keen-mayer-xyjax0`. Synthetic vaults only.

## In a browser

`scripts/web_phone_touch.mjs` runs Chromium as Chrome for Android at 412×915, with touch. The on-screen keyboard is only its height. It passes 26 of 26, in light and with `--dark`; on `main` before the change (`4314140`) 8 of the 26 fail. Checks that pass on both are guards.

| Request | Check | Before | After |
| --- | --- | --- | --- |
| Widget 1×2 | `scripts/android_capture_test.sh`: one cell wide, two high, both buttons in both shapes | fails | passes |
| Bullets and numbers level with their text | bullets, numbers and boxes stand on the first line of their text | fails, 9 px off beside a link | passes |
| Caret always in sight | low in a daily note; a new line inside a long block; a slide to the caret that something stops halfway | fail | pass |
| | a paste low in a note; the keyboard opens and grows; a picture loads above the caret; writing low in Source | pass | pass |
| Several open notes | several notes stay open, one tap apart; kept for the next start | fail | pass |
| A pinned note opens every time | opened, left with Back, three times | fails at the second tap | passes |
| Larger handle | room for a finger, and a tap on the first letters still places the caret | fails, 15 px wide | passes |

## Causes

- **Bullets.** Every link on the phone had the 44 px height of a button, which pushed its line down but not the bullet, number or box beside it.
- **Caret.** Daily had no room to scroll its last lines above the keyboard. An empty line inside a block has no box of its own, so the place of the caret was not known. A slide to the caret could be stopped by another scroll.
- **Pinned note.** The note was still open behind Home, and opening an open note told the phone nothing.

![Bullets, numbers and boxes](android-phone-2026-12-24/lists-light.png)
![The caret in Daily](android-phone-2026-12-24/caret-daily-dark.png)
![Open notes](android-phone-2026-12-24/tabs-two-light.png)
![Open notes from Home](android-phone-2026-12-24/tabs-home-dark.png)

## Desktop

A note with lists, links, pictures and boxes at 1360×850, in light and dark, is the same to the byte before and after.

## Not tried

No emulator and no phone. The Android package was not built here; the widget's Kotlin was only compiled against the Android 14 interfaces.

To try on a real phone: the widget on the home screen (remove the old one and add it again, or resize it), Gboard and Samsung Keyboard with the caret low in a note, the keyboard's own movement, Back as a gesture, and the handle beside text that is being selected.

## Method

The heavy jobs ran in a session container, without `scripts/run_heavy.sh`, which needs the build desktop. They had the same job and thread limits. One run of the Daily check failed on a build with outdated `.wasm` files while a build ran beside it; the cause was not found, and it has not come back.
