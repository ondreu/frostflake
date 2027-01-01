# Verification, January 2027

Dated entries; the latest result of each check is in [docs/verification.md](../verification.md).

## Recording sound (January 1, 2027)

Branch `claude/practical-goodall-rjpk51-audio`. Run directly in a session
container, without `scripts/run_heavy.sh` (no systemd there). Synthetic vaults only.

- `web_recording_probe.mjs` (Chromium with its made-up microphone): from the slash
  menu and the phone's + menu into the note, light and dark; the place while the
  note is written in and left; quick capture on desktop and phone; New; cancel; a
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
- `android_capture_test.sh`; the Kotlin of quick capture compiles against Android
  37 with stand-ins for AndroidX. It did not run on a phone or an emulator.
- Not run: Windows, Safari, Firefox, a built AppImage or Flatpak.
