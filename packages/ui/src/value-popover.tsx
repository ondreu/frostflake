import { useRef, useState } from "react";
import type { PropertyChoice } from "./base-model.ts";
import { Popover } from "./base-popover";
import { editorKind, ValueEditor } from "./base-values";
import type { Json, NoteHost } from "./host";
import { t } from "./i18n";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import type { Sample } from "./template-variables.ts";

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The editor of one value, over the place it is shown at. It closes as soon as
 * something is chosen or a click lands outside. A value that could not be saved
 * is in it again: closing it tries once more, Escape drops it, and the app does
 * not restart meanwhile (leave-safely.ts).
 */
export function ValuePopover({ host, choice, value, at, title, variables, onSave, onDone }: {
  host: NoteHost; choice: PropertyChoice; value: Json | undefined; at: Box | undefined; title?: boolean; variables?: Sample;
  /** False when the value was not saved. */
  onSave: (value: Json) => Promise<unknown>;
  onDone: () => void;
}) {
  const phone = useIsMobile();
  const flush = useRef<(() => void) | null>(null);
  const [refused, setRefused] = useState<{ value: Json } | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async (next: Json) => {
    if (same(next, value)) { onDone(); return; }
    setSaving(true);
    const saved = await onSave(next).catch(() => false) !== false;
    if (saved) onDone(); else setRefused({ value: next });
    // Also after a save: the same value may have been opened again meanwhile.
    setSaving(false);
  };
  const close = () => {
    const keep = flush.current;
    let given = false;
    flush.current = null;
    taken.current = () => { given = true; };
    keep?.();
    if (given) return;
    if (refused) void save(refused.value); else onDone();
  };
  const taken = useRef(() => {});
  const mark = refused && <span hidden data-unsaved="" />;
  if (saving) return mark;
  return <>{mark}<Popover label={choice.name} title={title && phone ? choice.name : undefined} anchor={at} sheet={phone} onClose={close} onDismiss={onDone}>
    {refused && <p className="bv-problem" role="alert">{t("properties.refused", "This is not saved yet. Close to try again, or press Escape to drop it.")}</p>}
    <ValueEditor host={host} choice={choice} kind={editorKind(choice.kind, value)} value={refused ? refused.value : value} flush={flush} variables={variables}
      onSave={(next, opened) => { taken.current(); flush.current = null; if (!refused && same(next, opened)) onDone(); else void save(next); }} /></Popover></>;
}
