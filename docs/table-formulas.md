# Table formulas

Formulas in Markdown (GFM) tables: the storage, the language, and how a
recalculation becomes byte patches. Design draft section 9 decided the
storage; this note fixes the rest for v1. The syntax is our own. Other
plugins (Markdown Spreadsheets, Simple Table Formulas) were inspiration
only; no code, grammar, or tests are taken from them.

The engine is the crate `pkm-formula` (no `pkm-*` dependencies, so native,
WASM, and MCP share it). `pkm-core::table_recalc` reads a table, runs the
engine, and returns patches; desktop, web, and MCP call that.

## Storage

The GFM table is the source of truth. A calculated cell holds its last
value, then the formula in a comment, in the same cell:

```markdown
| Item  | Qty | Price  | Total                    |
|:------|----:|-------:|-------------------------:|
| Valve |   2 | 1 250,5 | 2 501 %% =B2*C2 %%      |
| Pump  |   1 | 19 638  | 19 638 %% =B3*C3 %%     |
| Sum   |     |         | 22 139 %% =SUM(D2:D3) %% |
```

- A cell is a **formula cell** when its content (without the cell's outer
  spaces) ends with a comment `%% … %%` whose text, after leading spaces,
  starts with `=`. The formula is the comment text after `=`, with `\|`
  read as `|` and outer spaces dropped.
- The **value part** is the content before that comment, without the spaces
  between it and `%%`. It may be empty (`| %% =A2 %% |`).
- Any other cell is a **plain cell**. A plain cell may carry a comment that
  is not a formula (`| 12 %% checked %% |`); its value is the text before the
  comment.
- Header cells are never formula cells. A header cell may hold the number
  format override (below).
- No block ID, no sidecar: the formula travels with the cell through sorts,
  copies, and line-based diffs.

## Recalculation as patches

`recalculate_table(source, table_range) -> Result<Vec<Patch>, TableError>`
evaluates every formula cell and returns one patch per formula cell whose
rendered value differs from its value part, sorted by position, non
overlapping. Nothing changed: no patches.

- Old and new value both non-empty: the patch replaces exactly the value
  part's bytes.
- Old value empty, new value non-empty: the patch inserts `value ` (value
  and one space) right before the comment's `%%`.
- Old value non-empty, new value empty: the patch deletes the value part and
  the spaces after it up to `%%`.

The comment, the cell's padding, the delimiter (alignment) row, line endings
(LF or CRLF), a BOM, and every byte outside the table stay as they are. A
cell is not re-padded when its value gets longer or shorter. Applying the
patches and recalculating again gives no patches (idempotence), because the
number format never depends on formula cells' values (below).

Rendered values are escaped like any table cell: `|` as `\|`, line breaks as
spaces. A text result containing `%%` would end the comment early; it
renders as `#VALUE!`.

Hosts that write one edit per call (the vault's revision-checked
`edit_note`) apply the list as one covering patch: from the first patch's
start to the last patch's end, with the unchanged bytes between patches
copied into the replacement. The bytes written are the same.

## Values

| Kind    | Cell text when rendered | From a plain cell                       |
|---------|-------------------------|-----------------------------------------|
| number  | formatted (below)       | text that parses as a number            |
| boolean | `TRUE`, `FALSE`         | `TRUE` / `FALSE`, any letter case       |
| text    | as is, escaped          | anything else                           |
| empty   | empty value part        | empty or only spaces                    |
| error   | the error's text        | never; `#REF!` in a plain cell is text  |

Plain cells are read as their raw text with `\|` as `|`; inline Markdown is
not interpreted (`**5**` is text). Numbers are IEEE 754 doubles.

## Numbers

Each table has one **number format**: a decimal separator (`.` or `,`) and
an optional group (thousands) separator (space, no-break space U+00A0, `,`
or `.`, never the decimal one).

**Override.** A header cell comment `%% numbers: SAMPLE %%` sets the format
by example. SAMPLE is one of `1234.5`, `1234,5`, `1 234.5`, `1 234,5`,
`1,234.5`, `1.234,5`; a no-break space in the sample selects the no-break
space. The first header cell with a valid override wins; an invalid sample
is ignored.

