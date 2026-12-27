import { t } from "./i18n";
import { Icon, type IconName } from "./icons";

/** The kinds a new property can have, each with its sign: one glance instead of a closed list. */
export function KindTiles<Kind extends string>({ kinds, value, disabled, onPick }: {
  kinds: readonly { id: Kind; icon: IconName; label: string }[]; value: Kind; disabled?: boolean; onPick: (kind: Kind) => void;
}) {
  return <div className="kind-tiles" role="group" aria-label={t("objects.kind", "Kind")}>{kinds.map(({ id, icon, label }) =>
    <button key={id} type="button" data-kind={id} aria-pressed={id === value} disabled={disabled} onClick={() => onPick(id)}><Icon name={icon} /><span>{label}</span></button>)}</div>;
}
