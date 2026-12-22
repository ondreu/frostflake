import { useState } from "react";
import { boxOf, MenuItem, Popover } from "./base-popover";
import type { ObjectType } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import { pluralWord } from "./object-props.ts";

/** What an object is, above its title: the way to the others like it and to its type. */
export function TypeChip({ type, template, onOverview, onEditType, onChangeType }: {
  type: ObjectType; template: boolean; onOverview: () => void; onEditType?: () => void; onChangeType?: () => void;
}) {
  const [at, setAt] = useState<Box | null>(null);
  const mobile = useIsMobile();
  const run = (work: () => void) => () => { setAt(null); work(); };
  const name = template ? t("objects.templateOf", "Template · {type}", { type: type.name }) : type.name;
  return <p className="type-chip-row">
    <button type="button" className="type-chip" data-type-chip={type.name} aria-haspopup="dialog" aria-label={t("objects.typeOf", "Type: {type}", { type: name })} onClick={(event) => setAt(boxOf(event.currentTarget))}>
      <Icon name={iconFor(type.icon)} />{name}<Icon name="chevron" className="bv-caret" /></button>
    {at && <Popover label={type.name} title={mobile ? type.name : undefined} anchor={at} sheet={mobile} onClose={() => setAt(null)}><div className="bv-menu">
      <MenuItem icon="table" label={t("objects.showAll", "Show all {types}", { types: pluralWord(type) })} onClick={run(onOverview)} />
      {onEditType && <MenuItem icon="gear" label={t("objects.editTypeOf", "Edit the type {type}", { type: type.name })} onClick={run(onEditType)} />}
      {onChangeType && !template && <MenuItem icon="objects" label={t("objects.changeTypeCommand", "Change type…")} onClick={run(onChangeType)} />}
    </div></Popover>}
  </p>;
}