```markdown
| Item %% numbers: 1 234,5 %% | Amount |
```

**Inference** (no override). Only plain body cells count, never a formula
cell's value part, so a recalculation cannot change the format. For each
plain cell that looks numeric (`-`? digits with at most one kind of
separator pattern):

- the cell is evidence for **decimal comma** if it has exactly one `,`
  followed by a digit count other than 3 (`2,5`, `1 250,75`), or a space or
  no-break space group followed by a `,` part (`1 250,5`);
- for **decimal point** symmetrically with `.` (`2.5`, `1,234.56`);
- the first cell with a space or no-break space group (`22 140`) fixes the
  group separator to that character; `1,234,567` or `1,234.5` fixes `,`;
  `1.234.567` or `1.234,5` fixes `.`.

Decimal comma wins when it has strictly more evidence cells than decimal
point; otherwise the decimal is `.`. Without group evidence, numbers are
rendered without grouping. The default is `1234.5`.

**Parsing a plain cell:** optional `-`, digits, optional group separators
(only the table's group character, plus space and no-break space when the
group is a space of either kind) between groups of exactly three digits,
optional decimal separator and digits. Anything else, including `1.5` in a
decimal-comma table, `5 %`, `12 Kč`, or exponents, is text. The formula
language itself always writes numbers with a point (`ROUND(A2, 2)`,
`0.5*B2`), independent of the table format.

**Formatting:** round to 15 significant digits (as spreadsheets show), take
the shortest decimal that reads back as that double, never an exponent;
`-0` renders `0`; the integer part is grouped by three with the group
separator; the decimal point becomes the table's decimal separator.
Infinite or NaN results are `#VALUE!` instead.

Round trip: for every finite `x`, `parse(format(x)) == round15(x)` and
`format(parse(format(x))) == format(x)`, so recalculating twice changes
nothing. Synthetic examples with format `1 234,5`: `22140.5` → `22 140,5`,
`-0.1 + 0.2` → `0,1`, `0.1 + 0.2` → `0,3`, `1e21` → `1 000 000 000 000 000 000 000`.

## References

Rows are numbered as in a spreadsheet whose first row holds the column
names: **row 1 is the header**, row 2 the first body row; the delimiter row
is not counted. Columns are letters `A`…`Z`, `AA`… This keeps formulas
valid when the table is exported to CSV or XLSX.

| Form        | Meaning                                                    |
|-------------|------------------------------------------------------------|
| `B2`        | one cell; letters any case, `$` not supported              |
| `B2:C5`     | a rectangle, read row by row                               |
| `B:B`, `B:D`| whole columns: their body rows (row 2 to the last)         |
| `[Qty]`     | the body rows of the column whose header is `Qty`          |
| `[@Qty]`    | the cell of column `Qty` in the formula's own row          |

Header names match after trimming (the formula's own `\|` is read as `|`
before parsing), ignoring letter case
(Unicode lowercase). A name no header has, or that two headers share, is
`#REF!`. Inside brackets `]` is written `]]`. A cell or range beyond the
table's columns or last row is `#REF!`; a short row's missing cells inside
the table's width are empty. `[@…]` in a header cell cannot occur (header
cells hold no formulas).

## Grammar (EBNF)

Whitespace (space, tab, no-break space) may appear between tokens.
Keywords, function names, and column letters are case-insensitive.

```ebnf
formula     = "=" , expression ;
expression  = comparison ;
comparison  = concat , { ( "=" | "<>" | "<" | "<=" | ">" | ">=" ) , concat } ;
concat      = additive , { "&" , additive } ;
additive    = term , { ( "+" | "-" ) , term } ;
term        = unary , { ( "*" | "/" ) , unary } ;
unary       = { "-" | "+" } , power ;
power       = primary , [ "^" , unary ] ;               (* right-assoc *)
primary     = number | string | boolean | reference
            | call | "(" , expression , ")" ;
number      = digit , { digit } , [ "." , digit , { digit } ]
            | "." , digit , { digit } ;
string      = '"' , { any char but '"' | '""' } , '"' ;
boolean     = "TRUE" | "FALSE" ;
call        = name , "(" , [ expression , { "," , expression } ] , ")" ;
name        = letter , { letter | digit | "." | "_" } ;
reference   = cell , [ ":" , cell ]
            | column , ":" , column
            | "[" , [ "@" ] , header , "]" ;
cell        = column , row ;
column      = letter , { letter } ;                      (* A … ZZZ *)
row         = nonzero digit , { digit } ;
header      = { any char but "]" | "]]" } ;
```

