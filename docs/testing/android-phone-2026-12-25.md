# Phone: touch in the block menus, dictation, tasks widget (December 25, 2026)

Branch `claude/adoring-feynman-4i3rtn`. Synthetic vaults only. In a session container, with the heavy-job limits of `AGENTS.md` set by hand, because `scripts/run_heavy.sh` needs the build desktop.

## Touch, in a browser

`scripts/web_phone_touch.mjs` runs Chromium as Chrome for Android at 412×915, with touch. The on-screen keyboard is only its height. All checks pass in light and with `--dark`; on `main` before the change (`c13050e`) the new ones fail.

| Request | Check | Before |
| --- | --- | --- |
| Turn into and the slash menu scroll | a finger scrolls, a tap chooses | Turn into closes at the first movement; the slash menu takes the block under the finger at once |
| Slash menu whole above the keyboard | measured in a short and a long note, with two keyboard heights | runs under the toolbar and the keyboard |
| All blocks like the insert sheet | same sheet, rows and way back; a choice lands under the text | opens the slash menu |
| Scrolling opens no keyboard | swipes that start on text, on a handle, in the margin and below the last block | a swipe below the last block starts writing |
| Larger handle, same look | touch area 35 px wide, icon 16 px | 23 px |

Causes: menus and the empty space below a note acted when the finger came down, not when it was lifted without having moved (`packages/ui/src/tap.ts`); a handle refused to let a swipe scroll; the slash menu was placed by the window's height, without the keyboard and the toolbar.

Found and fixed on the way: **Quote** in the slash menu inserted nothing, on every platform, and so did several entries of the desktop toolbar's "All blocks…".

![Slash menu](android-phone-2026-12-25/slash-menu-light.png)
![All blocks](android-phone-2026-12-25/all-blocks-dark.png)

## Tasks widget

- `apps/desktop/src-tauri/src/task_widget_tests.rs`: which tasks are listed; a tick changes its line only, CRLF kept, and leaves the version before it; the tick taken back; two quick taps; the note changed in between (nothing written); another notebook opened in between; a read-only notebook; a repeating task and a task object.
- `crates/pkm-vault-fs/tests/seen_task.rs`: `Vault::edit_seen_task` finds the task after a change around it and refuses twins, gone and changed tasks.
- What a tap opens in the app (task, new task, a task that is gone), light and dark, in the phone-sized browser with a stand-in for the widget.

![The tapped task](android-phone-2026-12-25/widget-task-light.png)

## Native code

- `scripts/android_kotlin_test.sh`: where dictated words go, which recognizer is used and that nothing is sent before the user agreed, dates, and how many rows have room.
- `scripts/android_capture_test.sh`: manifest, permissions, layouts, and a Rust half for every native call.
- Once by hand: all Kotlin compiled against the Android 37 platform, and resources and manifest linked with `aapt2`. **No APK was built and nothing native has run**: no emulator, no phone.

## To try on a real phone

1. Block handle → Turn into, and `/` in a note low on the screen: scroll the list, then tap. With Gboard and with Samsung Keyboard.
2. + → All blocks: scroll, choose, Back.
3. Scroll a long note quickly, also from the left margin and from below the last line: no keyboard may open. Hold a handle: the block still lifts and moves.
4. Quick capture → microphone. First use: the question about speech (only if the phone cannot do it alone), then Android's question about the microphone. Say no to each once. The line while listening must match what the phone does. Speak, pause, speak on; type in between; tap Save while speaking; turn the screen off while speaking; airplane mode.
5. The language: dictation uses the phone's own language.
6. Settings → Tasks → Tasks on the home screen: Add. Resize it from two rows to the full screen, light and dark.
7. Tick a task with the app swiped away, and again right after a restart of the phone. Open the note: the line, the completion date, and Version history. Tick back within half a minute.
8. Change a task in the app or on another device, then tick the old row: it must say that the task had changed.
9. Tap a task, + and the title: with the app closed, open on another note, and open on another notebook.
10. After midnight the list is the new day's (Android may be some minutes late).
