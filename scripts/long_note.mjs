// A synthetic note of about `lines` lines with everything a note can have, for
// checks of speed. The same note every time.
export function longNote(lines) {
  const out = ["# A long note", ""];
  for (let part = 1; out.length < lines - 4; part += 1) {
    out.push(
      `## Part ${part}`, "",
      `Paragraph ${part} with **bold words**, *slanted ones*, \`code\`, a [[Note ${part}]] and [a page](https://example.com/${part}). It goes on for a while, so that it takes more than one line on the screen and looks like writing.`, "",
      `A second paragraph of part ${part}, with https://example.org/plain/${part} written out and a #tag${part % 9} in it.`, "",
      "- A first thing", "- A second thing with **weight**", "  - Something under it", "  - And one more", "- A third thing", "",
      `1. Number one of ${part}`, "2. Number two", "3. Number three", "",
      "- [ ] Still to do", "- [x] Done already", "",
      "| Name | Amount | Note |", "| --- | ---: | --- |", `| Apples | ${part} | red |`, `| Pears | ${part * 2} | [[Note ${part}]] |`, "| Plums | 7 | blue |", "",
      "```js", `const part = ${part};`, "function twice(value) {", "  return value * 2; // a comment", "}", "console.log(twice(part));", "```", "",
      "> [!note] Worth knowing", `> The callout of part ${part} has two lines,`, "> and this is the second.", "",
      "> A plain quotation.", "",
    );
  }
  out.push("The last line of the note.", "");
  return out.join("\n");
}