Precedence, lowest to highest: comparison, `&`, `+ -`, `* /`, unary
`- +`, `^`. Comparisons and binary operators are left-associative; `^` is
right-associative and binds tighter than unary minus, so `-2^2` is `-4`
and `2^-1` is `0.5`. `=` inside an expression is comparison. A name
followed by `(` is a call; `TRUE`/`FALSE` without `(` are booleans; any
other bare name that is not a cell reference is `#NAME?`.

Limits: a formula of at most 8,192 bytes, nesting (parentheses, calls,
unary operators, `^`) at most 64 deep, and a syntax tree at most 256 deep
(a chain `A2+A3+…` adds one level per operator; use `SUM` for long lists);
beyond any of them, the cell is `#ERROR!`.

## Operators

- Arithmetic `+ - * / ^`: operands are numbers; `TRUE`/`FALSE` count as 1
  and 0, empty as 0; text (even `"5"`) and ranges are `#VALUE!`. `x/0` is
  `#DIV/0!`. `^` uses the `libm` crate on every target (see Determinism).
- `&` joins the operands' rendered texts (numbers in the table's format,
  booleans `TRUE`/`FALSE`, empty as nothing).
- Comparisons give booleans. Same kind: numbers by value, text by its
  Unicode lowercase form code point by code point (`"Abc" = "abc"`),
  `FALSE < TRUE`. Empty compares as 0 with a
  number, `""` with text, `FALSE` with a boolean. Different kinds: equality
  is false, order is number < text < boolean.
- A range of more than one cell where one value is expected (`=B2:B3+1`,
  `=[Qty]` in a table of several rows) is `#VALUE!`; a one-cell range is
  its cell.

## Functions (v1)

Arguments that are ranges are flattened row by row. "Numbers in ranges"
means the numeric cells of a range; text, booleans, and empty cells in a
range are skipped. A scalar argument is coerced as for arithmetic.

| Function | Result |
|----------|--------|
| `SUM(x, …)` | sum of numbers; no numbers: 0 |
| `AVERAGE(x, …)`, `AVG` | mean of numbers; none: `#DIV/0!` |
| `COUNT(x, …)` | count of numbers (errors not counted, not propagated) |
| `COUNTA(x, …)` | count of non-empty values, errors included |
| `MIN(x, …)`, `MAX(x, …)` | smallest, largest number; none: 0 |
| `ROUND(x, [digits])` | half away from zero on the 15-digit decimal, digits default 0, may be negative: `ROUND(1.005, 2)` = 1.01, `ROUND(1250, -2)` = 1300 |
| `ABS(x)` | absolute value |
| `IF(cond, then, [else])` | only the chosen branch is evaluated; `else` defaults to `FALSE`; cond: number ≠ 0, boolean, empty is false, text is `#VALUE!` |
| `AND(x, …)`, `OR(x, …)` | booleans and numbers (≠ 0) in ranges and scalars; no such values: `#VALUE!` |
| `NOT(x)` | negation of the coerced boolean |
| `CONCAT(x, …)` | rendered texts joined, ranges row by row |
| `LEN(x)` | Unicode scalar values in the rendered text |
| `LOOKUP(value, search, result)` | exact match (`=` rules) of `value` in `search`, a single row or column; returns the cell at the same position in `result`, which must have the same number of cells (else `#VALUE!`); no match: `#N/A` |

**`LOOKUP` differs from classic spreadsheets.** There, `LOOKUP` assumes
the search range is sorted ascending and returns the row of the largest
value not above the one wanted, so a missing or unsorted value silently
gives a wrong row. Here `LOOKUP` is an exact match: the search range may be
in any order, the first equal cell wins, and no equal cell is `#N/A`. With
codes `30, 10, 50, 20` in that order, `LOOKUP(20, …)` finds the fourth row
and `LOOKUP(15, …)` is `#N/A`, where a classic lookup would return the row
of `10`. Error cells in the search range are skipped. An approximate
variant may come later under its own name; `LOOKUP` keeps this meaning.

