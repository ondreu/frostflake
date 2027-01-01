# Verification, January 2027

Dated entries; the latest result of each check is in [docs/verification.md](../verification.md).

## Recording sound (January 1, 2027)

Branch `claude/practical-goodall-rjpk51-audio`. Run directly in a session
container, without `scripts/run_heavy.sh` (no systemd there). Synthetic vaults only.

- `web_recording_probe.mjs` (Chromium with its made-up microphone): from the slash
  menu and the phone's + menu into the note, light and dark; the place while the
  note is written in and left; quick capture and the Inbox's own button on
  desktop and phone; the bar in view in the Inbox, Tasks, Daily, files, Trash and other
  notes, while it goes on; New; cancel; a
  tab that ends without warning, whose recording is offered and saved afterwards;
  no microphone; a refused one. No question for the microphone before a recording
  starts.
- `desktop_recording.mjs` (the real Linux window, a PulseAudio server of its own
  whose microphone plays a tone): time, level, pause, stop, the file plays; killed
  after 6 seconds, 5.7 seconds were saved at the next start; the sound server ended
  while it recorded, and what there was, was saved; without a microphone it says so
  and leaves nothing. Found by it: WebKitGTK took half of all opened Ogg files for
  ones of no length, in the player that was there before too; fixed.
- Rust tests of `recordings.rs` and `microphone.rs`: a full disk, two windows, a cut
  file, another vault, a deleted vault. Unit tests of the Ogg writer with a real
  recording of Chromium; `ffprobe` and `ffmpeg` read whole and cut-off files.
- `android_recording.mjs` (the emulator in CI, whose microphone is made up too): the
  question for the microphone only when a recording starts; refused, paused, in the
  background, in a note and in quick capture; killed after 7 seconds in a note, 6.8
  to 7.0 seconds were saved. `android_capture_test.sh` passes too.
- `web_left_panel_probe.mjs`: the New menu stays over the headings below it. Found by
  `desktop_recording.mjs`: since the headings stop at the edge of the list, "Recent"
  covered a part of the menu. It fails without the fix.
- Not run: a real phone, Windows, Safari, Firefox, a built AppImage or Flatpak.
