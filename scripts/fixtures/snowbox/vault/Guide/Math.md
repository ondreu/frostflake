---
tags: [guide]
---
# Math

Math is written in TeX. Inline math sits between single dollar signs; a display equation sits between double dollar signs or in a **Math block**.

## How to do it

1. Type inline math in a note, such as `$a^2+b^2=c^2$`.
2. Type `/` and choose **Math block** for a display equation; it inserts a pair of `$$` lines. Put the TeX between them.
3. **Preview** renders the math with KaTeX. **Source** shows the TeX to edit.
4. If TeX has a mistake, KaTeX shows the error in place of the equation; fix the text in **Source**.

## Try it now

Inline: $a^2 + b^2 = c^2$.

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$

Change `c^2` to `c^3` in **Source** and return to **Preview**. [[Mathematics]] has more examples.

Math and formulas are different things: this TeX is for display, while spreadsheet formulas such as `=SUM(B2:B3)` live only in CSV tables, as [[Guide/Tables, CSV blocks and formulas|Tables, CSV blocks and formulas]] explains.
