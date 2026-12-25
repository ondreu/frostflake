# Table formulas

Formulas live only in CSV: in `.csv`/`.tsv` sheet files and in `csv`/`tsv`
fenced code blocks inside notes. Markdown tables hold no formulas; a
`%% … %%` in a Markdown cell is plain text. The user decision of December 14
removed the old `value %% =FORMULA %%` Markdown cell storage, its
recalculation path and the `recalculateTable` bindings, with no backwards
compatibility. `pkm-formula` stays as the one engine ([design](design/flows/tables.md)).

## Storage and display

A body cell whose text starts with `=` holds a formula; row 0 is the
header. The formula text is stored as written. On read, the shared core
runs the engine and returns one display value per formula cell; the app
shows that value and never writes it back to the CSV or the note. Editing
the cell writes the formula text, not the computed value. CSV/TSV fences
are edited as byte patches inside the fence, so the note stays ordinary
Markdown that any editor can open.

## Values

| Kind    | Cell text when rendered | From a plain cell                       |
|---------|-------------------------|-----------------------------------------|
| number  | formatted (below)       | text that parses as a number, a percentage, an amount of money, a date or a time |
| boolean | `TRUE`, `FALSE`         | `TRUE` / `FALSE`, any letter case       |
| text    | as is, escaped          | anything else                           |
| empty   | empty value part        | empty or only spaces                    |
| error   | the error's text        | one of the error texts below            |

A number carries its **look**: `15 %`, `$3.50`, `120 Kč`, `2026-03-08`, `13:04`. A formula's
result takes the look of what it is made from, as in Excel: a sum of prices is a price, a date
plus 7 is a date, the difference of two dates is a plain number of days. Dates are written
`2026-03-08`, times `13:04` or `13:04:05`, both together `2026-03-08 13:04`. They count days from
the end of 1899, as Excel does. `25.12.2026` is read as a date too. `8/3/2026` is text, because it is March to some and August to
others.

Plain cells are read as their raw text; inline Markdown is not interpreted (`**5**` is text).
Numbers are IEEE 754 doubles.

## Numbers

Each table has one **number format**: a decimal separator (`.` or `,`) and
an optional group (thousands) separator (space, no-break space U+00A0, `,`
or `.`, never the decimal one).

**Inference.** Only plain body cells count, never a formula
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
optional decimal separator and digits, with a percent sign or a currency around it.
Anything else, including `1.5` in a decimal-comma table, is text. The formula
language itself always writes numbers with a point (`ROUND(A2, 2)`,
`0.5*B2`), independent of the table format.

**Formatting:** round to 15 significant digits (as spreadsheets show), take
the shortest decimal that reads back as that double, never an exponent;
`-0` renders `0`; the integer part is grouped by three with the group
separator; the decimal point becomes the table's decimal separator.
Infinite or NaN results are `#NUM!` instead.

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
| `B2`, `$B$2`, `B$2`, `$B2` | one cell; letters any case; `$` holds the column or row in a copy |
| `B2:C5`     | a rectangle, read row by row                               |
| `B:B`, `B:D`| whole columns, header row included, as in Excel; a header that is text is skipped by sums |
| `[Qty]`     | the body rows of the column whose header is `Qty`          |
| `[@Qty]`    | the cell of column `Qty` in the formula's own row          |
| `'Costs'!B2`, `Costs!B2:C5`, `Costs!B:B` | the same in another sheet (below) |

Header names match after trimming (the formula's own `\|` is read as `|`
before parsing), ignoring letter case
(Unicode lowercase). A name no header has, or that two headers share, is
`#REF!`. Inside brackets `]` is written `]]`. A cell beyond the
table's last column or row is empty, as in Excel, and so are the missing cells of
a short row. `[@…]` in a header cell cannot occur (header
cells hold no formulas).

### Other sheets

- **In a note**, a formula of a CSV block reads the note's other tables by name: the heading above
  the table (`'Costs'!B2`), or `Table 2` where there is no heading of its own. The name is never
  translated. A Markdown table can be read; it holds no formulas itself.
