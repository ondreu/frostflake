# Knap adoption plan for the Frostflake Rust core

Status: **Slice 1 merged; slice 2 implemented on `iris/knap-slice2`**
(December 15, 2026). Slice 2 pins the `for` / `endfor`, `loop.*`, filter and
diagnostic cases that daily notes, object types and meeting notes need: 185
of 188 vendored fixtures pass, 3 stay skipped with a named reason, none fail
silently. Slice 3 (full façade removal) is still open. The `pkm_web.wasm` cap
is unchanged, no cap was raised, and all rendering code ships in the lazily
loaded template module.

Frostflake will use Knap as its template language so a template written in
Frostflake stays usable in Obsidian, the same reasoning already applied to
Bases (`.base` files in the vault). Upstream was read at pinned commit
`0160089887642f27579de868ee75eb43fdf40cc8` (2026-10-02, "Bump deps"); every
claim about behaviour below refers to that commit, not to a later release.
Nothing here proposes running JavaScript in the core: the plan is a Rust port
with a host-controlled filter registry.

## Slice 2 status (implemented)

`pkm-knap` now parses and renders `for ... in ...` / `endfor` with `loop.index`,
`loop.index0`, `loop.length`, `loop.first`, `loop.last` and the legacy
`<name>_index`; iterations are separate strings joined by a line break, empty
iterations never leave blank lines, and nested loops restore the outer loop
metadata. Filter arguments stop at the next pipe, so chained filters with
arguments work; negative numeric arguments and Knap's `2n` shorthand parse as
single values. Collection interpolation renders as JSON text, matching the
pinned fixture contract.

The portable runner's host registry is a Rust implementation of the slice-2
filters (dates, durations, numbers, text, collections, Markdown and the
non-DOM HTML cleanup filters). It is test-only: `pkm-template` still registers
only our own small host set, so the lazy WASM does not carry the full Knap
catalogue. Three cases remain skipped with explicit reasons: two `map` lambdas
(`person => ...`, JS-style closure syntax) and one regex `split`; regex and
lambda execution stay outside the Rust core by design. Error messages are
plain and carry no template source.

## Slice 1 status (implemented)

`crates/pkm-knap` is the synchronous Rust engine; it owns no filters, clock or
I/O. `pkm-template` is its façade and registers our own `date`, `safe_name`,
`yaml`/`yaml_property` and the shared text filters. The vendored
`third_party/knap-fixtures/render.json` is data only, with the upstream MIT
notice in `LICENSE`; no Knap source was copied. The runner
`crates/pkm-knap/tests/portable.rs` inspects all 188 cases: 53 pass, 135 are
skipped with a named construct, and none fail silently; a regression in a
slice-1 case fails the test. The lazy `pkm_template.wasm` carries the engine
and its Brotli size is measured by the CI size step against the unchanged
80,000-byte cap.

## 1. What Knap is

Knap is a small template language that turns data into Markdown. It powers
templating in Obsidian Web Clipper and Obsidian Importer. It parses a template
into an AST and interprets that AST; it never uses `eval` or executes arbitrary
JavaScript, and the application decides which variables, resolvers and filters
a template can see [1][6]. The npm package is `knap` (v0.6.0 at the pinned
commit), ESM-first with CommonJS and TypeScript declarations, Node.js 20 or
later for the CLI, licensed MIT (`Copyright (c) 2026 Obsidian`) [1][8].

### Syntax

- Interpolation: `{{ title }}` (inner whitespace optional). Filter chains run
  left to right, with parameters after a colon: `{{ title | trim | upper }}`,
  `{{ published | date:"YYYY-MM-DD" }}`, `{{ text | truncate:(100, "…") }}` [2][3].
- Values and paths: dot notation (`author.name`), bracket notation
  (`authors[i].name`, `metadata["article:section"]`), and variable names with
  spaces for imported column headings (`{{ First name }}`) [2].
