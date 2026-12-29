import { bytesOf } from "./file-upload";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { isBlank } from "./base-model.ts";
import { rowsOf, someRows } from "./base-rows.ts";
import { errorMessage, type Json, type NoteHost } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { MediaView, useNear } from "./media-view";
import { addressOf, COVER_COLORS, linkToPicture, mediaOf, mediaValue, READY_COVERS, type MediaRole } from "./object-media.ts";
import { shownPath } from "./note-names.ts";
import { useSettings } from "./settings";
import { systemFiles } from "./canvas-paste.ts";
import { canPaste, pasteInto } from "./menu-clipboard";
import { isImageName } from "./attachment-paths.ts";
import { useIsMobile } from "./mobile";

// Chooses a cover or a picture: a colour, one that comes with the app, a
// picture of the vault, an upload, or an address. Nobody writes a link.

type Way = "color" | "ready" | "vault" | "url";
/** Pictures drawn at first; a button shows more. */
const PAGE = 48;
/** Every picture of the vault, the newest first. */
const PICTURES = `filters: '${["png", "jpg", "jpeg", "webp", "gif", "avif", "svg", "bmp", "heic", "heif", "tif", "tiff"].map((ext) => `file.ext == "${ext}"`).join(" || ")}'
views:
  - type: table
    name: Pictures
    order:
      - file.name
    sort:
      - property: file.mtime
        direction: DESC
`;
const READY_NAMES: Record<(typeof READY_COVERS)[number], () => string> = {
  glacier: () => t("media.ready.glacier", "Glacier"), aurora: () => t("media.ready.aurora", "Aurora"), dawn: () => t("media.ready.dawn", "Dawn"),
  dusk: () => t("media.ready.dusk", "Dusk"), meadow: () => t("media.ready.meadow", "Meadow"), sand: () => t("media.ready.sand", "Sand"),
  ember: () => t("media.ready.ember", "Ember"), lagoon: () => t("media.ready.lagoon", "Lagoon"), slate: () => t("media.ready.slate", "Slate"), night: () => t("media.ready.night", "Night"),
};

/** A picture of the vault, read only when it is scrolled to. */
function Thumb({ host, path, chosen, onPick }: { host: NoteHost; path: string; chosen: boolean; onPick: () => void }) {
  const { ref: button, near } = useNear<HTMLButtonElement>("200px");
  const media = useMemo(() => ({ kind: "file" as const, target: `/${path.split("/").map(encodeURIComponent).join("/")}` }), [path]);
  const name = path.split("/").pop()!;
  return <button ref={button} type="button" className="media-thumb" aria-pressed={chosen} aria-label={name} title={shownPath(path)} data-pick-picture={path} onClick={onPick}>
    <span className="media-thumb-face"><MediaView host={host} from="" media={media} loadRemote={false} on={near} fallback={(state) => <Icon name={state === "missing" ? "alert" : "image"} />} /></span>
    <span className="media-thumb-name">{name}</span></button>;
}

