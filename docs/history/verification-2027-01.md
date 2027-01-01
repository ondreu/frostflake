# Check results, January 2027

One entry per check; the latest result is in [verification](../verification.md).

## January 1, 2027: links to a notebook or to one note

Branch `claude/lucid-archimedes-igg1vg`. Synthetic vaults only, one machine.

- `cargo test -p pkm-mesh --test link` (21 tests, the device's own code): a guest
  of one note asks for other files by name, in lists, reads and changes, and
  gets what a file that does not exist gives; only reading; the time of the link
  and of the grant; the end for all who came; a renamed, deleted, brought back and
  replaced note; a link written by the guest; 20 wrong passwords, tries broken
  off and many at once; what is sent and kept gives nothing to guess with; a
  removed device's links; a knock at the wrong device; a crowd.
- `crates/pkm-mesh-iroh/tests/service.rs`: a link to a note opens it on any
  device, over a real relay on this machine, until it is ended.
- `web_private_session.mjs`, new parts `link`, `linkwho`, `linkwrite` and
  `linkphone`: from the note's menu to "End now"; requests sent past the page;
  the secret is in no request, log, error or address after the page opened, and
  in no storage or file of the browser's profile; the older parts as before.
- `share-files.test.ts` (what a note leads to, over the built core),
  `link-address.test.ts`, `share-copy.test.ts`, `guest-store.test.ts`.
- Found on the way and fixed: a picture written as `![](Files/a.png)` did not come
  along with its note, as only `![[a.png]]` did (`share-files.test.ts`).
- Not run: two real networks, a real phone, Firefox and Safari, the links in the
  real desktop window (its code compiles and passes the type checks).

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
