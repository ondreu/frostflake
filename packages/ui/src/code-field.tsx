// Code in a plain text field, coloured by a layer under it. The field is what
// the user types in, selects and copies; the layer only shows the same text.
import { useEffect, useMemo, useRef, useState } from "react";
import { movedTokens } from "./code-tokens.ts";
import { highlightTokens, highlightedParts, type HighlightToken } from "./highlight.ts";

/** Past this many characters colouring each change would hold up typing. */
const MOST = 200_000;

export function CodeField({ label, value, lang, readOnly, onChange }: {
  label: string; value: string; lang: string; readOnly?: boolean; onChange?: (value: string) => void;
}) {
  const [done, setDone] = useState<{ text: string; tokens: HighlightToken[] }>({ text: value, tokens: [] });
  const layer = useRef<HTMLPreElement>(null);
  const plain = value.length > MOST;
  useEffect(() => {
    if (plain) return;
    let live = true;
    const timer = setTimeout(() => {
      void highlightTokens(value, lang).then((tokens) => { if (live) setDone({ text: value, tokens }); });
    }, 80);
    return () => { live = false; clearTimeout(timer); };
  }, [value, lang, plain]);
  const parts = useMemo(() => plain ? [] : highlightedParts(value, movedTokens(done.tokens, done.text, value)), [plain, done, value]);
  return <div className="code-field" data-plain={plain || undefined}>
    {/* A last empty line has height in the field only with something after it. */}
    {!plain && <pre className="u-code" ref={layer} aria-hidden="true">{parts.map((part, at) => part.className
      ? <span key={at} className={part.className.replace(/\./g, " ")}>{part.text}</span> : part.text)}{"\n"}</pre>}
    <textarea aria-label={label} spellCheck={false} autoCapitalize="off" autoCorrect="off" readOnly={readOnly} value={value}
      onChange={(event) => onChange?.(event.currentTarget.value)}
      onScroll={(event) => { if (layer.current) { layer.current.scrollTop = event.currentTarget.scrollTop; layer.current.scrollLeft = event.currentTarget.scrollLeft; } }} />
  </div>;
}
