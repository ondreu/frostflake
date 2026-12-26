// The synthetic vault of the PDF export check: one note with everything a note
// can show, long enough for several pages, and the files it uses.
const base = { angle: 0, strokeColor: "#1e1e1e", fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null,
  version: 1, versionNonce: 1, isDeleted: false, boundElements: [], updated: 1, link: null, locked: false };
const box = (id, x, y, width, height, backgroundColor, label) => [
  { ...base, id, type: "rectangle", x, y, width, height, backgroundColor, seed: x + y + 1 },
  { ...base, id: `${id}t`, type: "text", x: x + 16, y: y + height / 2 - 13, width: width - 32, height: 25, backgroundColor: "transparent", seed: 3, text: label, originalText: label, fontSize: 20, fontFamily: 5, textAlign: "left", verticalAlign: "top", containerId: null, lineHeight: 1.25, autoResize: true }];
const drawing = JSON.stringify({ type: "excalidraw", version: 2, source: "test", appState: {}, files: {}, elements: [
  ...box("snow", 0, 0, 420, 56, "#ffffff", "Snow cover"), ...box("white", 0, 56, 420, 64, "#dbe9f0", "White ice, half as strong"), ...box("black", 0, 120, 420, 110, "#89b4c7", "Black ice"),
  { ...base, id: "a", type: "arrow", x: 470, y: 120, width: 0, height: 110, backgroundColor: "transparent", seed: 9, points: [[0, 0], [0, 110]], startArrowhead: "arrow", endArrowhead: "arrow", startBinding: null, endBinding: null, lastCommittedPoint: null, elbowed: false },
  { ...base, id: "at", type: "text", x: 486, y: 162, width: 120, height: 25, backgroundColor: "transparent", seed: 4, text: "measure this", originalText: "measure this", fontSize: 20, fontFamily: 5, textAlign: "left", verticalAlign: "top", containerId: null, lineHeight: 1.25, autoResize: true }] });

const loads = [[5, "One person on skis"], [7, "One person walking"], [10, "A group in single file"], [12, "One light snow scooter"], [15, "Two snow scooters"], [20, "A small car"], [25, "A larger car"], [30, "A light van"], [38, "A loaded truck"], [45, "A truck with a trailer"]];
const table = loads.flatMap(([thick, what]) => ["Clear and cold", "Wet or thawing", "Under deep snow"].map((state, index) => `| ${thick} cm | ${what} | ${state} | ${["100", "60", "45"][index]} % | ${index ? "Measure again after every hour on the ice" : "Measure every 50 m"} |`)).join("\n");

