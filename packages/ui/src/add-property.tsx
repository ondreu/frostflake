import { lazy, Suspense, useState } from "react";
import "./add-property.css";
import { plainLink } from "./base-model.ts";
import { Popover } from "./base-popover";
import type { Json, NoteHost, ObjectType, PropertyEdit } from "./host";
import { t } from "./i18n";
import { AllowSeveral, KindTiles } from "./kind-tiles";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import { mediaPropertyFor, type MediaRole } from "./object-media.ts";
import { LOOK_ICONS, lookLabel, pluralWord } from "./object-props.ts";
import type { Said } from "./said";

// "Add property": a cover or a picture for any note, then a property of one's
// own. One window under its button, a sheet on the phone. In an object
// notebook a type owns its properties, so a new one goes to all of its objects.

const LinkEditor = lazy(() => import("./base-values").then((module) => ({ default: module.LinkEditor })));
const LinksEditor = lazy(() => import("./base-values").then((module) => ({ default: module.LinksEditor })));
const MediaPicker = lazy(() => import("./media-picker").then((module) => ({ default: module.MediaPicker })));
const NewTypeProperty = lazy(() => import("./type-editor").then((module) => ({ default: module.NewTypeProperty })));

export type MediaChoice = { host: NoteHost; path: string; onImported?: () => void };

const KINDS = ["text", "number", "date", "checkbox", "list", "link"] as const;
type Kind = (typeof KINDS)[number];

/** What was typed, as the property keeps it. */
const typed = (kind: Kind, value: string): Json => kind === "checkbox" ? value === "true" : kind === "number" ? Number(value.trim() || 0)
  : kind === "list" ? value.split(",").map((item) => item.trim()).filter(Boolean) : value;

export function AddProperty({ at, media, pictures = true, properties, type, types = [], free = false, onEdit, onClose, onTypeChanged }: {
  at: Box; media: MediaChoice; properties: readonly [string, Json][];
  type?: ObjectType; types?: readonly ObjectType[];
  /** A canvas, drawing or table has no place above a title for them. */
  pictures?: boolean;
  /** The note may have any property, by itself. */
  free?: boolean;
  onEdit: (edit: PropertyEdit) => Promise<unknown>;
  onClose: () => void;
  /** A new property goes to every object of the type; left out where that cannot be done. */
  onTypeChanged?: (said: Said) => void;
}) {
  const phone = useIsMobile();
  const [role, setRole] = useState<MediaRole | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [kind, setKind] = useState<Kind>("text");
  /** The links of a property that holds several. */
  const [links, setLinks] = useState<Json[]>([]);
  const [several, setSeveral] = useState(false);
  /** The add is being saved: the form waits for it, so a second property cannot overtake it. */
  const [saving, setSaving] = useState(false);
  const roles = (pictures ? ["cover", "picture"] as const : []).flatMap((each) => { const item = mediaPropertyFor(each, properties, type?.properties); return item ? [{ role: each, item }] : []; });
  const chosen = roles.find((each) => each.role === role)?.item;
  const names = { cover: t("media.cover", "Cover"), picture: t("media.picture", "Picture") };
  const hints = { cover: t("media.coverHint", "A banner above the title"), picture: t("media.pictureHint", "A photo or a logo") };
  const heading = role ? names[role] : t("properties.add", "Add property");
  const pick = (next: string | null) => { onClose(); void onEdit(next === null ? { remove: [chosen!.key] } : { set: { [chosen!.key]: next } }); };

  async function add() {
    if (!name.trim() || saving) return;
    setSaving(true);
    const saved = await onEdit({ set: { [name.trim()]: kind === "link" && several ? links : typed(kind, value) } }).catch(() => false);
    setSaving(false);
    if (saved) onClose();
  }

  return <Popover label={heading} title={heading} anchor={at} sheet={phone} onBack={role ? () => setRole(null) : undefined} onClose={onClose}>
    {role && chosen ? <Suspense fallback={<div className="media-picker" />}><MediaPicker host={media.host} from={media.path} role={role} value={chosen.value} onPick={pick} onImported={media.onImported} /></Suspense>
      : <div className="add-property">
        {roles.length > 0 && <div className="add-media" role="group" aria-label={t("properties.pictures", "Pictures of this note")}>{roles.map(({ role: each, item }) =>
          <button key={each} type="button" data-add-media-property={each} onClick={() => setRole(each)}>
            <span className="add-media-face" data-face={each} aria-hidden="true"><i /><i /></span>
            <span><b>{names[each]}</b><small>{item.media ? t("media.changeShort", "Change") : hints[each]}</small></span></button>)}</div>}
        {type && onTypeChanged ? <>
          <h3>{t("properties.newForType", "New for all {types}", { types: pluralWord(type) })}</h3>
          <Suspense fallback={<div className="type-form" />}><NewTypeProperty host={media.host} types={types} type={type} onChanged={onTypeChanged} /></Suspense></>
          : free && <form className="bv-form add-own" onSubmit={(event) => { event.preventDefault(); void add(); }}>
            <h3>{t("properties.newOwn", "New property")}</h3>
            <input data-autofocus={phone ? undefined : ""} aria-label={t("properties.name", "Property name")} placeholder={t("objects.propertyName", "Name")} value={name} disabled={saving}
              onChange={(event) => setName(event.currentTarget.value)} />
            <KindTiles kinds={KINDS.map((id) => ({ id, icon: LOOK_ICONS[id], label: lookLabel(id) }))} value={kind} disabled={saving}
              onPick={(next) => { if (next !== kind) { setKind(next); setValue(next === "checkbox" ? "true" : ""); } }} />
            {kind === "checkbox" ? <label className="add-check"><input type="checkbox" className="prop-check" checked={value === "true"} disabled={saving} onChange={(event) => setValue(String(event.currentTarget.checked))} />{t("properties.checked", "Checked")}</label>
              : kind === "link" ? <Suspense fallback={null}>
                <AllowSeveral value={several} disabled={saving} onChange={(on) => { setSeveral(on); if (on) setLinks(value ? [value] : []); else setValue(typeof links[0] === "string" ? links[0] : ""); }} />
                {several ? <LinksEditor host={media.host} name={name.trim() || t("properties.value", "Property value")} items={links} onChange={setLinks} /> : <><LinkEditor host={media.host} name={name.trim() || t("properties.value", "Property value")} value={value || null} onSave={(next) => setValue(typeof next === "string" ? next : "")} />
                {value && <p className="bv-faint" role="status">{plainLink(value)}</p>}</>}</Suspense>
              : <input aria-label={t("properties.value", "Property value")} type={kind === "number" ? "number" : kind === "date" ? "date" : "text"} value={value} disabled={saving}
                placeholder={kind === "list" ? t("properties.listHint", "One, two, three") : t("properties.valueHint", "Value")} onChange={(event) => setValue(event.currentTarget.value)} />}
            <div className="add-foot"><button type="submit" className="primary" disabled={saving || !name.trim()}>{t("common.add", "Add")}</button></div>
          </form>}
      </div>}
  </Popover>;
}
