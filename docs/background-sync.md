# Sync while the Android app is closed

Settings → Sync → Between your devices → **Sync while the app is closed**. Off
by default. While it is on, the phone meets the user's other devices around the
clock, also after a restart of the phone, so a change made on the computer at
noon is on the phone in the evening with neither a server nor a tap. Only
direct sync ([p2p](p2p.md)) does this; a notebook that syncs through a server
still syncs while the app is open.

## What Android allows, and what was chosen

Read in January 2027 in the Android developer documentation and the Google Play
help.

| Kind of foreground service | Time limit | May start after a restart of the phone | Fits |
| --- | --- | --- | --- |
| `dataSync` | 6 hours in 24, then Android ends it (apps for Android 15 and later) | no | no |
| `mediaProcessing` | the same 6 hours | no | no |
| `shortService` | about 3 minutes | no | no |
| `remoteMessaging` | none | yes | no: text messages between devices |
| `specialUse` | none | yes | the way out if the one below is refused: Google reads a text about why no other kind fits |
| **`connectedDevice`** | **none** | **yes** | **work with external devices over Bluetooth, NFC, IR, USB or a network connection** |

**`connectedDevice` is used**: the service does nothing but exchange data with
the user's own devices over a network connection, which is what Android
describes, and it is the only such kind with neither a time limit nor a ban on
starting after a restart. It needs the permissions `FOREGROUND_SERVICE`,
`FOREGROUND_SERVICE_CONNECTED_DEVICE` and one that shows the connection; the
app has `CHANGE_WIFI_MULTICAST_STATE`, which it uses to hear the calls of the
other devices.

**Google Play** wants each kind declared in the console (App content →
Foreground service permissions): what it does, what the user loses when it is
put off or interrupted, and a video that shows how the user starts it. The
closest listed use is continuous data transfer to an external device. The user
starts it, sees it, and can stop it, which Play also asks for. Whether the
reviewers take a phone-to-computer notebook for that is not known until it is
submitted; if not, `specialUse` is one line in `scripts/android_capture.sh` and
one in `SyncService.kt`. The APK that people download themselves needs none of
this.

**Doze** (the phone lies still, unplugged, screen off) holds for foreground
services too: no network, wake locks without effect, ordinary alarms put off to
maintenance windows that grow rarer. Only an alarm of the kind "allow while
idle" comes through, at most about every nine minutes, with a few seconds of
network. So in Doze the service sleeps, and such an alarm wakes it every
quarter of an hour. The app does not ask to be left out of battery
optimisation: Play does not accept that from an app which syncs with a companion
now and then, and it would cost battery for little.

**Not WorkManager, and not push messages.** Jobs come every 15 minutes at the
earliest, are put off in Doze altogether, and have a quota since Android 16. A
push service needs a server of ours and Google's, which is what this replaces.

## How it works

`SyncService.kt` is a foreground service in a process of its own (`:sync`),
because the app's process ends with its window, and a service without a page
needs a fraction of the memory. The sync itself is the same Rust code as in the
app (`background_sync.rs`, `pkm-mesh-native`), for every notebook on the phone
that syncs between devices.

**The app and the service never write at once.** One file lock in the app's
folder (`sync-turn.lock`) says whose turn it is; the kernel gives it back when a
process ends in any way, so a crash leaves nothing behind.

- The app comes into sight: it asks the service for the turn over a local
  socket. The service cuts its sessions, closes its notebooks and gives up the
  lock; only then does the app start to sync. The note is on screen meanwhile.
- The app goes out of sight: it stops its own sync, gives the lock back, and the
  service goes on. Setting up sync or adding a device is finished first.
- A notebook is renamed or moved to the trash only in the app's turn. The service
  then reads the list of notebooks again and goes on in the folder of the new name.
- Who takes over tries for 3 seconds: what had the notebook may still be letting go
  of it. Without that the service gave up until its next visit, 15 minutes later.
