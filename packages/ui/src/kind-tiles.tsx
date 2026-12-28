import { t } from "./i18n";
import { Icon, type IconName } from "./icons";

/** Whether a link property holds one link or several. */
export function AllowSeveral({ value, disabled, onChange }: { value: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <label className="kind-several"><span>{t("objects.allowSeveral", "Allow several")}</span>
    <input type="checkbox" className="prop-check" data-allow-several checked={value} disabled={disabled} onChange={(event) => onChange(event.currentTarget.checked)} /></label>;
}

/** The kinds a property can have, each with its sign: one glance instead of a closed list. */
export function KindTiles<Kind extends string>({ kinds, value, disabled, onPick }: {
  kinds: readonly { id: Kind; icon: IconName; label: string }[]; value: Kind; disabled?: boolean; onPick: (kind: Kind) => void;
}) {
  return <div className="kind-tiles" role="group" aria-label={t("objects.kind", "Kind")}>{kinds.map(({ id, icon, label }) =>
    <button key={id} type="button" data-kind={id} aria-pressed={id === value} disabled={disabled} onClick={() => onPick(id)}><Icon name={icon} /><span>{label}</span></button>)}</div>;
}