- Logic tags `{% ... %}` produce no output themselves: `if` / `elseif` /
  `else` / `endif`, `for ... in ...` / `endfor`, and `set` [4]. Operators are
  `==`, `!=`, `>`, `<`, `>=`, `<=`, `contains`, `and`/`&&`, `or`/`||`,
  `not`/`!`, parentheses, and `??` (first value treated as true; filters bind
  before `??`). Falsy values are `false`, `null`, `undefined`, empty string,
  `0` and empty array [4].
- Loop values: `loop.index` (1-based), `loop.index0`, `loop.first`,
  `loop.last`, `loop.length`, plus a legacy `item_index` named after the
  iterator. Iterations are separated by a line break; standalone logic-tag
  lines are removed [4].
- Comments `{# ... #}` are removed and never evaluated; they can span lines,
  end at the first `#}`, do not nest, and an unclosed comment is a syntax
  error [4].
- Whitespace control `{{- title -}}` and `{%- set ... -%}` trims adjacent
  whitespace [4].
- Types visible to templates: string, number, boolean, array, object, null [2].

### Data model

Variables come from the host per render call as a JSON object; Knap has no
built-in vault, browser or clock concept. Unknown names may be supplied by a
host `resolveVariable` callback, and local values win over the resolver [6].
Only own data properties are read (inherited values and getters are skipped),
and a variable written as `{{name}}` in the data object is also recognised for
Clipper compatibility [6]. The `date` filter has a special input `now` that
reads the JavaScript clock; that path must never be exposed in our core.

### Errors, validation and limits

`render()` always resolves to `{ output, errors, warnings }`. Error codes are
`PARSE_ERROR`, `UNKNOWN_FILTER`, `INVALID_FILTER_ARGUMENTS`, `RESOLVE_ERROR`,
`FILTER_ERROR`, `LIMIT_EXCEEDED`, `RENDER_ERROR`; warning codes are
`INVALID_FILTER_INPUT` and `FILTER_WARNING`, with the reporting filter named
and warnings deduplicated per render [6]. Errors carry a stable code, message,
line and column; `renderOrThrow()` throws `TemplateRenderError` but warnings
never throw. `parse()` returns the AST plus diagnostics; `validate()` checks
syntax, filter names and statically checkable arguments, and deliberately does
not check whether variables exist or inspect runtime values [5][6]. A separate
`validateVariables()` helper checks names against a preset set that includes
`title`, `date` and `time` [6].

An unresolved variable is **not** a render error: it interpolates as an empty
string. Default limits are 1,000,000 template characters, 5,000,000 output
characters, 5,000,000 characters per value, 100,000 work operations and a
nesting budget of 100 (`maxDepth` cannot exceed 256); exceeding a limit yields
`LIMIT_EXCEEDED` with empty output [6]. `allowRegex: false` makes `split` use a
literal separator and rejects regex searches in `replace` [5][6].

### Security model

There is no `eval`; the host owns the filter registry, variable resolvers and
limits. The documentation is explicit that limits are **not** a JavaScript
sandbox: native regex matching cannot be interrupted by a same-thread Promise
timeout, custom filters and resolvers are trusted host code, and HTML
manipulation filters are not sanitizers [6]. `link` and `image` omit
`javascript:`, `vbscript:` and `data:` destinations but hosts must apply their
own protocol policy when displaying output [6]. These are all arguments for a
narrow Rust subset with no regex and no clock.

### CLI and API

The CLI (Node ≥20) provides `knap render` (file, inline `-t` or stdin template;
JSON data file, `--data-json` or `--set`; stdout or `--output`),
`knap validate`, `knap batch` (CSV, JSON array or folder of JSON objects, with
`--filename`, `--dry-run`, `--overwrite`), and offline `knap help syntax|filters|
filter NAME|tags|tag NAME` [5]. Diagnostics go to stderr; errors exit 1 and a
failed render leaves an existing output file untouched [5]. The library API is
`createEngine({ filters })`, then `render`, `renderOrThrow`, `parse` and
`validate`; `standardFilters`, `htmlFilters` (from `knap/html`) and
`defaultRenderLimits` are exported, and custom filters can be sync or async
with validation metadata and `reportWarning()` [6].

