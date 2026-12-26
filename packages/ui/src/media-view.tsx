import { lazy, Suspense, useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import "./media.css";
import { useFileVersion } from "./attachment-changes";
import { imageSrcToVaultPath, isImageName } from "./attachment-paths.ts";
import type { AttachmentUrl, NoteHost } from "./host";
import { Icon } from "./icons";
import type { Media } from "./object-media.ts";

const PdfCover = lazy(() => import("./pdf-cover").then((module) => ({ default: module.PdfCover })));

const isPdf = (name: string) => /\.pdf$/i.test(name);

/** The media type of a picture's name; browsers name a few of them by another word than the ending. */
export function pictureMime(name: string): string {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? "png";
  const word = { jpg: "jpeg", svg: "svg+xml", ico: "x-icon", tif: "tiff" }[extension] ?? extension;
  return extension === "pdf" ? "application/pdf" : `image/${word}`;
}

/** The file a link in a note names: found like any link, else as a path beside the note. */
export async function picturePath(host: NoteHost, from: string, target: string): Promise<string> {
  const linked = await host.resolveLink(from, target).catch(() => null);
  return linked && (isImageName(linked.path) || isPdf(linked.path)) ? linked.path : imageSrcToVaultPath(from, target) ?? target;
}

/** Whether an element is on the screen or close to it; what is far away again can be let go. */
export function useNear<T extends Element>(margin = "400px") {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const watch = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), { rootMargin: margin });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [margin]);
  return { ref, near };
}

type Loaded = { url: string | null; path: string | null; failed: boolean; retry: () => void };

/** The bytes behind a picture, given back when it goes; `on` false holds nothing. */
function useMediaUrl(host: NoteHost, from: string, media: Media, loadRemote: boolean, on: boolean): Loaded {
  const [state, setState] = useState<{ url: string | null; path: string | null; failed: boolean }>({ url: null, path: null, failed: false });
  const [converted, setConverted] = useState(false);
  const named = media.kind === "file" ? media.target : media.kind === "url" ? media.url : "";
  // A file that is replaced is read again.
  const version = useFileVersion(state.path ?? "");
  useEffect(() => { setConverted(false); setState({ url: null, path: null, failed: false }); }, [host, from, named]);
  useEffect(() => {
    if (!on || media.kind === "color" || media.kind === "ready") return;
    if (media.kind === "url") { setState({ url: loadRemote ? named : null, path: null, failed: false }); return; }
    let live = true;
    let held: AttachmentUrl | null = null;
    void (async () => {
      const path = await picturePath(host, from, named);
      const next = converted ? await host.convertImage(path) : await host.attachmentUrl(path, pictureMime(path));
      if (!live) { next?.release(); return; }
      held = next;
      setState({ url: next?.url ?? null, path, failed: !next });
    })().catch(() => { if (live) setState((now) => ({ ...now, url: null, failed: true })); });
    return () => { live = false; held?.release(); setState((now) => now.url ? { ...now, url: null } : now); };
  }, [host, from, named, media.kind, loadRemote, on, converted, state.path === null ? 0 : version]);
  return { ...state, retry: () => {
    // One the webview cannot read is turned into one it can, once, where the host does that.
    if (media.kind === "file" && !converted && !isPdf(named)) setConverted(true);
    else setState((now) => ({ ...now, url: null, failed: true }));
  } };
}

/**
 * A cover or a picture, whatever it is: a colour, one that comes with the app,
 * a file of the vault or an address. `fallback` stands in while there is
 * nothing to show, and says so when there never will be.
 */
export function MediaView({ host, from, media, loadRemote, on = true, className, contain, backdrop, fallback, onShown }: {
  host: NoteHost; from: string; media: Media; loadRemote: boolean;
  /** It is near the screen. */
  on?: boolean;
  className?: string; contain?: boolean;
  /** A picture taller than its place stands whole, before a blurred copy of itself. */
  backdrop?: boolean;
  fallback: (state: "loading" | "missing" | "off") => ReactNode;
  onShown?: (image: HTMLImageElement) => void;
}) {
  const { url, failed, retry } = useMediaUrl(host, from, media, loadRemote, on);
  const [tall, setTall] = useState(false);
  if (media.kind === "color") return <span className={className} data-media="color" style={{ background: media.color }} />;
  if (media.kind === "ready") return <span className={className} data-media="ready" data-ready={media.name} />;
  if (!url) return <>{fallback(failed ? "missing" : media.kind === "url" && !loadRemote ? "off" : "loading")}</>;
  if (media.kind === "file" && isPdf(media.target)) return <Suspense fallback={fallback("loading")}><PdfCover url={url} onError={retry} className={className} /></Suspense>;
  const shown = (event: SyntheticEvent<HTMLImageElement>) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    setTall(naturalHeight * 1.6 > naturalWidth);
    onShown?.(event.currentTarget);
  };
  const image = <img className={className} data-media={media.kind} data-fit={contain || (backdrop && tall) ? "contain" : undefined} src={url} alt="" decoding="async"
    draggable={false} referrerPolicy="no-referrer" onLoad={shown} onError={retry} />;
  return backdrop && tall ? <><img className="media-backdrop" src={url} alt="" aria-hidden="true" draggable={false} referrerPolicy="no-referrer" />{image}</> : image;
}


/** A cover or picture as a value in a table or on a card: small, with its words after it. */
export function MediaValue({ host, from, media, loadRemote, children }: { host: NoteHost; from: string; media: Media; loadRemote: boolean; children?: ReactNode }) {
  const { ref, near } = useNear<HTMLSpanElement>();
  return <span ref={ref} className="media-value"><span className="media-value-face"><MediaView host={host} from={from} media={media} loadRemote={loadRemote} on={near} fallback={() => <Icon name="image" />} /></span>
    <span>{media.kind === "ready" ? media.name : children}</span></span>;
}