- **In a CSV file**, a sheet is another CSV file in the same folder: `'Costs'!B2` reads
  `Costs.csv`. At most 16 files are read for one table. A name with `/` or `\` is `#REF!`: a
  formula does not reach out of its folder. The other file is read when the table is opened or
  changed.
- A name that no sheet has is `#REF!`; a circle over sheets is `#CYCLE!`.

### What moves a reference

| Change in the grid | References |
|---|---|
| Insert, delete or move a row or column, keep a sort | every formula of that sheet and of the note's other CSV blocks follows the cells it read, in one edit; a deleted cell becomes `#REF!` |
| Drag a selection to another place | formulas that read the moved cells follow them, `$` or not, also those of the other CSV blocks; the moved formulas follow only cells that moved with them |
| Fill handle, Fill down, duplicate, copy and paste, Ctrl+Enter over a range | the copy is shifted by its distance (`=B2*C2` becomes `=B3*C3`); what `$` holds stays (`=B2*$D$1` becomes `=B3*$D$1`) |

**F4** in a formula goes round `B2`, `$B$2`, `B$2`, `$B2` for the reference at the cursor.
References in other CSV files are not rewritten. Row 1 holds names, so an `=` there is text.

## Grammar (EBNF)

Whitespace (space, tab, no-break space) may appear between tokens.
Keywords, function names, and column letters are case-insensitive.

```ebnf
formula     = "=" , expression ;
expression  = comparison ;
comparison  = concat , { ( "=" | "<>" | "<" | "<=" | ">" | ">=" ) , concat } ;
concat      = additive , { "&" , additive } ;
additive    = term , { ( "+" | "-" ) , term } ;
term        = power , { ( "*" | "/" ) , power } ;
power       = unary , { "^" , unary } ;                  (* left-assoc *)
unary       = { "-" | "+" } , percent ;
percent     = primary , { "%" } ;
primary     = number | string | boolean | error | reference
            | call | "(" , expression , ")" ;
number      = digit , { digit } , [ "." , digit , { digit } ]
            | "." , digit , { digit } ;       (* then an exponent, 1.5E+3 *)
string      = '"' , { any char but '"' | '""' } , '"' ;
boolean     = "TRUE" | "FALSE" ;
call        = name , "(" , [ expression , { "," , expression } ] , ")" ;
name        = letter , { letter | digit | "." | "_" } ;
reference   = [ sheet , "!" ] , ( cell , [ ":" , cell ] | column , ":" , column )
            | "[" , [ "@" ] , header , "]" ;
sheet       = name | "'" , { any char but "'" | "''" } , "'" ;
cell        = column , row ;
column      = [ "$" ] , letter , { letter } ;            (* A … ZZZ *)
row         = [ "$" ] , nonzero digit , { digit } ;
header      = { any char but "]" | "]]" } ;
```

Precedence is Excel's, lowest to highest: comparison, `&`, `+ -`, `* /`, `^`, the
sign, `%`. All binary operators go from left to right, so `-2^2` is `4` and `2^3^2` is
`64`, as in Excel. `=` inside an expression is comparison. A name
followed by `(` is a call; `TRUE`/`FALSE` without `(` are booleans; any
other bare name that is not a cell reference is `#NAME?`.

Limits: a formula of at most 8,192 bytes, nesting (parentheses, calls,
unary operators, `^`) at most 64 deep, and a syntax tree at most 256 deep
(a chain `A2+A3+…` adds one level per operator; use `SUM` for long lists);
beyond any of them, the cell is `#ERROR!`.

## Operators

- Arithmetic `+ - * / ^`: operands are numbers; `TRUE`/`FALSE` count as 1
  and 0, empty as 0; text that reads as a number counts as it (`"5"+1` is 6), other text
  and ranges are `#VALUE!`. `x/0` is
  `#DIV/0!`. `^` uses the `libm` crate on every target (see Determinism).
- `&` joins the operands' rendered texts, as the cells show them (numbers in the table's format,
  dates and money in their look, where Excel would put the plain number,
  booleans `TRUE`/`FALSE`, empty as nothing).
