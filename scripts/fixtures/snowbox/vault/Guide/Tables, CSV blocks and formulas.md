---
tags: [guide]
---
# Tables, CSV blocks and formulas

Frostflake has two kinds of table. A Markdown table lives in a note; a CSV table is a `csv` code block in a note or a `.csv` file. **Formulas work only in CSV tables**, never in Markdown tables.

## How to do it

1. Type `/` and choose **Table** for a Markdown table, or **Insert table** from the Formatting toolbar. Hover it and click **Open in Grid** to edit cells like a spreadsheet.
2. Hover a Markdown table and click **Formula** (or open the cell menu and choose **Add formula**). The banner **Formulas need a CSV table. Convert this table?** offers **Convert to a CSV block in this note** and **Save as a CSV file in attachments**. You can also type `/` and choose **Code block**, then write `csv` after the opening backticks.
3. In the Grid, use the **Formula bar**, **Recalculate**, **Export CSV** and **Export XLSX**. The cell menu also has **Convert to CSV** and **Convert back to Markdown table**.
4. In a CSV table, row 1 is the header and the first body row is row 2. A cell that starts with `=` is a formula, such as `=SUM(B2:B3)` or `=AVERAGE(B2:B4)`. The app shows the computed value and leaves the formula text in the file.
5. Click a computed cell to open the Grid and edit its formula there. **Convert back to Markdown table** turns a CSV block back into a plain Markdown table (without formulas).

## Try it now

```csv
Sample,Count
Ice,12
Snow,8
Total,=SUM(B2:B3)
```

The Total cell shows 20. Edit the Ice count and watch it change.

The same table as a file: ![[Assets/measurements.csv]]

Open [[Mathematics]] for a Markdown table, a code block and the math examples. In a Markdown table, `=SUM(B2:B3)` is stored as plain text and the grid says so.
