---
tags: [guide]
---
# Sync, conflicts and trash

Sync keeps one vault the same on your devices. Notes are encrypted before they leave a device, and edits merge when they touch different parts. **Trash** keeps deleted notes and files so you can bring them back.

## How to do it

1. Open **Settings > Sync** and click **Set up sync on this device**. Choose **Set up local network sync** for devices on the same network, or **Use my sync server** to sync from anywhere and with the web app on a phone.
2. Save the 24-word recovery kit somewhere safe; it is shown once. Then **Add a device** shows a code or link.
3. On the other device open **Settings > Sync > Join my other device**, choose **Join over the local network** or **Join a server vault**, and enter the code or link. Approve adding the new device on the first device.
4. If two devices change the same words, **Settings > Sync > Changes to review** shows both versions. Choose **Keep current version**, **Restore incoming version**, **Keep both in history** (for text) or **Keep both files** (for other files). New conflicts do not create conflict-copy files.
5. If a conflict copy is already beside a note (for example from another sync tool), **Changes to review** lists it too with **Keep the note**, **Use the copy**, **Restore as the note** and **Move to Conflicts/Resolved**. The version not kept is moved to `Conflicts/Resolved`, not deleted.
6. Delete a note from its **View options > Delete this note...**. It moves to the vault's `.trash`; **Undo** brings it back at once. Open **Trash** in the sidebar to see **Recently deleted**, with **Restore** and **Delete forever** (which asks **Delete forever?**). **Settings > Safety > Recently deleted** opens the same list, and **Include Recently deleted** adds trash entries to backups.

## Try it now

Make a test note, delete it from **View options > Delete this note...**, then open **Trash** and click **Restore**. Settings > Sync shows the setup choices; this sample vault is not connected to a sync server.