An unknown function is `#NAME?`; a wrong number of arguments is `#VALUE!`.

## Errors

| Text | When |
|------|------|
| `#ERROR!` | the formula does not parse, or exceeds the limits |
| `#NAME?` | unknown function or bare name |
| `#REF!` | a cell, range, or header outside the table, unknown or ambiguous |
| `#VALUE!` | wrong type, wrong argument count, range used as one value, non-finite result, text with `%%` |
| `#DIV/0!` | division by zero, `AVERAGE` of no numbers |
| `#N/A` | `LOOKUP` found nothing |
| `#CYCLE!` | the cell is on a reference cycle |

Errors are values, and they propagate unchanged: **a cell that depends on
an error cell shows the upstream error, not a new one.** If `A2` is
`#REF!`, then `=A2+1`, `=SUM(A2:A5)`, `=CONCAT("x", A2)`, and a cell
that reads such a cell are all `#REF!`. Operands are checked for errors
before they are converted, so `="text"+A2` is also `#REF!`, not
`#VALUE!`. This holds for all seven errors, `#ERROR!` and `#N/A`
included, and for `#CYCLE!`: a cell that reads a cycle is `#CYCLE!`.

The rules in detail:

- With several errors, the first in evaluation order wins: left operand
  before right, arguments left to right, ranges row by row.
- The formula's own mistakes come before its inputs: an unknown function
  is `#NAME?` and a wrong argument count `#VALUE!`, whatever the arguments
  hold. A range of several cells used as one value is `#VALUE!`, whatever
  its cells hold.
- Exceptions: `COUNT` skips errors, `COUNTA` counts them as non-empty
  cells, `IF` never evaluates the branch it does not take, and `LOOKUP`
  skips error cells in its search range (an error in the found result
  cell propagates).

The parser never panics: anything it cannot read is `#ERROR!` in that cell
only.

## Dependencies, cycles, and order

Every formula's references are collected statically from its syntax tree,
including both `IF` branches, ranges expanded to their cells. Formula cells
and their references form a graph; plain cells are leaves. Strongly
connected components (iterative Tarjan, no recursion) find cycles: every
formula cell in a component of two or more cells, or referring to itself,
is `#CYCLE!`. A cell that reads a `#CYCLE!` cell gets `#CYCLE!` by normal
error propagation. Because the graph is static, a cycle through an `IF`
branch that is never taken is still a cycle.

Formula cells are evaluated once each, in a fixed topological order of
that graph (dependencies first; Tarjan's order from the cells in row-major
order). Evaluation is pure:
the result depends only on the cell texts, not on the cells' order in the
file or the evaluation order (a test permutes cells and compares).

## Rows inserted, deleted, moved, or sorted

A structural edit (`InsertRow`, `DeleteRow`, `MoveRow`, `InsertColumn`,
`DeleteColumn`, `MoveColumn`, `Sort` in `plan_table_edit`) rewrites the
A1 references in every formula comment of the table in the same patch,
so each reference keeps pointing at the same cell (spreadsheet
semantics). Only the bytes of the rewritten references change; spacing,
letter case outside them, string literals, and header references stay
byte-identical. A formula that does not parse is left alone entirely
(it evaluates to `#ERROR!`).

- **Insert** a row or column: references at or after the insertion
  point shift by one. A range grows when the insert falls inside it
  (between its corners, edges included on the far side): inserting
  before the row after a range leaves it unchanged, inserting at its
  first row shifts the whole range, and inserting inside expands it.
  The same rules apply to whole-column references (`B:B`) on a column
  insert.
- **Delete** a row or column: references below/right of it shift up
  (back) by one. A reference to the deleted row or column becomes
  `#REF!` (written into the formula, so the cell shows `#REF!` with
  the usual propagation). A range that contains the deleted line
  shrinks by one, including when the deleted line is one of its edges
  (`=SUM(A2:A5)` deleting row 2 becomes `=SUM(A2:A4)` over the
  survivors); a range whose every cell is deleted becomes `#REF!`.
  A whole-column reference to the deleted column becomes `#REF!`;
  one spanning it shrinks.
