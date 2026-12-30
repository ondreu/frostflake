# Older versions and storage

Each device keeps older versions of the files it changes, outside the vault
(`crates/pkm-vault-fs/src/snapshots.rs`, `apps/web/src/snapshots.ts`; both
thin out by the same rules). Settings → Safety says how many stay:

| Choice | Every version | One a day | One a month | About at most |
| --- | --- | --- | --- | --- |
| All | always | | | |
| Fewer over time (default) | 7 days | 90 days | then on | 2 GB |
| Save space | 2 days | 30 days | then on | 500 MB |

- Of a day or a month the first version stays: what the file was when it began.
- Over the size limit the oldest of the days and months go. The last days, the
  last copy of a file deleted in the last 30 days and the original of a
  picture or PDF stay whatever their size.
- A file deleted longer ago than the daily versions reach keeps no monthly ones.
- It happens once a day, a minute after the vault opened, or with "Remove". A
  change of the choice removes nothing by itself at once.
- A write and the thinning out keep off each other with a lock file, also
  between the app and `pkm-mcp`.

The same page shows what the vault takes on the device, by kind of file
(`crates/pkm-vault-fs/src/storage_use.rs`), with the older versions, the trash,
the search index and what sync keeps. A browser cannot tell the last two.