- Comparisons give booleans. Same kind: numbers by value, text by its
  Unicode lowercase form code point by code point (`"Abc" = "abc"`),
  `FALSE < TRUE`. Empty compares as 0 with a
  number, `""` with text, `FALSE` with a boolean. Different kinds: equality
  is false, order is number < text < boolean.
- A range of more than one cell where one value is expected (`=B2:B3+1`,
  `=[Qty]` in a table of several rows) is `#VALUE!`; a one-cell range is
  its cell.

## Functions

Arguments that are ranges are flattened row by row. Text, booleans and empty cells in a range are
skipped by sums and averages; a single argument is converted as for arithmetic. Conditions
(`SUMIF`, `COUNTIFS` …) take `">5"`, `"<>done"` and the wildcards `*`, `?` and `~`.

| Function | Result |
|----------|--------|
| `SUM(value, …)` | Adds numbers |
| `SUMIF(range, condition, [values])` | Adds the values where a condition holds, such as ">5" |
| `SUMIFS(values, range, condition, …)` | Adds the values where every condition holds |
| `SUMPRODUCT(range, …)` | Multiplies ranges cell by cell and adds the products |
| `SUBTOTAL(kind, range, …)` | Adds (kind 9), averages (1), counts (2) … without the subtotals inside |
| `PRODUCT(value, …)` | Multiplies numbers |
| `SUMSQ(value, …)` | Adds the squares of numbers |
| `ROUND(number, [digits])` | Rounds a number |
| `ROUNDUP(number, [digits])` | Rounds away from zero |
| `ROUNDDOWN(number, [digits])` | Rounds towards zero |
| `TRUNC(number, [digits])` | Cuts off decimals |
| `INT(number)` | Rounds down to a whole number |
| `MROUND(number, multiple)` | Rounds to the nearest multiple |
| `CEILING(number, [multiple])` | Rounds up to a multiple |
| `FLOOR(number, [multiple])` | Rounds down to a multiple |
| `EVEN(number)` | Rounds up to an even number |
| `ODD(number)` | Rounds up to an odd number |
| `ABS(number)` | A number without its sign |
| `SIGN(number)` | 1, 0 or -1 by the sign |
| `MOD(number, divisor)` | What is left after dividing |
| `QUOTIENT(number, divisor)` | The whole part of a division |
| `POWER(number, power)` | A number to a power, as ^ |
| `SQRT(number)` | The square root |
| `EXP(number)` | e to a power |
| `LN(number)` | The natural logarithm |
| `LOG(number, [base])` | The logarithm, to base 10 without one |
| `LOG10(number)` | The logarithm to base 10 |
| `PI()` | The number π |
| `SIN(angle)` | The sine of an angle in radians |
| `COS(angle)` | The cosine of an angle in radians |
| `TAN(angle)` | The tangent of an angle in radians |
| `ASIN(number)` | The angle with this sine |
| `ACOS(number)` | The angle with this cosine |
| `ATAN(number)` | The angle with this tangent |
| `ATAN2(x, y)` | The angle of the point x, y |
| `RADIANS(degrees)` | Degrees as radians |
| `DEGREES(radians)` | Radians as degrees |
| `GCD(value, …)` | The greatest common divisor |
| `LCM(value, …)` | The least common multiple |
| `FACT(number)` | The factorial |
| `COMBIN(number, chosen)` | How many ways to choose some of a number |
| `AVERAGE(value, …)`, `AVG` | The mean of numbers |
| `AVERAGEIF(range, condition, [values])` | The mean of the values where a condition holds |
| `AVERAGEIFS(values, range, condition, …)` | The mean of the values where every condition holds |
| `COUNT(value, …)` | How many numbers |
| `COUNTA(value, …)` | How many filled cells |
| `COUNTBLANK(range)` | How many empty cells |
| `COUNTIF(range, condition)` | How many cells a condition holds for |
| `COUNTIFS(range, condition, …)` | How many rows every condition holds for |
| `MIN(value, …)` | The smallest number |
| `MAX(value, …)` | The largest number |
| `MINIFS(values, range, condition, …)` | The smallest value where every condition holds |
| `MAXIFS(values, range, condition, …)` | The largest value where every condition holds |
| `MEDIAN(value, …)` | The number in the middle |
| `MODE(value, …)`, `MODE.SNGL` | The most frequent number |
| `LARGE(range, place)` | The largest number, the second largest and so on |
| `SMALL(range, place)` | The smallest number, the second smallest and so on |
| `RANK(number, range, [upwards])`, `RANK.EQ` | The place of a number among others |
| `PERCENTILE(range, share)`, `PERCENTILE.INC` | The number a share of the others lies below |
| `QUARTILE(range, quarter)`, `QUARTILE.INC` | The number a quarter, a half or three of the others lie below |
| `STDEV(value, …)`, `STDEV.S` | The standard deviation of a sample |
| `STDEVP(value, …)`, `STDEV.P` | The standard deviation of all values |
| `VAR(value, …)`, `VAR.S` | The variance of a sample |
| `VARP(value, …)`, `VAR.P` | The variance of all values |
| `GEOMEAN(value, …)` | The geometric mean |
| `IF(condition, then, [else])` | One value or another |
| `IFS(condition, value, …)` | The value of the first condition that holds |
| `SWITCH(value, case, result, …)` | The result of the case a value equals, or a last one without a case |
| `CHOOSE(place, value, …)` | The value in a place of a list |
| `IFERROR(value, otherwise)` | Another value in place of an error |
| `IFNA(value, otherwise)` | Another value where a lookup found nothing |
| `AND(condition, …)` | True when all are |
| `OR(condition, …)` | True when one is |
| `XOR(condition, …)` | True when an odd number are |
| `NOT(condition)` | Turns true and false round |
| `TRUE()` | True |
| `FALSE()` | False |
| `LOOKUP(value, search, [result])` | Finds an equal cell of a range, else in a sorted one the last below it, and gives the cell in the same place of result |
| `VLOOKUP(value, table, column, [sorted])` | Finds a value in the first column of a table and gives the cell of that row in a column; write FALSE for an exact match |
| `HLOOKUP(value, table, row, [sorted])` | The same along the first row of a table |
| `XLOOKUP(value, search, result, [if none], [match], [from])` | Finds an equal cell, in any order, and gives the cell in the same place of result |
| `MATCH(value, range, [match])` | The place of a value in a range; write 0 for an exact match |
| `XMATCH(value, range, [match], [from])` | The place of an equal cell in a range |
| `INDEX(range, row, [column])` | The cell in a row and column of a range |
| `ROW([cell])` | The row number of a cell, or of this one |
| `COLUMN([cell])` | The column number of a cell, or of this one |
| `ROWS(range)` | How many rows a range has |
| `COLUMNS(range)` | How many columns a range has |
| `CONCAT(value, …)`, `CONCATENATE` | Joins texts |
| `TEXTJOIN(between, skip empty, value, …)` | Joins texts with something between them |
| `LEN(text)` | How long a text is |
| `LEFT(text, [count])` | The first letters |
| `RIGHT(text, [count])` | The last letters |
| `MID(text, start, count)` | Letters from the middle |
| `TEXTBEFORE(text, mark, [which])` | The text before a mark |
| `TEXTAFTER(text, mark, [which])` | The text after a mark |
| `FIND(wanted, text, [start])` | Where a text is in another, in the same case |
| `SEARCH(wanted, text, [start])` | Where a text is in another, in any case, with * and ? |
| `SUBSTITUTE(text, old, new, [which])` | Puts one text in place of another |
| `REPLACE(text, start, count, new)` | Puts a text in place of some letters |
| `TRIM(text)` | A text without needless spaces |
| `CLEAN(text)` | A text without line breaks and control characters |
| `UPPER(text)` | In capitals |
| `LOWER(text)` | In small letters |
| `PROPER(text)` | Each word with a capital |
| `REPT(text, times)` | A text several times |
| `EXACT(text, text)` | Whether two texts are the same, case too |
| `TEXT(value, format)` | A number or date written as a format says, such as "0.00" or "d mmm yyyy" |
| `FIXED(number, [digits], [ungrouped])` | A number as text with so many decimals |
| `VALUE(text)` | A text as a number |
| `NUMBERVALUE(text, [decimal mark], [group mark])` | A text as a number with given marks |
| `CHAR(number)` | The character with a number |
| `CODE(text)` | The number of the first character |
| `UNICHAR(number)` | The Unicode character with a number |
| `UNICODE(text)` | The Unicode number of the first character |
| `T(value)` | A text, or nothing for anything else |
| `N(value)` | A number, or 0 for a text |
| `ISBLANK(value)` | Whether a cell is empty |
| `ISNUMBER(value)` | Whether it is a number |
| `ISTEXT(value)` | Whether it is a text |
| `ISNONTEXT(value)` | Whether it is no text |
| `ISLOGICAL(value)` | Whether it is TRUE or FALSE |
| `ISERROR(value)` | Whether it is an error |
| `ISERR(value)` | Whether it is an error but #N/A |
| `ISNA(value)` | Whether it is #N/A |
| `ISEVEN(number)` | Whether a number is even |
| `ISODD(number)` | Whether a number is odd |
| `NA()` | The error #N/A |
| `ERROR.TYPE(value)` | The number of an error, #N/A for none |
| `TODAY()` | The date today |
| `NOW()` | The date and time now |
| `DATE(year, month, day)` | A date from its parts |
| `TIME(hours, minutes, seconds)` | A time from its parts |
| `YEAR(date)` | The year of a date |
| `MONTH(date)` | The month of a date, 1 to 12 |
| `DAY(date)` | The day of a date, 1 to 31 |
| `HOUR(time)` | The hour of a time |
| `MINUTE(time)` | The minute of a time |
| `SECOND(time)` | The second of a time |
| `WEEKDAY(date, [kind])` | The day of the week, 1 for Sunday; with kind 2 1 for Monday |
| `WEEKNUM(date, [kind])` | The week of the year |
| `ISOWEEKNUM(date)` | The week of the year as in Europe |
| `EDATE(date, months)` | The same day some months later |
| `EOMONTH(date, months)` | The last day of a month some months later |
| `DAYS(end, start)` | How many days lie between two dates |
| `DATEDIF(start, end, unit)` | Whole years ("Y"), months ("M") or days ("D") between two dates |
| `DATEVALUE(text)` | A text as a date |
| `TIMEVALUE(text)` | A text as a time |
| `NETWORKDAYS(start, end, [holidays])` | How many working days, both ends included |
| `WORKDAY(start, days, [holidays])` | The day some working days later |
| `PMT(rate, periods, loan, [rest], [at start])` | The payment of a loan for each period |
| `IPMT(rate, period, periods, loan, [rest], [at start])` | The interest in one payment |
| `PPMT(rate, period, periods, loan, [rest], [at start])` | The repayment in one payment |
| `PV(rate, periods, payment, [future], [at start])` | What payments are worth now |
| `FV(rate, periods, payment, [present], [at start])` | What savings grow to |
| `NPER(rate, payment, present, [future], [at start])` | How many periods it takes |
| `RATE(periods, payment, present, [future], [at start], [guess])` | The interest rate for each period |
| `NPV(rate, value, …)` | What later payments are worth now |
| `IRR(payments, [guess])` | The rate at which payments are worth nothing |

