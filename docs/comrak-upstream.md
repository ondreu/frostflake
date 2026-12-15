# Draft upstream issue for comrak

## Obsidian comments opened within a paragraph can change block parsing

With comrak 1.3.0 and `extension.ofm_comments` enabled, a comment opened
after visible paragraph text cannot cross a physical line. The inline
handler stops at LF, and the block pass has already interpreted the
following lines by the time the inline handler runs.

Input:

````markdown
Visible prose %% hidden

```text
# Hidden heading
[route]: /hidden
%%

# Visible heading

[Outside][route]
````

Expected AST: a paragraph containing visible text and an opaque comment,
a visible heading, and an unresolved reference in the final paragraph.
The comment spans from the first `%%` through the closing `%%`, including
the empty line. Its contents cannot open fences, headings, or reference
definitions. Source positions keep their original lines and byte columns.

Two related regression inputs:

```markdown
First %% hidden
%%
# First visible

Second %% hidden
%%
# Second visible
```

```markdown
[label](<before%%hidden
%%>)
# Visible
```

The first input should produce two comments and two headings. The second
should produce a comment and heading while leaving the multiline angle
destination invalid. At EOF, an unclosed comment should remain opaque and
be distinguishable from a closed comment in the AST.

A proposed patch keeps a pending paragraph comment in the block parser
and consumes body lines before matching block openers. Inline discovery
uses the existing lexer to respect escapes and inline code. The regular
inline pass emits the comment with multiline source positions. This
approach keeps the input bytes and physical line breaks available to the
link parser.