- A widget, a reminder or a shared photo writes while the app is closed: it
  goes through the same checked write as in the app, which refuses to replace a
  file that changed meanwhile, and wakes the service.

Every write, delete and move in a notebook, by either process, also takes the
notebook's own lock and compares the file with the version it expects. So a last
save of the app and a delete that arrives in the same moment cannot cross.

A file is written to a temporary one, flushed and renamed, and what a device has
is kept in a log it only adds to. So ending the process anywhere leaves either
the old or the new file, and the next session goes on from there.

**When nothing changes it sleeps.** The service tells its peers that it wants to
be called every 15 minutes at most; they call earlier only when they have
something new. Besides the sleeping threads there is one alarm:

| | On battery | While charging |
| --- | --- | --- |
| Same network, a change elsewhere | at once, unless the phone is in Doze | at once |
| Another network (through the relay) | within about 15 minutes | at once |
| A change on the phone | at once | at once |
| Nothing changes | one wake-up every 15 minutes | the relay's connection stays open |

The alarm rings at the same minutes of the hour on every phone, so that two
phones that both sleep meet.

**The notification** is quiet (no sound, no badge): the state, the time of the
last sync and a button to pause. Android 14 and later let the user swipe it away;
the service goes on. When notifications are refused for the app, sync goes on
and the settings say so.

**Choices**: only on Wi-Fi (or a cable), and only while charging. While one of
them holds it back, the sync is closed altogether and the notification says
what it waits for.

## Limits

- Other devices have to be on at the same time. The switch makes the phone one
  that nearly always is; with one computer that sleeps, changes wait until it
  wakes. The user's own server as a mailbox ([p2p](p2p.md)) closes that gap.
- "Force stop" in Android's settings ends it until the app is opened again, and
  some makers' battery savers do the same to any app. No app can change that;
  dontkillmyapp.com lists the switches of each maker.
- When Android itself ends the service, for example for memory, it starts it
  again. Should Android refuse the start, the alarm tries every quarter of an
  hour, which helps only when the user allows alarms to the minute; until then a
  notification says that sync has stopped and a tap on it goes on.
- Leaving the app in the middle of adding a device keeps the turn with the app
  until the device is added or the app ends.
- What only the user's own devices share (the AI's setup, its chats, settings)
  moves while the app is open.
- A change far away on battery can take 15 minutes, and somewhat longer in Doze
  when the user does not allow alarms to the minute.

## Measured

January 1, 2027, `scripts/android_background_sync.sh` in the CI job
`background-sync`: Android 15 in the emulator, a small notebook, one computer as
the other device, on battery with the screen off.

| 16 minutes | Nothing changes | Doze, one note arrives |
| --- | --- | --- |
| Wake-ups by the alarm | 1 | 1 |
| Kept awake | 1.8 s | 7.5 s |
| Processor | 2.6 s | 6.4 s |
| Data that Android counted | 12.6 KB | 17.4 KB |
| Android's estimate | 0.003 mAh | 0.007 mAh |

- A note from the other device was there 2.1 and 2.9 seconds after it was written
  (two runs), with the app closed.
- Killed in the middle of a sync four times in a row: both sides had the same notes
  in the end. Android started the service again after 1, 4, 16 and 64 seconds.
- After a restart of the phone it went on without a tap.

**What the emulator cannot show.** Only a real phone can say:

- what it costs in battery. The estimate above comes from a made-up battery and
  leaves out the radio, which is most of the cost on a real phone;
- how much data the sessions take. They reach the emulator through its debug bridge,
  which Android does not count;
- how long a change takes in real Doze. For the same reason the note that arrived
  there after 4 seconds did not pass through Doze's closed network. Count on the
  next visit, up to 15 minutes, and longer without alarms to the minute;
- what a maker's battery saver does to the service, and how it goes between Wi-Fi
  and mobile data on the move.
