# Verification, January 2027

Dated entries; the latest result of each check is in [docs/verification.md](../verification.md).

## Sync with the Android app closed (January 1, 2027)

Branch `claude/practical-goodall-rjpk51`. Synthetic vaults only. The Rust tests ran
directly in a session container, without `scripts/run_heavy.sh` (no systemd there);
the emulator ran in the CI job `background-sync`.

- `cargo test --lib -- background_sync vault_rename vault_trash sync_setup`: 23 passed.
  `a_notebook_let_go_a_moment_late_syncs_at_once` fails without the retry.
- `packages/ui/tests/phone-notices.test.ts`: a look at the permission does not answer
  for the user.
- `scripts/android_background_sync.sh` (Android 15, one computer as the other device):
  every part passed. On and off in the settings; a note with the app closed; pause and
  resume; killed four times in the middle of a sync; turns between the app and the
  service; a renamed notebook; only on Wi-Fi and only while charging; a restart of the
  phone; 16 minutes idle and 16 in Doze. The numbers are in
  [background sync](../background-sync.md#measured).
- That run printed 0 seconds awake, because the script read the wrong column. The
  numbers in the docs (1.8 and 7.5 seconds) come from the raw data the run saved, and
  the script now reads the right column and fails when it finds none.
- Errors found on the way: the notification was missing when the permission was asked
  for (a question from the reminders answered for the user), and a notebook let go a
  moment late was not synced until the next visit.
- Not run: a real phone, the way through a relay, Google Play's review.