- **`LOOKUP`** first looks for the value itself, in any order; only without it does it take the
  largest smaller value, as Excel does in a sorted range. In Excel an unsorted range can give
  another row, so the export says it.
- **`IF`, `IFERROR`, `IFNA`, `IFS`, `SWITCH`, `CHOOSE`** work out only the branch that they take.
- **`TODAY` and `NOW`** are the local time of the device, at the moment the table is shown or
  changed. They do not tick by themselves.
- **`TEXT`** knows digits, thousands, percent, exponents, dates, times and sections for negative
  numbers and text.

An unknown function is `#NAME?`; a wrong number of arguments is `#VALUE!`.

The list is the engine's own (`crates/pkm-formula/src/functions.rs`): the evaluator calls a function
through its entry there, and the entry carries the name, the arguments and one line about it. The grid's
completion, what the assistant is told, and the MCP server's `help` topic are written from it, and a test
fails when a function has no description, when this table differs, or when the app's copy is out of date.

## What the assistant and MCP clients get

- Reading a sheet or CSV block gives every formula cell with its formula, its present value and, for an
  error, what it means.
- A change is answered with the values of all formula cells as they are after it, errors first. There is no
  recalculate tool: nothing is stored that could be stale.
- A formula that cannot work whatever the cells hold is refused before anything is written: an unknown
  function (with the closest ones and the whole list), a wrong number of arguments, `;`, a bare word.