### Version and stability

Version 0.6.0 is pre-1.0 and the changelog shows real churn: 0.6.0 changed
`yaml` to quote all strings, made `calc`/`round`/`length` return numbers,
tightened numeric parsing, and changed `first`/`last`/`nth` type behaviour;
0.4.x added comments, `validate`, batch rendering and limits [8]. Treat the
pinned commit as the contract, re-run the conformance corpus on any upstream
bump, and never silently follow a release.

## 2. Inventory

"Needed-now" means required by one of the four named surfaces (object
templates, daily notes, typed creates, MCP note creation). "Later" means
clipper/import or CSV batch work. "Not needed" means the feature has no place
in a Rust core that never renders clipped HTML.

### Constructs

| Construct | Status | Reason / handling |
| --- | --- | --- |
| `{{ name }}` interpolation, optional spaces | needed-now | Replaces all eight current variables |
| `\|` filter chain, `:` parameters, tuple arguments | needed-now | Object properties, frontmatter, dates |
| Dot/bracket paths (`author.name`, `items[i]`) | needed-now | Structured object-definition values |
| `??` fallback | needed-now | Empty optional object properties |
| `{% set %}` | needed-now | Slug and derived values in generated templates |
| `{% if %}` / `elseif` / `else` / `endif` | needed-now | Conditional properties |
| `{% for %}` / `endfor`, `loop.*` | needed-now | List-valued properties (slice 2) |
| `{# ... #}` comments | needed-now | Template authors; keep the Obsidian `%%` form via a filter |
| `{{- -}}`, `{%- -%}` whitespace control | needed-now | Tidy generated templates |
| Literals (`true`, `false`, `null`, numbers, quotes) | needed-now | `set` and `if` expressions |
| Host-provided filters and resolvers | needed-now | This is how the core stays small and Obsidian-neutral |
| Default limits and warnings | needed-now | Safety and host diagnostics |
| Human-readable names with spaces | later | Imported column headings |
| Nested quoted keys (`metadata["a:b"]`) | later | Import data |
| Async filters/resolvers, `resolveVariable` | not needed | Core is synchronous Rust; host values are passed in |
| `allowRegex: true` (JS regex semantics) | not needed initially | No regex engine in the core; start literal-only |
| Date input literal `now` (reads clock) | not needed | No clock in the core; see section 5 |
| `{% else %}` on a `for` loop | not needed | Upstream does not support it [4] |
| CLI `render` / `validate` | later | Our CLI surface is MCP and the apps, not `npx` |
| CLI `batch` and CSV filename templates | later | CSV work stays in `pkm-formula` / `pkm-sheets` |

### Filters (all 81 documented names)

Knap's own filter catalogue is the source of the names and categories below;
the standard registry additionally exposes `stripmd` as an alias of
`strip_md` [3].

