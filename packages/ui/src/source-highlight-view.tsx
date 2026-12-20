import { useMemo } from "react";
import { highlightMarkdownSource } from "./markdown-source-highlight";

/**
 * The coloured layer under the Source view's field (lazy chunk). It draws the
 * same text in the same grid cell; the field above it is transparent, so the
 * caret and selection stay the field's own.
 */
export default function SourceHighlight({ source }: { source: string }) {
  const tokens = useMemo(() => highlightMarkdownSource(source), [source]);
  return <pre className="source-layer" aria-hidden="true">
    {tokens.map((token, index) => token.kind === "text"
      ? token.text
      : <span key={index} className={`sx-${token.kind}`}>{token.text}</span>)}
    {/* A trailing newline needs a character after it to keep its line. */}
    {"\u200b"}
  </pre>;
}