- **Move / sort**: every reference is remapped to its cell's new
  address, so a formula moved with its row keeps reading the same
  cells, and a range keeps naming the same cells (its corners are
  re-normalized). Sort remaps by the same permutation that reorders
  the rows.

`[Name]` and `[@Name]` are never rewritten: they follow their header
and row by name through every structural edit, which is why they
remain the robust choice for tables meant to be sorted. Renaming a
header still breaks them (`#REF!`).

## Fill down, duplicate, and set alignment

Two further `plan_table_edit` operations copy cells, and one rewrites
the delimiter row:

- **Fill down** (`FillDown { column, from_row, to_row }`): every body
  row from `from_row` down to `to_row` receives the source cell's
  whole shown content — its value part and its trailing formula
  comment, if any. No reference is rewritten: a relative A1
  reference copies **verbatim**, so every filled row reads the same
  source cell, while a `[@Name]` reference follows the formula's own
  row and each filled row computes from its own row (this is the one
  deliberate exception to the rewriting rules above). Filling from
  an empty cell clears the rows below; a short target row grows the
  missing cell. Ranges are refused with `out_of_range` when
  `from_row` is 0 or past `to_row`, when `to_row` is past the last
  body row, or when the column is outside the header.
- **Duplicate row / column** (`DuplicateRow { row }`,
  `DuplicateColumn { column }`): a byte-for-byte copy of the row (or
  column, delimiter segment included) is inserted right below (to
  the right of) the original. The copy keeps the original's formula
  text verbatim, so a relative A1 reference reads the same cell from
  both copies while `[@Name]` follows each copy's own row; the
  surviving cells are rewritten exactly like an insert at the copy's
  position, in the same patch. A duplicated column's header gains
  the next free numeric suffix (`" 2"`, then `" 3"`, …) so header
  names stay unique and `[Name]` keeps reading the original column.
- **Set column alignment** (`SetAlignment { column, alignment }` with
  `left`, `center`, `right`, or `none`): only that column's delimiter
  segment is rewritten — its dash count and spacing style stay
  (tight stays tight), only the colons change. Setting the alignment
  the column already has changes nothing.

## Determinism

No time, randomness, environment locale, or host state. The number format
comes from the table only. Arithmetic is IEEE 754 binary64, with
summation in a fixed order (row by row). `^` uses `libm::pow` on native and
WASM alike, so results are bit-identical; rendering rounds to 15
significant digits, which also hides any last-bit difference. A test
checks that native and WASM produce byte-identical patches for the same
request.

## Limits

Target: 2,000 body rows × 30 columns with a formula in every row recalculated
in under 50 ms natively (release build). The cost is linear in cells plus
references. The engine has no hard row limit; ranges are clipped to the
table, so a reference cannot make the work larger than the table.

## Merges

Values are derived. When a three-way merge combines one device's change of
an input with another device's change of a formula, the merged table may
hold stale values (each side computed its own); a recalculation fixes them,
and both devices compute the same bytes. A conflict inside one cell (both
sides changed it) is an ordinary text conflict. Sync and merge never
recalculate on their own: a client recalculates when the user edits the
table or asks for it, so devices do not race to write derived values.

## Out of scope for v1

- References to other tables and to note properties (design draft
  section 9; both need a stable way to name a table).
- Absolute `$A$1`, named ranges, dates and times, percentages,
  currencies, exponents in cells.
- Formatting rules, conditional formatting, column types (OPEN-2).
- Automatic recalculation on sync.

## CSV sheets

A CSV/TSV sheet uses the same engine. Row 1 is the header; a body cell whose
text starts with `=` holds the formula text after `=`. `pkm_core::sheet`
evaluates those cells and returns the shown values to the UI; it never writes
them to the CSV. Editing any cell still plans one byte patch, so the formula
text and every other byte of the file survive. Number formats are inferred
from plain cells exactly as for tables. XLSX export (`pkm-xlsx`, MIT, export
only) writes the shown values together with the formula text and its cached
value; it never modifies the vault.
