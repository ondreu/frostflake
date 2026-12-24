import { typeColor } from "./type-color.ts";
import { useState, type ReactNode } from "react";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { PhoneSheet } from "./phone-sheet";

/** Under a note's title on the phone: its type (object notebooks) and its properties, each opening a sheet. */
export function PhoneNoteChips({ count, card, type, onType }: {
  count: number; card: ReactNode; type?: { name: string; icon: string; color?: string } | null; onType?: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (!card && !(type && onType)) return null;
  return <div className="phone-chips block-controls" contentEditable={false}>
    {type && onType && <button type="button" className="phone-chip accent" data-type-color={typeColor(type)} onClick={onType}
      aria-label={t("objects.changeTypeOf", "Type: {type}. Change type", { type: type.name })}>
      <Icon name={iconFor(type.icon)} />{type.name}</button>}
    {card && <button type="button" className="phone-chip" aria-haspopup="dialog" aria-expanded={open} data-phone-properties
      onClick={() => setOpen(true)}><Icon name="list" />{t("properties.chip", "Properties")}{count > 0 && ` · ${count}`}</button>}
    {open && <PhoneSheet title={t("properties.chip", "Properties")} className="phone-props" expandable onClose={() => setOpen(false)}>{card}</PhoneSheet>}
  </div>;
}