- A Markdown table never takes a formula; the refusal names the change that turns it into a CSV block.
- A sort can keep rows at the end in place, such as a total.
- Formulas that read another table of the note, or a CSV file beside the file, are worked out in every
  client: app, desktop, assistant and MCP.

## Errors

| Text | When |
|------|------|
| `#ERROR!` | the formula does not parse, or exceeds the limits |
| `#NAME?` | unknown function or bare name |
| `#REF!` | a deleted cell, a sheet or header that is not there, or a header that two columns share |
| `#VALUE!` | wrong type, wrong argument count, range used as one value |
| `#NUM!` | a number that cannot be: `SQRT(-1)`, too large a result, a rate that is not found |
| `#NULL!` | only from a file or typed; nothing here makes it |
| `#DIV/0!` | division by zero, `AVERAGE` of no numbers |
| `#N/A` | a lookup found nothing, or `NA()` |
| `#CYCLE!` | the cell is on a reference cycle |

Errors are values, and they propagate unchanged: **a cell that depends on
an error cell shows the upstream error, not a new one.** If `A2` is
`#REF!`, then `=A2+1`, `=SUM(A2:A5)`, `=CONCAT("x", A2)`, and a cell
that reads such a cell are all `#REF!`. Operands are checked for errors
before they are converted, so `="text"+A2` is also `#REF!`, not
`#VALUE!`. This holds for all errors, `#ERROR!` and `#N/A`
included, and for `#CYCLE!`: a cell that reads a cycle is `#CYCLE!`.

