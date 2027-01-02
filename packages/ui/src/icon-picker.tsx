import { useState } from "react";
import "./icon-picker.css";
import { boxOf, Popover } from "./base-popover";
import { t } from "./i18n";
import { Icon, iconFor, TYPE_ICONS } from "./icons";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import { TYPE_COLORS, type TypeColor } from "./type-color.ts";

export function Colors({ value, onPick }: { value?: string; onPick: (color: TypeColor | null) => void }) {
  return <div className="type-colors" role="group" aria-label={t("objects.color", "Colour")}>
    <button type="button" className="ghost" aria-pressed={!value} onClick={() => onPick(null)}>{t("objects.colorAuto", "Auto")}</button>
    {TYPE_COLORS.map((item) => <button key={item} type="button" className="type-color" data-type-color={item} aria-label={COLOR_NAMES[item]} title={COLOR_NAMES[item]}
      aria-pressed={item === value} onClick={() => onPick(item)} />)}</div>;
}

/** Without `color` the app picks one, which `auto` is. */
export function IconPicker({ value, color, auto, disabled, own, onPick, onColor }: {
  /** An icon only this one has, offered first. */
  own?: string;
  value: string; color?: string; auto: TypeColor; disabled?: boolean; onPick: (icon: string) => void; onColor: (color: TypeColor | null) => void;
}) {
  const [at, setAt] = useState<Box | null>(null);
  const mobile = useIsMobile();
  const label = t("objects.iconAndColor", "Icon and colour");
  const chosen = TYPE_COLORS.find((item) => item === color);
  return <>
    <button type="button" className="type-icon" data-type-color={chosen ?? auto} aria-label={label} title={label} aria-haspopup="dialog" disabled={disabled} onClick={(event) => setAt(boxOf(event.currentTarget))}>
      <Icon name={iconFor(value)} /><Icon name="chevron" className="bv-caret" /></button>
    {at && <Popover label={label} title={label} anchor={at} sheet={mobile} onClose={() => setAt(null)}>
      <Colors value={chosen} onPick={(next) => { setAt(null); if (next !== (chosen ?? null)) onColor(next); }} />
      <div className="type-icons">{(own ? [iconFor(own), ...TYPE_ICONS.filter((icon) => icon !== own)] : TYPE_ICONS).map((icon) => <button key={icon} type="button" className="icobtn" aria-label={icon} aria-pressed={icon === value}
        data-autofocus={icon === value || undefined} onClick={() => { setAt(null); onPick(icon); }}><Icon name={icon} /></button>)}</div>
    </Popover>}
  </>;
}
const COLOR_NAMES: Record<TypeColor, string> = {
  blue: t("color.blue", "Blue"), teal: t("color.teal", "Teal"), green: t("color.green", "Green"), amber: t("color.amber", "Amber"),
  orange: t("color.orange", "Orange"), rose: t("color.rose", "Rose"), violet: t("color.violet", "Violet"), gray: t("color.gray", "Gray"),
};
