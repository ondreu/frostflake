# Spelling

Settings → Editor → Spelling chooses the languages a vault is written in. A
word is right when any of them knows it, so notes in two languages have no red
lines all over. The choice and the words you add are in the vault
(`.frostflake/spelling.json`), the same on all devices. Without a language the
browser or the system checks as before.

- **Check** (`packages/ui/src/spell-check.ts`): finds the words of what is in
  sight and underlines them with the browser's highlights. The text and the
  editor are not touched. Code, links, tags, addresses, names with digits,
  shortcuts in capitals and the word that is being written are left out.
- **Core** (`crates/pkm-spell`): Hunspell's rules in Rust (`spellbook`), native
  in the apps and in a worker on the web (`pkm-spell-web`). Measured with the
  Czech dictionary on a desktop: read in about 60 ms, 23 MB of memory, 4–8 µs
  for a word, 15–80 ms for suggestions.
- **Dictionaries** (`spell-languages.ts`): 36 of the project
  [wooorm/dictionaries](https://github.com/wooorm/dictionaries), fetched from
  jsdelivr.net when a language is chosen, checked against a pinned SHA-256 and
  kept in IndexedDB. None is part of the app; each has the licence of its
  authors, shown on the language. Nothing that is written leaves the device.

A new language is added to the list only after `pkm-spell` has read it.
Danish, Galician, Latin and Turkish cannot be read yet; Greek and Korean are
left out for their size.