The rules in detail:

- With several errors, the first in evaluation order wins: left operand
  before right, arguments left to right, ranges row by row.
- The formula's own mistakes come before its inputs: an unknown function
  is `#NAME?` and a wrong argument count `#VALUE!`, whatever the arguments
  hold. A range of several cells used as one value is `#VALUE!`, whatever
  its cells hold.
- Exceptions: `COUNT` skips errors, `COUNTA` counts them as non-empty
  cells, `IF` and its kin never evaluate the branch they do not take, lookups
  skip error cells in the range they search, and `IFERROR`, `IFNA`, `ISERROR`,
  `ISERR`, `ISNA` and `ERROR.TYPE` take an error as their input.
- `#ERROR!` and `#CYCLE!` are this app's own; Excel has no such texts and
  refuses the formula or shows 0 instead.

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
- **Move**: a reference to one cell follows it. A range follows its
  block: a line moved within it stays in it, one moved out leaves it,
  and one moved in between its lines joins it.
- **Sort**: a reference to one cell follows it. A range whose lines are
  still side by side after the sort follows them; one whose lines were
  sorted apart is left as it was, as in a spreadsheet, and so names the
  cells now in that place.
- A range that begins in the header row keeps that corner through every
  row edit; only its other end moves.

`[Name]` and `[@Name]` are never rewritten: they follow their header
and row by name through every structural edit, which is why they
remain the robust choice for tables meant to be sorted. Renaming a
header still breaks them (`#REF!`).

## Fill down, duplicate, and set alignment

Two further `plan_table_edit` operations copy cells, and one rewrites
the delimiter row. These act on Markdown tables, which hold plain text; the
CSV grid writes its own cells and shifts the references of a copy
("What moves a reference" above):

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

No randomness, environment locale, or host state. The one exception is the clock of `TODAY` and
`NOW`, which the host sets. The number format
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

## XLSX and CSV files

What a cell means in a file is decided in the core (`sheet_exchange.rs`), for every client; ExcelJS
only reads and writes the container. A round trip through XLSX keeps values, formulas, sheets with
their names, number formats (decimals, thousands, percent, money, dates, times), bold, italic,
struck-through text, code and links.