export function MediaPicker({ host, from = "", role, value, onPick, onImported }: {
  host: NoteHost;
  /** The note it is for: links are found from it, and an upload goes where its files go. */
  from?: string;
  role: MediaRole; value: Json | undefined;
  /** What to write, or null to take it away. */
  onPick: (value: string | null) => void;
  onImported?: () => void;
}) {
  const { settings } = useSettings();
  const now = mediaOf(value);
  const ways: { way: Way; label: string }[] = [
    ...(role === "cover" ? [{ way: "color" as const, label: t("media.color", "Colour") }, { way: "ready" as const, label: t("media.readyMade", "Ready-made") }] : []),
    { way: "vault", label: t("media.picture", "Picture") }, { way: "url", label: t("media.web", "Web address") },
  ];
  const [way, setWay] = useState<Way>(now?.kind === "file" ? "vault" : now?.kind === "url" ? "url" : role === "cover" ? now?.kind === "color" ? "color" : "ready" : "vault");
  const [custom, setCustom] = useState(now?.kind === "color" && now.color.length === 7 ? now.color : "#8cd9e8");
  const [address, setAddress] = useState(now?.kind === "url" ? now.url : "");
  const [pictures, setPictures] = useState<{ paths: string[]; count: number; words: string } | null>(null);
  const [query, setQuery] = useState("");
  const words = query.trim();
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [current, setCurrent] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null), camera = useRef<HTMLInputElement>(null);
  const phone = useIsMobile();
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => {
    if (way !== "vault") return;
    const stop = new AbortController();
    someRows(host, null, shown, { search: words }, { source: PICTURES, signal: stop.signal, ...(pictures ? { changed: [] } : {}) }).then(
      (result) => { if (!stop.signal.aborted) setPictures({ paths: rowsOf(result).map((row) => row.path), count: result.shown, words }); },
      (failure) => { if (!stop.signal.aborted) { setPictures({ paths: [], count: 0, words }); setProblem(errorMessage(failure)); } });
    return () => stop.abort();
  }, [host, way, words, shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const target = now?.kind === "file" ? now.target : null;
  useEffect(() => { if (target) host.resolveLink(from, target).then((found) => { if (live.current) setCurrent(found?.path ?? null); }, () => {}); }, [host, from, target]);

  async function choose(path: string) {
    setBusy(true);
    const link = await linkToPicture(path, (name) => host.resolveLink(from, name));
    if (live.current) onPick(link);
  }
  async function upload(picked: File | undefined) {
    if (!picked || !host.importAttachment) return;
    setProblem("");
    if (!/^image\//.test(picked.type) && !/\.(png|jpe?g|webp|gif|avif|svg|bmp|heic|heif|tiff?)$/i.test(picked.name)) { setProblem(t("media.notPicture", "“{name}” is not a picture.", { name: picked.name })); return; }
    setBusy(true);
    try {
      const made = await host.importAttachment({ bytes: await bytesOf(picked), name: picked.name, ...(from ? { notePath: from } : {}) });
      onImported?.();
      await choose(made.path);
    } catch (failure) { if (live.current) { setProblem(errorMessage(failure)); setBusy(false); } }
  }
  const box = useRef<HTMLDivElement>(null);
  const system = !!host.clipboardPicture || !!host.clipboardFiles;
  const nothing = () => setProblem(t("media.noPicturePasted", "There is no picture in the clipboard."));
  async function paste() {
    setProblem("");
    if (!system) { if (box.current) await pasteInto(box.current); return; }
    try {
      const [picture] = await systemFiles(host, from);
      if (!live.current) return;
      if (typeof picture === "string") { onImported?.(); if (isImageName(picture)) await choose(picture); else nothing(); }
      else if (picture) await upload(picture);
      else nothing();
    } catch (failure) { if (live.current) setProblem(errorMessage(failure)); }
  }
  const latest = useRef({ upload, paste, nothing, busy });
  latest.current = { upload, paste, nothing, busy };
  // Ctrl+V anywhere while this is open; text still goes to the field it is pasted into.
  useEffect(() => {
    if (!host.importAttachment) return;
    const take = (event: ClipboardEvent) => {
      const { upload, paste, nothing, busy } = latest.current;
      const picture = Array.from(event.clipboardData?.files ?? []).find((one) => one.type.startsWith("image/"));
      if (!picture && event.clipboardData?.types.includes("text/plain") && event.target instanceof HTMLInputElement) return;
      event.preventDefault();
      event.stopPropagation();
      if (busy) return;
      if (picture) void upload(picture);
      else if (system) void paste();
      else nothing();
    };
    window.addEventListener("paste", take, true);
    return () => window.removeEventListener("paste", take, true);
  }, [host, system]);
  const url = addressOf(address);
  const arrows = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button"));
    const next = stops[stops.indexOf(document.activeElement as HTMLElement) + step];
    if (next) { event.preventDefault(); next.focus(); }
  };

  return <div ref={box} tabIndex={-1} className="media-picker" data-media-picker={role} aria-busy={busy}>
    <div className="seg" role="group" aria-label={t("media.kind", "Kind of picture")}>{ways.map((item) => <button key={item.way} type="button" aria-pressed={way === item.way} data-media-way={item.way}
      onClick={() => { setWay(item.way); setProblem(""); }}>{item.label}</button>)}</div>
    {way === "color" && <>
      <div className="media-swatches" onKeyDown={arrows}>{COVER_COLORS.map((color) => <button key={color} type="button" className="media-swatch" style={{ background: color }} aria-label={color} title={color}
        data-pick-color={color} aria-pressed={now?.kind === "color" && now.color === color} onClick={() => onPick(mediaValue({ kind: "color", color }))}>
        {now?.kind === "color" && now.color === color && <Icon name="check" />}</button>)}</div>
      <div className="media-line"><label>{t("media.otherColor", "Another colour")}<input type="color" value={custom} onChange={(event) => setCustom(event.currentTarget.value)} /></label>
        <button type="button" className="secondary" data-use-color onClick={() => onPick(mediaValue({ kind: "color", color: custom.toLowerCase() }))}>{t("media.useColor", "Use this colour")}</button></div>
    </>}
    {way === "ready" && <div className="media-ready-list" onKeyDown={arrows}>{READY_COVERS.map((name) => <button key={name} type="button" className="media-ready-pick" data-pick-ready={name}
      aria-pressed={now?.kind === "ready" && now.name === name} onClick={() => onPick(mediaValue({ kind: "ready", name }))}><span data-media="ready" data-ready={name} /><small>{READY_NAMES[name]()}</small></button>)}</div>}
    {way === "vault" && <>
      <div className="media-line">
        {host.importAttachment && phone && <><button type="button" className="secondary" data-camera disabled={busy} onClick={() => camera.current?.click()}><Icon name="camera" />{t("media.camera", "Take a photo")}</button>
          <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(event) => { void upload(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></>}
        {host.importAttachment && (system || canPaste()) && <button type="button" className="secondary" data-paste disabled={busy} onClick={() => void paste()}><Icon name="copy" />{t("media.paste", "Paste")}</button>}
        {host.importAttachment && <><button type="button" className="secondary" data-upload disabled={busy} onClick={() => file.current?.click()}><Icon name="plus" />{t("media.upload", "Upload")}</button>
          <input ref={file} type="file" accept="image/*" hidden onChange={(event) => { void upload(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} /></>}
        <input type="search" aria-label={t("media.find", "Find a picture")} placeholder={t("media.find", "Find a picture")} value={query} onChange={(event) => { setQuery(event.currentTarget.value); setShown(PAGE); }} />
      </div>
      {!pictures ? <p className="bv-faint" role="status">{t("common.loading", "Loading…")}</p>
        : pictures.count ? <div className="media-thumbs">{pictures.paths.map((path) => <Thumb key={path} host={host} path={path} chosen={path === current} onPick={() => void choose(path)} />)}
          {pictures.count > pictures.paths.length && <button type="button" className="ghost media-more" onClick={() => setShown(shown + PAGE)}>{t("media.more", "Show more")}</button>}</div>
          : <p className="bv-faint" role="status">{pictures.words ? t("media.noneFound", "No picture is called that.") : t("media.none", "There are no pictures in this vault yet.")}</p>}
    </>}
    {way === "url" && <form className="media-address" onSubmit={(event) => { event.preventDefault(); if (url) onPick(url); }}>
      <input type="text" inputMode="url" autoFocus data-autofocus aria-label={t("media.address", "Address of a picture")} placeholder="https://…" value={address} autoCapitalize="off" spellCheck={false}
        onChange={(event) => setAddress(event.currentTarget.value)} />
      <button type="submit" className="primary" disabled={!url}>{t("common.use", "Use")}</button>
      {address.trim() && !url && <p className="bv-faint">{t("media.badAddress", "Paste a whole address, such as https://example.com/picture.jpg.")}</p>}
      {!settings.loadRemote && <p className="bv-faint">{t("media.remoteOff", "Pictures from the web are switched off in Settings, so it will not be shown.")}</p>}
      {url && settings.loadRemote && <div className="media-try"><MediaView key={url} host={host} from="" media={{ kind: "url", url }} loadRemote contain
        fallback={(state) => <span className="bv-faint">{state === "missing" ? t("media.cannotShow", "There is no picture at this address.") : ""}</span>} /></div>}
    </form>}
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
    {!isBlank(value) && <button type="button" className="bv-item bv-faint" data-remove-media onClick={() => onPick(null)}><Icon name="x" /><span className="bv-item-label">{role === "cover" ? t("media.removeCover", "Remove the cover") : t("media.removePicture", "Remove the picture")}</span></button>}
  </div>;
}
