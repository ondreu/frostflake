import { lazy, Suspense, useMemo, useState } from "react";
import "./bases.css";
import { createPortal } from "react-dom";
import { boxOf, MenuItem, Popover } from "./base-popover";
import type { Json, NoteHost, ObjectType, PropertyEdit } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { MediaView, picturePath } from "./media-view";
import type { Box } from "./menu-anchor.ts";
import { useIsMobile } from "./mobile";
import { mediaProperties, mediaPropertyFor, type MediaProperty, type MediaRole } from "./object-media.ts";
import { propertyLabel } from "./object-props.ts";

// The cover and the picture above a note's title. Each is one property of the
// note; where there is none yet, only a quiet word offers it.

const MediaPicker = lazy(() => import("./media-picker").then((module) => ({ default: module.MediaPicker })));

/** The words for what a property holds: "cover", "photo", "logo". */
const word = (item: MediaProperty) => propertyLabel(item.key).toLocaleLowerCase();

export function NoteMedia({ host, path, properties, type, addsTarget, offers = true, canWrite, loadRemote, busy, onEdit, onOpen, onImported }: {
  host: NoteHost; path: string; properties: [string, Json][]; type?: ObjectType;
  canWrite: boolean; loadRemote: boolean;
  /** The line of the object's type, where a missing cover or picture is offered. */
  addsTarget?: HTMLElement | null;
  /** Whether a missing cover or picture is offered here at all. */
  offers?: boolean;
  /** Another note is opening: this one is looked at, not used. */
  busy?: boolean;
  onEdit: (edit: PropertyEdit) => Promise<unknown>;
  onOpen: (path: string) => void;
  onImported?: () => void;
}) {
  const phone = useIsMobile();
  const [open, setOpen] = useState<{ role: MediaRole; at: Box } | null>(null);
  const found = useMemo(() => mediaProperties(properties, type?.properties), [properties, type]);
  const { cover, picture } = found;
  const shows = (item?: MediaProperty) => !!item?.media;
  // An object is always offered both. Nothing is written before one is chosen. A File is its own picture.
  const offered = (role: MediaRole) => found[role] ?? (type && type.name !== "File" ? mediaPropertyFor(role, properties, type.properties) ?? undefined : undefined);
  const adds = canWrite && offers ? (["cover", "picture"] as const).flatMap((role) => { const item = offered(role); return item && !item.media ? [[role, item] as const] : []; }) : [];
  if (!shows(cover) && !shows(picture) && !adds.length) return null;

  const save = (item: MediaProperty, value: string | null) => {
    setOpen(null);
    void onEdit(value === null ? { remove: [item.key] } : { set: { [item.key]: value } });
  };
  const show = (role: MediaRole) => (event: React.MouseEvent<HTMLElement>) => setOpen({ role, at: boxOf(event.currentTarget) });
  const openFile = (item: MediaProperty) => {
    const { media } = item;
    if (media?.kind === "url") void host.openUrl(media.url);
    else if (media?.kind === "file") void picturePath(host, path, media.target).then(onOpen);
  };
  const opens = (item: MediaProperty) => item.media?.kind === "url" || item.media?.kind === "file";
  const draw = (item: MediaProperty, role: MediaRole) => <MediaView host={host} from={path} media={item.media!} loadRemote={loadRemote} className={`note-${role}-face`} backdrop={role === "cover"} contain={role === "picture"}
    fallback={(state) => <span className="media-missing" role={state === "loading" ? undefined : "note"}><Icon name="image" />{state === "missing" ? <span>{item.media?.kind === "url" ? t("media.notLoaded", "This picture could not be loaded.") : t("media.missing", "This picture was not found.")}</span>
      : state === "off" ? <span>{t("media.off", "Pictures from the web are off.")}</span> : null}</span>} />;
  const edited = open && offered(open.role);
  const title = edited ? edited.media ? t("media.change", "Change the {name}", { name: word(edited) }) : t("media.add", "Add {name}", { name: word(edited) }) : "";

  const addButtons = adds.map(([role, item]) => <button key={role} type="button" className="ghost note-media-add" data-add-media={role} onClick={show(role)}><Icon name="image" />{t("media.add", "Add {name}", { name: word(item!) })}</button>);

  return <div className="note-media" data-note-media inert={busy} contentEditable={false} data-has-cover={shows(cover) || undefined}>
    {cover?.media && <div className="note-cover" data-cover={cover.key}>{draw(cover, "cover")}
      {canWrite ? <button type="button" className="secondary note-cover-change" data-change-media="cover" aria-label={t("media.change", "Change the {name}", { name: word(cover) })} onClick={show("cover")}><Icon name="image" /><span>{t("media.changeShort", "Change")}</span></button>
        : opens(cover) && <button type="button" className="note-media-open" aria-label={t("media.open", "Open the {name}", { name: word(cover) })} onClick={() => openFile(cover)} />}
    </div>}
    {(picture?.media || adds.length > 0 && !addsTarget) && <div className="note-media-row">
      {picture?.media && <button type="button" className="note-picture" data-picture={picture.key} data-change-media={canWrite ? "picture" : undefined} title={canWrite ? t("media.change", "Change the {name}", { name: word(picture) }) : undefined}
        aria-label={canWrite ? t("media.change", "Change the {name}", { name: word(picture) }) : t("media.open", "Open the {name}", { name: word(picture) })}
        onClick={canWrite ? show("picture") : () => openFile(picture)}>{draw(picture, "picture")}</button>}
      {!addsTarget && addButtons}
    </div>}
    {addsTarget && adds.length > 0 && createPortal(addButtons, addsTarget)}
    {open && edited && <Popover label={title} title={title} anchor={open.at} sheet={phone} onClose={() => setOpen(null)}>
      {edited.media && opens(edited) && <MenuItem icon="external" label={t("media.openThis", "Open it")} onClick={() => { setOpen(null); openFile(edited); }} />}
      <Suspense fallback={<div className="media-picker" />}><MediaPicker host={host} from={path} role={open.role} value={edited.value} onPick={(value) => save(edited, value)} onImported={onImported} /></Suspense>
    </Popover>}
  </div>;
}