**Export.** XLSX takes the whole note, or a CSV file with the files its formulas read. CSV takes one
table, with the values of its formulas or with their text. **Import** makes new sheets in the note; on
the page of an XLSX file it makes a CSV file (one sheet) or a note (several). A CSV file must be UTF-8.

The file that is read is never written. An export is always a new file: on the desktop a name that is
taken is refused, in the browser it is a download.

**What is lost is said first**, with the cells, and nothing is saved until the user goes on:

| Direction | Said |
|---|---|
| To XLSX | formulas that do not work here (saved as text); numbers of more than 15 digits (text); `[Name]` references (cell addresses); `LOOKUP`; texts made from dates, percentages or money (Excel puts the plain number in them); own signs for thousands and decimals; links to notes and pictures; text over 32,767 characters; changed sheet names |
| To CSV | formulas, unless their text is chosen |
| From XLSX | formulas that come out differently here (their value is kept); texts made from dates, percentages or money; number formats a table does not have; text that reads as a number; text that begins with `=` (it gets a space before it); times to a fraction of a second (rounded to the second); merged cells; colours, borders, alignment and fonts; comments; charts and pivot tables; pictures; macros; conditional formats and validation; hidden rows, columns and sheets; protection; named ranges (cell addresses) |

A formula of a file is kept only if it gives the value that the file holds for it.
A note takes sheets of up to 2,000 rows and 128 columns; a larger one is refused with its size, never cut.
Before a workbook is opened it is checked (`packages/ui/src/xlsx-guard.ts`): at most 50 MB, 5,000 files
in it, 256 MB unpacked (counted while unpacking, not taken from the file), and 1,000,000 cells over all
sheets, the empty ones between them included. A CSV file made from a workbook begins with a byte order
mark, or Excel would read its letters wrongly.

## What needs the other tables

A change that keeps what a formula *shows* must know the tables it reads. Sorting by such a column and
"Convert back to Markdown table" read them, in a note and beside a CSV file, and are refused with the
name of the one that cannot be read (`sheet_unreadable`).

## Files whose formulas follow

When cells of a CSV file move (rows and columns inserted, deleted, moved or sorted, or a selection
dragged), the formulas of the other CSV files in the folder that read them change with it, as those of
one note's tables do. The app says which files changed. All files are checked before any is written,
and when one cannot be written the others get their text back. One Undo takes every file back; a
formula written since then follows, and a file whose formulas were edited since stops the Undo.

The change is refused, with the file's name, only when a file beside it cannot be read or changed, or
when row 1, the names, would be deleted while another file reads the table (`read_elsewhere`). Each
file is written by itself, so a crash between two of them can leave one behind; its last version is in
its history.

## Merges

Results are never stored, so a merge of two devices' changes has nothing stale in it. A conflict in
one cell is an ordinary text conflict.

## What is still missing

Against Excel, for people who come from it:

- Results that fill several cells: `FILTER`, `SORT`, `UNIQUE`, `SEQUENCE`, `TRANSPOSE`, array
  formulas, array constants `{1,2}`.
- `OFFSET` and `INDIRECT`; `RAND` and `RANDBETWEEN`; `LET` and `LAMBDA`.
- Named ranges (an import turns them into addresses), whole rows `2:2`, table references
  `Table1[Qty]`, references over several sheets `Jan:Mar!B2`, the intersection of two ranges by a
  space, a range built from functions `A2:INDEX(…)`.
- `;` between arguments, slash dates, and names of functions in other languages.
- `CEILING.MATH`, `FLOOR.MATH`, `YEARFRAC`, `XIRR`, `XNPV`, hyperbolic functions, `CORREL`, `SLOPE`,
  `FORECAST` and the other functions not in the list above.
- In `TEXT`: conditions `[>100]`, colours, and fractions of a second.
- A formula in row 1; it holds the names of the columns.
- Cell formatting beyond what the text itself says, conditional formats, validation, charts.
- When rows or columns of a *Markdown* table move, CSV formulas that read it (`'Rates'!B2`) do not follow.
- Cut and paste moves no references; dragging does.
- An open table does not notice that a file beside it changed until it is opened or edited.
