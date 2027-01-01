# Links to a notebook or to one note

A link lets somebody into your notes in a browser, for a time you choose. It is
a [private session](private-session.md) that somebody else starts: the same
grant, connection, storage guard, limits, list and end. This page says only what
a link adds.

- **Invite to this notebook** lets them into the whole notebook.
- **Share a note** gives one note, and if you choose, the notes it links to, or
  one level further. Pictures and files shown in a shared note come along.

The notes come straight from one of your devices, encrypted on the whole way.
The relay passes them on and keeps no copy. If none of your devices is on with
the notebook open, the page says that the owner is not available now and tries
again by itself.

## Making one

From a note: its menu (Explorer, tab, the editor's "…", the phone's More) →
**Share…**. For both kinds: Settings → Sync → Mesh sync → **Links**.

| Choice | Options | At first |
| --- | --- | --- |
| What is shared (one note) | This note; its links too; one level more | This note |
| For how long | 1 hour, 1 day, 7 days, 30 days | 1 day |
| What guests may do | Only read; read and write | Only read |
| Who gets in | I allow each; password; anybody | I allow each |

The dialog lists the files before the link is made. **Copy link** gives the
link; it is never shown on the screen, because whoever reads it has it.

- **I allow each.** A question comes up on your devices with a number that the
  guest sees too. Ask them for it: the link alone does not say who opened it.
  Without an answer for 10 minutes the guest is told so.
- **Password**, at least 8 characters. Send it another way than the link.
- **Anybody.** Whoever has the link gets in, also when it was passed on or
  found. You are not asked.

Settings → Sync lists the links with who is connected, **Copy link** and **End
now**. Only the device that made a link can copy it again. End now ends the link
and everybody who came through it, as the end of a private session does. One
guest of a link cannot be ended alone.

The link has to be opened again after the tab was reloaded or closed: the page
takes the secret out of the address at once and keeps it only in memory.

## What is shared, and what changes that

**It is settled when the link is made.** The list in the dialog is what the
guest gets. The link holds the versions of those files, not their names, so it
follows a file and not whatever has its name.

| What happens | What the guest has |
| --- | --- |
| A shared note gains a link, by you or by the guest | Nothing more. A guest cannot open a note by writing its name |
| A shared note loses a link or a picture | Still what the link gave. To take it away, end the link and make another |
| A shared file is changed | The new text |
| It is renamed or moved | The same file under its new name |
| It is deleted | It is gone for the guest, in the Trash too, and also when you bring it back from there |
| A new file takes an old name | It is not shared |

What counts as a link: `[[wikilinks]]`, also in properties, and Markdown links to
a note. A note shown in another (`![[Note]]`) is a linked note, so "This note"
alone leaves it out. A drawing brings its own pictures. Bases and canvases never
come along, because they name other files. A link shares up to 200 files.

**What a guest of one note can learn of others.** Your devices answer as if only
the shared files were there: in lists, reads, changes, and in everything the
guest's browser makes from them (search, links, backlinks, names, tags). A note
that is not shared and a note that does not exist give the same answer. No old
version of anything is sent, and no device's name. Two things do show:

- the text of a shared note is its text: if it says `[[Salary]]`, the guest reads
  that word. They cannot tell whether such a note exists;
- a shared file has its path, so the guest sees the names of its folders.

**What a guest of one note can change:** the text of the shared files, if the
link allows writing. Not their names or places; they cannot delete or make files.
If you changed the same place at the same time, your version stays, and theirs
waits in their tab to be copied. A guest of the whole notebook can do what a
private session can, and nothing it cannot: no settings of devices, sync,
assistants or agents, and no Obsidian plugins.

## Threat model

### What a leaked link gives

| Protection | Somebody who finds the link |
| --- | --- |
| Anybody | **Everything the link gives**, until it ends: what is shared, and writing if it allows that. You see them on the list, under the name their browser gives |
| Password | Nothing without the password. They can try 20 on each of your devices, then the link lets nobody new in. So they can also lock it on purpose |
| I allow each | A question on your device. They get in only if you allow them, which is why the numbers are to be compared. They learn that one of your devices is on |

In no case does a link give a key of your notebook, a place among your devices,
another link, or more time than you chose. After its end it gives nothing. What
somebody read or copied before stays with them; no design can take that back.

### Where the secret is

It is behind the `#`, which a browser sends to no server. So it is not in the
logs of app.frostflake.dev or of the relay, and a program that makes a preview
of a link in a chat gets a page without it. The page takes it out of the address
before any other code runs. It is in no error, log or list of the app, and your
devices do not store it: the one that made the link works it out again from its
own key. The others keep only the public half.

It can still leak where you send it: the chat or mail you use reads it, and the
guest's browser may keep the address as it was opened in its history. Extensions
there can read it too. Use a password or "I allow each" for what matters.

### Who can do what

- **The relay, and who runs it.** Cannot read notes, names, the title, the
  password or the secret, and cannot get in. It sees the internet addresses, the
  keys used on the relay, when and how much is sent, and can cut the connection.
  It can tell that an address asked for your device.
- **Whoever guesses a password.** Only at your devices, one try at a time, each
  counted and saved before it is answered, also when it is broken off. Neither
  the link, nor what goes over the wire, nor a try tells them anything to guess
  with at home (SPAKE2, [crypto.md](crypto.md), 4.15). Each device counts its own, so
  with three devices it is 60 tries in all. A device of yours keeps what the
  password gives, slowed by Argon2id: somebody who takes that device can guess
  there, but already has the notes.
- **A guest who changes the page.** Gets the same answers: the scope, the time,
  only reading and the end are checked on your device at every request.
- **A guest who gives the link on.** Can do so, and the other gets in as the
  protection says. They can also simply copy the notes.
- **Whoever serves the app.** Sends the page that runs, as for every web app.
- **A device of yours that was removed.** Its links end with it.
- **A device that has not heard of the end.** Answers those who came before until
  their grant is over: 24 hours at most, and never past the link's own time. It
  hears of the end at its next sync. This matters only for a changed page.
- **Many at once.** A link keeps 20 guests; one more takes the place of the
  oldest, but 20 within a minute are turned away. It asks you about 3 at a time.

### Known limits

- Links need the Frostflake relay. With only an own relay, or none, no link is
  made, and the dialog says why.
- When a file is renamed and another takes its old name before Frostflake looked
  at the folder, outside the app, the two can look like one changed file. The new
  one is then shared in its place.
- Clocks: the time is judged by the device that answers.

## Code

| Part | Where |
| --- | --- |
| Secret, address, password, scope, knocking | `crates/pkm-mesh/src/link.rs`, [crypto.md](crypto.md) 4.15 |
| What a guest gets through a link (`Shelf`) | `crates/pkm-mesh/src/guest.rs` |
| What a note leads to | `packages/ui/src/share-files.ts` |
| Dialog, list, question | `packages/ui/src/{share-dialog,share-links}.tsx` |
| The guest's page | `apps/web/src/{link-address,guest-*}.ts` |

`cargo test -p pkm-mesh --test link` tries every rule against the device's own
code. `node scripts/web_private_session.mjs target/debug --only
link,linkwho,linkwrite,linkphone` does it in a real browser, also as a guest who
changed the page.
