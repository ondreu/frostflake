# Private session

Work with a vault on a computer that is not yours. You open the web app there,
choose **Join a synced notebook → Private session** on the welcome screen, allow it on a phone or
computer that has the vault, and close the tab when you are done. Nothing of
the vault stays in that browser. No server of your own is needed: the tab talks
to your devices through the Frostflake relay (December 30, 2026).

A vault that syncs through your own server has its own mode for this,
[web server mode](web-server-mode.md). The same page leads there ("My vault
syncs through my own server").

To let **somebody else** in, for the whole notebook or for one note, make a
[link](links.md). It is a private session too, and all below holds for it.

## Using it

1. On the other computer: open the web app → **Join a synced notebook → Private session**. It shows a QR
   code and nine characters. They work once, for 10 minutes.
2. On a device with the vault: Settings → Sync → Mesh sync → **Private
   session**, then scan or type the code.
3. Both screens show the same number. Compare it, choose for how long
   (1, 4, 8 or 24 hours; 8 at first) and whether it may only read, and allow it.

The session is on the list in Settings → Sync on every device, apart from the
devices, with **End now**. It also ends by itself, with **End session** in the
tab, and when the tab is closed. A closed tab stays on the list until its time
is over, but its key is gone, so nobody can go on with it.

One of your devices has to be on with the vault open in Frostflake, and on the
Frostflake relay. If the first one goes away, the session goes on with another.

## What the vault's keys mean for a guest that ended

Vaults that sync between devices have no common key. Each device has its own,
notes travel only over encrypted connections between two of them, and being a
member is a signed entry in the group's list ([p2p.md](p2p.md)).

A guest gets none of this. It makes a key of its own in the tab's memory, and a
device signs a **grant** for it: this key, this vault, until then, may write or
not. It is on no list of members, so no device takes history from it, and it
cannot add, approve or remove a device. It never gets the recovery kit, the key
of the user's sync server or mailbox, or another device's AI keys.

So a guest that ended leaves nothing to change. There is no key that it knew and
that others still use. Your devices look at the grant before every answer and
stop answering. What it keeps is what it read before; no design can take that
back.

- **End now** is signed as well, by a device or by the guest itself. An end
  always wins: no later message lets the same guest in again.
- Grants and ends pass between the devices at each sync. A device that has not
  heard of the end yet would still answer the guest, at the longest until the
  grant's own time. The page of an ended session forgets its key at once, so
  this matters only for a changed page (below).
- Removing the device that allowed a guest stops its guests too, for as long as
  that device is out. To be sure of it afterwards as well, end them first.
- If a device cannot read its saved list, no grant from before counts there: an
  end might have been in it.

## Nothing stays

Keys, notes, the search index, settings and the list of files are only in the
tab's memory.

- Before any of the app's code runs, `storage-guard.ts` replaces localStorage
  and sessionStorage with memory, and makes OPFS, IndexedDB, Cache Storage and
  service worker registration fail. No cookie is set.
- A browser that had no notebook gets no service worker and no settings from
  the welcome screen, so not even the visit is stored by the app.
- If somebody has a notebook in that browser, it is neither opened, shown nor
  changed. Its offline copy of the app stays as it was: the worker does not
  keep what a private session loads.
- Closed-tab copies of unsaved text (`draft-store.ts`) are off, and the AI key
  field keeps a key only in memory.
- Pictures and pages from the internet are not loaded by themselves.

The browser itself may still note the address `app.frostflake.dev` in its
history and keep the app's own files, which are the same for everybody. A file
you download, print or copy leaves the tab, as you asked it to.

## Edits

A change goes to a device at once and is written into its vault folder; from
there it reaches the others like any change of that device. The guest says which
version it changed. If the note changed meanwhile, both are merged, or kept
side by side as a conflict copy.

- The bar says **Saved on your devices** only when a device answered that the
  change is written.
- While something is unsent, closing the tab asks first, also for a word typed
  in the same moment. **End session** names what would be lost, and offers to
  copy it.
- If no device can be reached, the bar says so and the edits wait in the tab.
- If the session ends with unsent changes, they stay readable and can be copied
  until you remove them or close the tab.

A browser that crashes or is killed asks nothing. What was not sent by then is
lost: keeping it would mean writing it to that computer.

A guest cannot change `.obsidian`, what syncs (`.frostflake/sync.json`),
connections of assistants, agents, their switches or the devices they listen to
(`.frostflake/agents`, `switches`, `devices`), because these decide how your other
devices act. It does not get the folder of Obsidian plugins, which often holds
keys.

## Limits

| What | Limit |
| --- | --- |
| One file, opened or sent | 64 MB |
| Notes read ahead for search, links and tags | 256 MB together |
| Length of a session | 24 hours |
| Sessions a device remembers | 200 |

The list of files comes first and the app opens with it. A note is read when it
is opened, and the rest are read in the background until 256 MB. In a larger
vault every note still opens, but the ones past the limit are found by name
only, and notes cannot be moved or renamed, because links in unread notes would
break. Settings → Private session says how many. Attachments are read when shown.

A device that uses only an own relay, or no relay, cannot let a guest in: the
page cannot know that relay. It says so. This is not built yet.

## Who can do what

**Somebody who sees the short code** (over your shoulder, on a camera)

- Cannot open your vault with it. The code is not a key: it only brings the page
  and your device together, and your device asks you.
- Can put their own page in place of yours, in the ten minutes and only until
  the code is used. Your device then shows another number than your screen.
  **This is why the numbers have to be compared.** Allowing without looking
  would let them in, with what you allowed, until you end it.
- Can answer your page with a vault of their own. You would see an unknown
  device name and a notebook that is not yours. Do not write into it.
- Without having seen it, has ten guesses at 25 secret bits, about 1 in 3.4
  million ([crypto.md](crypto.md), 4.5).

**The relay, and who runs it**

- Cannot read notes, names or the code, cannot change anything unnoticed, and
  cannot become a guest or a device. Connections are encrypted between the tab
  and your device.
- Sees the internet address of both, the key each uses on the relay, when they
  talk and how much. It can cut the connection; the tab then says that no device
  can be reached.

**Whoever serves the app** (app.frostflake.dev)

- Sends the page that runs. A changed page could read what the session reads.
  This is true for every web app, and also for a notebook in the browser.

**The computer you sit at**

- After the end, somebody who uses the same browser finds nothing of the vault
  in its storage.
- During the session, a program on that computer, a browser extension or a
  person who takes over the open tab can do what you can: read all notes that
  sync, and change them unless you allowed only reading. They could keep the
  session's key and go on until it ends, also when you closed the tab. Use a
  short time, "Only read", and **End now** on your own device.
- They cannot stay longer than the grant, add a device, change the recovery kit
  or undo **End now**. Changes made in the session can be taken back from the
  versions on your devices.
- The operating system may write memory to disk (swap, hibernation, a crash
  report). A web page cannot prevent that.
- Do not use a computer you believe is watched. A private session protects from
  the next person at it, not from the computer.

**A guest whose clock or word is wrong.** The time is judged by your device's
clock. Two devices whose clocks differ end a guest at different moments. A grant
cannot last more than 24 hours, whatever it says.

## Code

| Part | Where |
| --- | --- |
| Grant, end, what a guest may ask, read and write | `crates/pkm-mesh/src/guest.rs` |
| Letting guests in and answering, desktop, Android, MCP | `crates/pkm-mesh-native/src/guests.rs` |
| The same in a browser that has the vault | `crates/pkm-mesh-web/src/{guests,host}.rs` |
| The guest | `crates/pkm-mesh-web/src/guest.rs`, `apps/web/src/guest-*.ts` |
| Its page, and the question on the device | `packages/ui/src/{private-session,pairing,device-map}.tsx` |

On the desktop and in the browser a grant is saved before the guest hears of it
(`guests` in the device's private folder, or in its private browser storage). It
holds names, public keys and times, and no secret.

`node scripts/web_private_session.mjs target/debug` runs it in a real browser
with two devices: from the welcome screen to the end, words typed while the tab
closes, a refused, an ended and an expired session, phones, a large vault and
devices that go away. After each end it looks through every kind of browser
storage and the files of the browser's profile.