| Category | Filters | Status |
| --- | --- | --- |
| Markdown | `comment`, `escape_md`, `link`, `wikilink`, `embed` | needed-now (body templates, values with Markdown punctuation, `%%` comments) |
| Markdown | `h1`, `h2`, `h3`, `h4`, `h5`, `h6`, `bold`, `italic`, `strike`, `highlight`, `hr`, `hard_break`, `code`, `code_block`, `math`, `math_block`, `blockquote`, `list`, `table`, `table_pretty`, `callout`, `footnote` | later (clipper/import authoring; body text is literal Markdown in slice 1) |
| Markdown | `image`, `fragment_link` | not needed (clipper-only) |
| Text | `trim`, `lower`, `upper`, `title`, `capitalize`, `camel`, `pascal`, `kebab`, `snake`, `uncamel`, `replace` (literal form only), `safe_name` | needed-now (`safe_name` is registered by us but backed by our `file_name_part`, not Knap's) |
| Text | `truncate`, `truncatewords`, `indent` | later (long imported values) |
| Text | `encode_uri`, `decode_uri`, `unescape` | later (clipper/import) |
| Dates | `date` | needed-now (daily notes and Obsidian date formats) |
| Dates | `date_modify`, `duration` | later (recurrence, clipper durations) |
| Numbers | `calc`, `round`, `number_format` | later (CSV batch, clipper numbers; JS/Rust rounding differs, section 6) |
| Collections | `join` | needed-now (list-valued properties) |
| Collections | `first`, `last`, `length`, `compact`, `unique`, `sort`, `map`, `where`, `nth`, `slice`, `split`, `merge`, `sum`, `object`, `parse_json`, `reverse` | later (query-like work belongs in Bases first) |
| Collections | `template` | not needed (we already have the object model) |
| HTML cleanup | `remove_attr`, `remove_tags`, `replace_tags`, `strip_attr`, `strip_md`, `strip_tags` (`stripmd` alias) | not needed (no clipped HTML in the core) |
| HTML parsing | `html_to_json`, `remove_html` | not needed (DOM-dependent, `knap/html` only) |

Two DOM-dependent filters are exported separately from `knap/html` and are not
part of the standard preset [3]. Nothing in this plan vendors or reimplements
JavaScript filter source; the registry implementations are ours.

## 3. Compatibility with Obsidian core Templates

Obsidian's core Templates plugin writes `{{title}}`, `{{date}}`, `{{time}}`
and `{{date:YYYY-MM-DD}}`. The verdict is **partial, fixable in the host**:

- `{{title}}`, `{{date}}`, `{{time}}` are ordinary Knap interpolations and
  work as long as the host supplies variables with those names. Knap's
  optional `validateVariables()` knows `title`, `date` and `time` in its preset
  set, and the engine itself has no built-in values [6]. Our host must inject
  them.
- `{{date:YYYY-MM-DD}}` is **not** Obsidian's inline date format in Knap.
  The parser joins an identifier, a colon and the following token into one
  identifier name; because `-` is an identifier character, `date:YYYY-MM-DD`
  becomes a single variable named `date:YYYY-MM-DD` (the same mechanism that
  gives Clipper its `schema:genre` and `selector:h1` names). It is not a
  filter, and an unsupplied name renders as empty text. Formats containing a
  comma, quote or colon (for example `dddd, MMMM DD`) stop that token run and
  produce a parse error. Two ways to keep both working: register a host
  resolver for names beginning `date:` that formats the passed `LocalTime`
  with our token table, or translate `{{date:FMT}}` to
  `{{ date | date:"FMT" }}` in a pre-parse adapter. Recommendation: the
  resolver for token-safe formats, plus a pre-parse shim for the rest, so the
  template file stays byte-identical and portable in both directions.

Mapping of the eight current Frostflake variables:

| Frostflake today | Knap form in the host | Notes |
| --- | --- | --- |
| `{{title}}` | variable `title` | Same spelling; caller supplies it |
| `{{type}}` | variable `type` | Not in Knap's preset set; our host supplies it |
| `{{date}}` | variable `date` | `YYYY-MM-DD` from the passed `LocalTime` |
| `{{year}}` | variable `year` | Keep as a variable; also expressible as `date | date:"YYYY"` |
| `{{month}}` | variable `month` | `MM` from `LocalTime`; avoids format-token drift |
| `{{day}}` | variable `day` | `DD` from `LocalTime` |
| `{{time}}` | variable `time` | Caller's `14:05`, or today's file-name default `14.05` |
| `{{datetime}}` | variable `datetime` | `YYYY-MM-DDTHH:mm`, no seconds (unchanged) |

Conflicts and how both keep working:

1. **Unknown variables.** Today `render()` fails with `invalid_template`;
   Knap renders empty. Keep a strict mode for typed creates, `pkm-objects`
   and MCP: the host validates referenced names against the injected set and
   reports our existing error. Keep a lenient mode for daily-note templates
   (`render_keeping_unknown` today), where an unknown `{{weather}}` stays as
   written. Do not adopt silent-empty rendering globally.
2. **`{{cursor}}`.** Our extension, not Knap. Strip it and record
   `cursor_byte` before parsing; do not add a `cursor` keyword to the ported
   grammar.
3. **Escaping.** Our `render` applies an `escape` callback to each *value*;
   Knap applies none. The Rust interpreter keeps a host hook applied per
   interpolation so path/typed-create escaping stays value-only.
4. **Date formats.** Our moment-style formatter accepts seven tokens
   (`YYYY`, `MM`, `DD`, `ddd`, `dddd`, `MMM`, `MMMM`) and rejects brackets;
   Knap's `date` filter uses Day.js tokens and accepts bracketed literals [3][6].
   Slice 1 keeps our token set under the Knap filter name; bracket support is
   a later, reviewed addition.
5. **File-name safety.** Knap's `safe_name` deletes forbidden characters,
   truncates at 245 characters and has an OS parameter [3]; our
   `file_name_part` replaces them, truncates at 120 bytes and has property
   tests on every platform. Register `safe_name` in our registry as our own
   function; never swap in upstream behaviour.
6. **Frontmatter and insertion.** Frontmatter merge, the revision-checked
   patch plan and `pkm_template.wasm` stay where they are; only the rendering
   step changes.
7. **Clock.** Reject the `now` date input in our registry; all time comes from
   the caller's `LocalTime`.

## 4. The compat/fixtures conformance suite

Upstream ships `compat/fixtures/render.json`: ordinary UTF-8 JSON, format
version 1, preset `standard`, **188 cases, 73,270 bytes** at the pinned commit.
Each case has `id`, `source`, `template`, `variables`, and
`expected.output` / `expected.errors` / `expected.warnings`. The corpus is a
reviewed selection, explicitly not a complete specification; passing it means
passing those cases [7].

Groups at the pinned commit: 163 `filters/*`, 13 `clipper-logic/*`, 5
`diagnostics/*`, 4 `typed-values/*`, 3 `logic/*`. Only two cases expect errors
(`PARSE_ERROR`, `UNKNOWN_FILTER`), and four expect warnings (`replace`, `date`,
`calc`, `round`), all `INVALID_FILTER_INPUT`. No case uses a logic comment or
a whitespace-control dash; ten use `{%` tags and four use `??`.

Runner rules from the upstream README [7]:

- Reject unsupported `format_version`; use the `standard` filter registry.
- Load `variables` preserving object key order (`serde_json` with
  `preserve_order` in the native runner); order is observable in YAML and
  collection filters.
- Render with default options and limits, fresh variables, no custom filters
  and no resolver.
- Compare `output` byte-exactly, with no Unicode or line-ending
  normalisation; compare the complete ordered `errors` and `warnings` code
  lists (messages and source locations are not compared in format 1).
- Inspect the result object, because a case may expect output together with
  errors or warnings; report failed and unsupported cases separately.

Vendoring plan: add `third_party/knap-fixtures/` with the unmodified
`render.json`, `compat/fixtures/README.md` and upstream `LICENSE` (MIT requires
the notice), plus a short `VENDORED.md` naming the source URL, the pinned
commit and the fact that these are data files, not copied implementation code.
No large blocks of upstream source enter our repository.

CI plan: a `portable.rs` integration test in the new crate reads the vendored
JSON with `include_str!`, iterates all 188 cases and asserts each expectation;
it runs in the existing `cargo test --workspace` step of `scripts/check.sh`.
Unsupported cases are listed explicitly and skip with a visible count until
their feature lands; the list must shrink to empty. A separate maintenance
check can compare a SHA-256 of the vendored file against the raw file at the
pinned commit, but network-dependent freshness is not a merge gate. The
corpus explicitly leaves coercion, Unicode, regex, date/time and serialisation
edge cases unresolved, so our own regression tests stay beside it [7].

## 5. Rust port design

**Crate.** Add `crates/pkm-knap`: a pure, synchronous engine with no clock, no
I/O and no regex dependency. It owns modules `tokenizer`, `parser` (AST),
`eval` (interpreter), `value`, `error`, `limits`, and a `FilterRegistry`.
Filters are registered by the host; the crate registers none implicitly. The
small shared subset lives in `pkm-knap::filters::slice1()` behind features so
the WASM build pulls in only what it uses.

**Parser and AST.** Tokenize `{{ }}`, `{% %}`, `{# #}` and the `-` trim forms;
parse with a precedence-climbing expression parser into nodes `Text`,
`Interpolate(expr)`, `If(condition, body, elseifs, else)`, `For(iterator,
expr, body)`, `Set(name, expr)`, and expressions `Literal`, `Identifier`,
`Member`, `Filter`, `Binary`, `Unary`, `Group`, `Nullish`. Preserve source
line/column for diagnostics. Parse and render both enforce our own budgets
(template length, output length, value length, work operations, nesting); a
limit is always an error and never partial output.

**Registry.** `FilterRegistry::new()` plus `register(name, implementation)`.
A filter receives a typed value, optional evaluated arguments and a context
carrying the raw value plus a warning sink. Validation rejects an unregistered
filter name before rendering, so a typo cannot pass silently. The host
assembles the registry: `pkm-profile`, `pkm-objects`, `pkm-daily` and
`pkm-mcp` pass the same slice-1 subset; our `safe_name`, `yaml` and `date`
implementations are backed by today's `file_name_part`, `yaml_key` /
`yaml_scalar` and `date.rs`, not by upstream code. Regex-capable and DOM
filters are never registered.

**Determinism.** `RenderInput { now: LocalTime, time: Option<&str>, vars }`
reuses the existing `LocalTime` (year, month, day, hour, minute). No
`SystemTime`, no `chrono::Local`, no `now` literal and no locale lookup in the
core; English month and weekday names stay in a fixed table, Sunday first, as
in `date.rs` today. The host computes the time once per operation and reports
it as it does now.

**Errors.** One `KnapError` enum: `Parse { line, column }`, `UnknownFilter`,
`InvalidArguments`, `UnknownVariable`, `InvalidFormat`, `LimitExceeded`,
`Filter { code, filter }`, with a separate `Warning { code, filter }` list.
Map to the stable host codes `invalid_template`, `invalid_date`,
`invalid_settings` and `invalid_request` so MCP and UI messages do not change.
`UnknownVariable` is a host rule (section 3), not an upstream rule.

**WASM size.** `pkm_web.wasm` stays at its 570,000-byte Brotli cap; all
rendering goes through the lazily loaded `pkm_template_web.wasm`, whose cap is
**80,000 Brotli bytes with zero imports** (the same ABI and loader as today,
so `apps/web/src/core.ts` and the `pkm_template.wasm` filename are unchanged).
Rough estimate for the slice-1 module: 15–25 KB for tokenizer/parser/AST,
15–25 KB for interpreter/limits/errors and `serde_json` glue, 8–15 KB for the
small filter subset, 2–4 KB for the existing plain-memory ABI — about
**40–70 KB Brotli**, leaving 10–40 KB headroom. `preserve_order`/`indexmap` is
needed only by the native fixture runner, not by the WASM renderer. Measure at
slice 1 and, if the module exceeds the cap, reduce the registered subset or
split further; only the user can change a cap.

**Where it replaces `pkm-template`.** New call chain: `pkm-knap` becomes the
engine; `pkm-template` is reduced to a compatibility façade that re-exports
`LocalTime`, `Vars`-style inputs, `file_name_part`, `yaml_key`, `yaml_scalar`
and the moment formatter while delegating `render`, `render_keeping_unknown`
and `render_note_template` to `pkm-knap` with the two modes from section 3.
Consumers then migrate in this order: `pkm-daily` (daily note and insert
planner), `pkm-profile` and `pkm-objects` (typed and object creates), `pkm-mcp`
(`create_from_template` / `insert_template`), `pkm-template-web` (the lazy
insert planner). The façade is removed once no consumer imports it. The
frontmatter merge and insertion planner stay in `pkm-daily`.

## 6. Risks and slice plan

Risks, ranked:

1. **Spec churn.** Pre-1.0 with breaking changes in 0.6.0 [8]. Pin the commit,
   vendor the fixtures, and re-run them deliberately on an upstream bump;
   never promise "full Knap compatibility" from 188 cases [7].
2. **JS/Rust semantics.** `number_format` uses JavaScript `toFixed()` and a
   JS regex for thousands separators; `calc`/`round` warning behaviour changed
   in 0.6.0; `truncate` segments graphemes with `Intl.Segmenter` while
   `length` uses UTF-16 string length; `.slice()` can split surrogate pairs;
   case conversion follows JavaScript Unicode defaults [3][8]. Regex, locale
   and grapheme parity are out of slice 1; keep our own tested helpers.
3. **Dates.** Upstream uses Day.js with custom-parse, ISO-week and
   advanced-format plugins, with bracketed literals and global locale, and a
   clock-reading `now` input [6]. A Rust port needs a fixed token table and
   injected `LocalTime`; DST, week numbers and non-English month names are
   unresolved and must not be guessed.
4. **Key order and values.** Fixtures require insertion-order object keys;
   `serde_json`'s default `BTreeMap` would fail YAML/collection cases [7].
   Singleton arrays unwrap during interpolation and null becomes empty text
   in Knap; our strict mode must not silently inherit those coercions.
5. **Security.** Limits are not a sandbox; regex is a thread-block risk and
   HTML filters are not sanitizers [6]. Register no regex and no DOM filters;
   keep the limits strict and the warnings plain (no codes or revision ids in
   user-facing text).
6. **Compatibility surface.** Silent unknown variables, `{{date:FMT}}`,
   `{{cursor}}`, escaping, `safe_name` and the 80 KB module cap are all places
   where "use Knap" could regress a shipped behaviour. Each has an explicit
   host rule in sections 3 and 5.

Slice plan:

- **Slice 0 — this document (done):** decision, inventory, compatibility
  verdict, conformance design, crate and slice boundaries. No code.
- **Slice 1 — objects-template subset:** `{{var}}`, filters/pipes, `date`
  (our seven tokens), `safe_name` (our `file_name_part`), `yaml` /
  `yaml_property`, `trim`, `lower`, `upper`, case filters, `replace` literal,
  `join`, `??`, `{% if %}`, `{% set %}`, whitespace control, strict/unknown
  validation, per-interpolation escape hook, `LocalTime`, limits, error
  mapping, the vendored fixture runner (all cases for these filters), and the
  lazy `pkm_template.wasm` swap under 80,000 Brotli bytes. No regex, no HTML,
  no clock, no new cap. Regression tests compare old and new rendering byte
  for byte on generated object templates.
- **Slice 2 — daily notes and Obsidian compatibility:** `{{date:FMT}}`
  resolver plus pre-parse shim, `{{cursor}}`, `{{time}}` caller form, lenient
  keep-unknown mode, `{% for %}` and `loop.*`, bracketed date literals if
  reviewed. Fixture cases for logic and typed values land here.
- **Slice 3 — typed creates and MCP note creation:** full parity of the
  façade, remaining text filters, removal of `pkm-template` rendering code,
  and the MCP smoke update.
- **Later / not in this port:** clipper/import filters (HTML cleanup, URI,
  fragment links, Markdown authoring), CSV batch and number formatting;
  DOM filters, JS regex parity, async resolvers.

## Sources

[1] https://github.com/obsidianmd/knap — Knap repo README (MIT, pinned 0160089)
[2] https://knap.md/variables — Knap variables docs
[3] https://knap.md/filters — Knap filters docs
[4] https://knap.md/logic — Knap logic docs
[5] https://knap.md/cli — Knap CLI docs
[6] https://knap.md/api — Knap API docs
[7] https://github.com/obsidianmd/knap/blob/0160089887642f27579de868ee75eb43fdf40cc8/compat/fixtures/README.md — Portable rendering fixtures README
[8] https://github.com/obsidianmd/knap/blob/0160089887642f27579de868ee75eb43fdf40cc8/CHANGELOG.md — Knap changelog