export const sample = `---
type: Guide
tags: [ice, winter]
---
# Field guide to a frozen lake

Ice is never one thing. It grows from below, **ages from above**, and changes its mind overnight. This guide collects what we *measured* over three winters on a small mountain lake, and the few rules that kept us dry. More background is in the [ice handbook](https://example.org/ice?chapter=2&lang=en), and the numbers are in the [[#Load table]].

> [!warning] Before anything else
> Never walk alone, and never trust ice you have not measured **yourself, today**.
>
> - Turn back at the first long crack that runs *towards* the shore.
> - Keep ten metres between people.

## Reading ice

Clear, dark ice is the strongest. White ice holds trapped air and carries about half as much[^half]. Where a stream comes in, the ice can be three times thinner ten steps further on, and nothing on the surface says so. ==Look for wet snow==, reeds, and open water near rocks.

![[Layers.excalidraw]]

The first bearing layer decides everything. It is measured from its top to the water, without the snow and without the white layer:

$$
P = A \\cdot h^2, \\qquad A \\approx 3.5\\,\\frac{\\text{kg}}{\\text{cm}^2}
$$

With $h = 10$ cm this gives $P = 350$ kg, a value for clear ice only. For layered ice we use $h_\\text{eff} = h_\\text{black} + \\tfrac{1}{2} h_\\text{white}$ and round *down*.

![The lake on the second morning](Pictures/lake.jpg)

### How a visit goes

\`\`\`mermaid
flowchart LR
  A[Arrive] --> B{Night below -5 °C?}
  B -->|yes| C[Drill at the shore]
  B -->|no| X[Stay off]
  C --> D{More than 7 cm?}
  D -->|yes| E[Drill every 50 m]
  D -->|no| X
\`\`\`

## What to carry

1. Ice picks, worn around the neck and not in the bag
2. A throw rope of at least 20 m
3. A drill with a marked bit
   - the short one for the shore
   - the long one for March
4. Dry clothes in a sealed bag

- [x] Drill sharpened
- [ ] Rope checked for frost damage
- [ ] Batteries warm

> The lake will be here tomorrow as well. That is the whole of ice safety in one sentence.

Čeština patří do každého zápisníku: Příliš žluťoučký kůň úpěl ďábelské ódy. Words from elsewhere work too: 氷 is ice, and so is 🧊.

## Load table

What clear ice carries, and how much of it is left when the ice is not clear.

| Thickness | Load | Ice | Left | What to do |
| ---: | --- | --- | ---: | --- |
${table}

## The small program

It reads the drill log and warns when two neighbouring holes differ too much.

\`\`\`python
from dataclasses import dataclass

@dataclass
class Hole:
    """One drilled hole; thickness in centimetres."""
    distance: float
    thickness: float
    white: float = 0.0

    @property
    def bearing(self) -> float:
        # White ice counts for half.
        return self.thickness - self.white / 2


def warnings(holes: list[Hole], limit: float = 0.3) -> list[str]:
    found = []
    for before, after in zip(holes, holes[1:]):
        change = abs(after.bearing - before.bearing) / before.bearing
        if change > limit:
            found.append(f"{before.distance:.0f}-{after.distance:.0f} m: {change:.0%} change over a distance that a person crosses in half a minute")
        if after.bearing < 7:
            found.append(f"{after.distance:.0f} m: do not walk")
    return found


def load(thickness: float) -> float:
    """Kilograms, for clear ice."""
    return thickness * 10 if thickness < 5 else 3.5 * thickness ** 2
\`\`\`

## Notes from the last visit

![[Visit#Morning]]

Measured along the usual line:

\`\`\`csv
Distance,Black,White,Bearing
0 m,9.0,2.0,=B2+C2/2
50 m,11.5,1.5,=B3+C3/2
100 m,12.0,3.0,=B4+C4/2
\`\`\`

![[badge.png|72]]

Read the whole story in [[Visit]], or watch how a rescue looks:

![Rescue](https://www.youtube.com/watch?v=dQw4w9WgXcQ)

***

[^half]: Measured on our lake; the handbook gives a range of 40 to 60 %.
`;

const paragraph = "The wind had packed the snow into long ridges, and between them the ice showed black and even. We drilled the first hole ten steps from the shore, the second at the reeds, and wrote both numbers down before anyone went on. Nobody was in a hurry that day.";
export const files = {
  "Field guide.md": sample,
  "Visit.md": `# Visit\n\nShort words before it.\n\n## Morning\n\nMinus eleven, no wind. ${paragraph}\n\n> [!tip] Light\n> Low sun shows cracks best.\n\n## Evening\n\nNot shown in the guide.\n`,
  "Long.md": `# Long story\n\n${Array.from({ length: 5 }, (_, part) => `## Part ${part + 1}\n\n${Array.from({ length: 4 }, () => paragraph).join("\n\n")}`).join("\n\n")}\n`,
  "Breaks.md": `First page.\n\n<div style="page-break-after: always"></div>\n\nSecond page.\n\nLast words.\n`,
  "Layers.excalidraw": drawing,
  "Pictures/lake.jpg": { photo: true, width: 1800, height: 1000 },
  "badge.png": { width: 288, height: 288 },
};
