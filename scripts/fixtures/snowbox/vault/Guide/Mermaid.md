---
tags: [guide]
---
# Mermaid

A Mermaid diagram is drawn from short text inside a `mermaid` code block. Frostflake shows the picture and keeps the text in the note.

## How to do it

1. Type `/` and choose **Mermaid block**. A starter diagram appears.
2. Click **Edit diagram** to open the visual editor. **Edit as** switches between **Parts** (click a box to edit its text, use its **Add** buttons, **Connect**, drag boxes to move) and **Source** (type Mermaid text). **Details** opens the diagram's settings panel.
3. Open **Diagram options** (the three dots on the diagram) and choose **Edit source**, or use **Edit source** in the block menu, to change the Mermaid text in the note.
4. In **Diagram options**, choose **Save as PNG** or **Save as SVG**. In the visual editor, **Save as a picture** offers the same two choices.
5. If the text has a mistake, the note shows the message and the text instead of a broken picture.

## Try it now

```mermaid
flowchart LR
  A[Observe] --> B[Record]
  B --> C[Review]
```

Click **Edit diagram** and rename the `Record` box, or click **Edit source** and change `Review` to `Share`. [[Visual thinking]] has another diagram, and [[Projects/Glacier]] links it into the graph.
