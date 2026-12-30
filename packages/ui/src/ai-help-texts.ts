// Written from docs/ai-help by a test in crates/pkm-mcp/src/help.rs, so that the
// app's assistant and MCP clients read the same. Change the files there, then run
// UPDATE_AI_HELP=1 cargo test -p pkm-mcp help
export const WRITING = `- Callout: "> [!note] Title", then lines starting with "> ". "> [!tip]- Title" starts folded, "+" starts open. Kinds: note, tip, info, success, question, warning, danger, example, quote; any other word works too.
- Link: [[Note]], [[Note#Heading]], [[Note|shown text]]. Embed: ![[Note]], ![[Note#Heading]], ![[picture.png]], ![[Drawing.excalidraw]], ![[Board.canvas]], ![[Sheet.csv]], ![[Page.artifact.html]], ![[Books.base]].
- One block elsewhere: end the paragraph or list item with " ^name", then [[Note#^name]] links to it and ![[Note#^name]] shows it live. A block after a table or list gets the ^name on a line of its own.
- Properties stand at the very start between two lines "---", in YAML: "due: 2026-01-31", "tags: [home, travel]". A note's type is the property "type".
- Task: "- [ ] Text #task [due:: 2026-01-31]"; also [scheduled:: …], [start:: …], [time:: 15:00], [repeat:: every week], [priority:: high]; "[x]" is done. The task tools write these and take words such as "tomorrow".
- A comment on a passage is stored as %%>%%passage%%the comment%%; readers see only the passage. The comment tools write it.
- Highlight ==text==, comment nobody sees %%text%%, footnote [^1], formula $x^2$ or $$ on lines of their own, code in three backticks with its language.
- Mermaid, CSV tables and base views are code blocks: \`\`\`mermaid, \`\`\`csv, \`\`\`base.`;
export const BASES = `- A filter, formula or column is an expression over one note: note.status or status (a property), file.name, basename, path, folder, ext, size, mtime, ctime, tags, links, backlinks, file.hasTag("a"), file.inFolder("Trips"), file.hasLink("Note"), file.hasProperty("due"). Compare with == != > < >= <=, join with && || !, calculate with + - * / %.
- A computed column is a formula: name it once for the base, then use it as the column formula.name, also in filters, sorting and grouping. Example: { "Days left": "((date(due) - today()) / 86400000).round(0)" }, column "formula.Days left".
- Functions: if(test, then, else), date(text), today(), now(), min(…), max(…), number(x), list(x), link(path, text), duration("1d"). A date minus a date is milliseconds: divide by 86400000 for days. date + "7d" is a date.
- On a value: date .year .month .day .format("YYYY-MM-DD") .relative(); number .round(digits) .floor() .ceil() .abs() .toFixed(digits); text .contains(x) .startsWith(x) .endsWith(x) .lower() .upper() .title() .trim() .split(x) .replace(a, b) .slice(from, to) .length; list .contains(x) .containsAny(…) .containsAll(…) .join(", ") .sort() .unique() .sum() .mean() .length; any .isEmpty().
- Layouts: table, list, cards, gallery, board (group_by gives its columns), calendar and timeline (they need a date property).
- A result that cannot be calculated is empty in that row. Query the base after a change and look at the values.`;
export const DIAGRAMS = `- A diagram is a code block in a note: \`\`\`mermaid, then the diagram, then \`\`\`. It is drawn where it stands.
- Kinds the app draws, by first word: flowchart, sequenceDiagram, stateDiagram-v2, classDiagram, erDiagram, gantt, timeline, mindmap, kanban, journey, pie, quadrantChart, xychart-beta, radar-beta, sankey-beta, treemap-beta, venn-beta, gitGraph, architecture-beta, block-beta, swimlane-beta, ishikawa-beta, C4Context.
- The diagram editing tool changes flowchart, sequence, state and class diagrams part by part. Change any other kind as text, by replacing the passage in the note.
- A label with brackets, colons or quotes goes in double quotes: A["Tent (two people)"]. A line break in it is <br>.
- Gantt: "dateFormat YYYY-MM-DD", "section Name", then "Task :id, 2026-01-05, 3d" or "Task :after id, 2d"; done, active, crit and milestone go before the id.
- Operations of the editing tool ({"op": "add_node", "label": "Pay"}; ? is optional; where from and to repeat, give index instead):
  flowchart: add_node {label, id?, shape?, subgraph?}, rename_node {id, new_id}, relabel_node {id, label}, reshape_node {id, shape}, delete_node {id}, add_edge {from, to, label?, arrow?}, relabel_edge {from, to, label}, retype_edge {from, to, arrow}, delete_edge {from, to}, set_direction {direction, subgraph?}, create_subgraph {label, id?, parent?}, delete_subgraph {id}, add_to_subgraph {id, subgraph}, remove_from_subgraph {id}
  sequence: add_participant or add_actor {id?, alias?}, rename_participant {id, alias?, new_id?}, reorder_participant {id, to_index}, delete_participant {id}, add_message {from, to, text?, arrow?}, edit_message {index, text?, arrow?, from?, to?}, move_message {index, to_index}, delete_message {index}, add_note {position, participant, text}, edit_note {index, text}, delete_note {index}, add_activation or delete_activation {participant}, add_block {kind, label?, after_index?}, edit_block {index, label}, delete_block {index}
  state: add_state {id?, description?, composite?, kind?}, rename_state {id, new_id}, relabel_state {id, description}, delete_state {id}, move_state {id, composite}, add_transition {from, to, label?}, relabel_transition {from, to, label}, delete_transition {from, to}
  class: add_class {name?, annotation?, namespace?}, rename_class {name, new_name}, delete_class {name}, add_member {class, member}, edit_member {class, index, member}, delete_member {class, index}, add_relationship {from, to, arrow?, left_cardinality?, right_cardinality?, label?}, relabel_relationship {from, to, label}, retype_relationship {from, to, arrow}, delete_relationship {from, to}`;
export const DRAWINGS = `- A canvas (.canvas) holds cards, notes, pictures and groups with connections: for boards and overviews of notes. Colours "1" red, "2" orange, "3" yellow, "4" green, "5" cyan, "6" purple, or "#rrggbb"; cards and connections have their own.
- A drawing (.excalidraw.md) is free shapes, arrows and text, always in the hand-drawn look with the handwriting font: for sketches.
- A group holds the cards inside its rectangle.
- The answer says where a new canvas or drawing is. Embed either in a note with ![[name.canvas]] or ![[name.excalidraw]].
- Leave 60 between things. A box needs about 10 of width per letter and 30 of height per line of text.`;
export const HEARTH = `- A card made from an artifact file follows it: after an edit of the file the card runs the new version, with the data saved in the file. If the new version asks for more access than the user allowed, it waits for their OK on the card.
- A card with a page of its own does not change when an artifact does. Let it follow a file instead (its own page and what it saved are kept).
- A new card starts after the user presses Run on it once; built-in cards start by themselves. Each kind of access is asked for at its first use.
- A card runs only while Home is open. When it stops, it says why, and Run again starts it.
- A page has 5 seconds for one piece of work, 120 requests a minute and 2 MB.`;
