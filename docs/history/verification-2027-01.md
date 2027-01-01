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
