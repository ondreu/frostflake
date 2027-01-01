import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type SyntheticEvent } from "react";
import { t } from "./i18n";
import { annotateLabel, canAnnotate, canMark, useFileOpening } from "./file-opening";
import { useFileVersion } from "./attachment-changes";
import { errorMessage, type AttachmentUrl, type FileKind, type NoteHost } from "./host";

// Attachments: images, text files, and files the apps open with another app.
// Every view reads its bytes through the host; only the pages for marks write.

/** How long an opened tab's blob URL lives: long enough for the browser to load it. */
const TAB_RELEASE_MS = 60_000;

/** Sizes of images seen in this session, so one that loads again keeps its room. */
const sizes = new Map<string, { wide: number; high: number }>();

/** The room of an image that is still on its way, when it was seen before. */
export function imageRoom(path: string, width?: number, height?: number): CSSProperties | undefined {
  const size = sizes.get(path);
  if (!size) return undefined;
  // A width of its own, not a share of the line: what stands around an image is only as wide as the image.
  const wide = width ?? size.wide;
  return { display: "inline-block", maxWidth: "100%", width: wide, aspectRatio: height ? wide / height : size.wide / size.high };
}

export function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

/** A blob URL for an attachment, released when the path changes or the view unmounts. A replaced file gets a new one, and the old one stays until then. */
export function useAttachmentUrl(host: NoteHost, path: string, mime: string) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const version = useFileVersion(path);
  const held = useRef<AttachmentUrl | null>(null);
  useEffect(() => {
    setUrl(null);
    setError(null);
    return () => {
      held.current?.release();
      held.current = null;
    };
  }, [host, path, mime]);
  useEffect(() => {
    let live = true;
    host.attachmentUrl(path, mime).then((next) => {
      // Gone before it arrived: release it now, nothing shows it.
      if (!live) {
        next.release();
        return;
      }
      held.current?.release();
      held.current = next;
      setUrl(next.url);
    }, (failure) => {
      if (live) setError(errorMessage(failure));
    });
    return () => { live = false; };
  }, [host, path, mime, version]);
  return { url, error };
}

/**
 * An image from the host's URL. An image the webview cannot decode is
 * converted once by the host (a PNG, on the desktop); when that fails too the
 * alt text and an "Open with another app" button show. SVG only ever loads
 * here, as an `<img>`: its scripts never run.
 */
export function AttachmentImage({ host, path, mime, alt, width, height, className, style, onActivate, onShown, fallback }: {
  host: NoteHost;
  path: string;
  mime: string;
  alt: string;
  width?: number;
  height?: number;
  className?: string;
  style?: CSSProperties;
  /** Makes the image a button (a click or Enter), for example to open it in full. */
  onActivate?: (image: HTMLImageElement) => void;
  /** Told once the image is loaded. */
  onShown?: (image: HTMLImageElement) => void;
  /** Told why the image cannot be shown, in place of the words and button here. */
  fallback?: (problem: string) => void;
}) {
  const { url, error } = useAttachmentUrl(host, path, mime);
  const [converted, setConverted] = useState<AttachmentUrl | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** The path whose image stands on the page; until then it keeps the room of the last time. */
  const [drawn, setDrawn] = useState<string | null>(null);
  const tried = useRef(false);
  const current = useRef(path);
  const mounted = useRef(true);
  current.current = path;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // A converted URL belongs to one path: drop it (and release it) when the path changes.
  useEffect(() => {
    tried.current = false;
    setFailure(null);
    setConverted(null);
  }, [host, path]);
  useEffect(() => () => converted?.release(), [converted]);

  async function onError() {
    if (tried.current) {
      setFailure("The image could not be shown.");
      return;
    }
    tried.current = true;
    const asked = path;
    try {
      const next = await host.convertImage(path);
      if (!next) {
        setFailure("This image type is not supported on this device.");
        return;
      }
      if (!mounted.current || current.current !== asked) {
        next.release();
        return;
      }
      setConverted(next);
    } catch (problem) {
      if (mounted.current && current.current === asked) setFailure(errorMessage(problem));
    }
  }

  const shown = converted?.url ?? url;
  const problem = failure ?? (!shown ? error : null);
  const told = useRef(fallback);
  told.current = fallback;
  useEffect(() => { if (problem) told.current?.(problem); }, [problem]);
  if (problem) {
    return (
      <span className="att-broken">
        {alt}{" "}
        <span className="instruction">{problem}</span>{" "}
        <button type="button" className="secondary" onClick={() => {
          host.openExternal(path).then(() => undefined, (failed) => setFailure(errorMessage(failed)));
        }}>Open with another app</button>
      </span>
    );
  }
  if (!shown) {
    return <span className="att-pending" style={{ ...imageRoom(path, width, height), ...style }}>{alt}</span>;
  }
  return (
    <img className={["att-image", className].filter(Boolean).join(" ")} src={shown} alt={alt}
      width={width} height={height} style={drawn === path ? style : { ...imageRoom(path, width, height), display: undefined, ...style }} onError={() => void onError()} data-name={baseName(path)}
      onLoad={(event) => { const { naturalWidth, naturalHeight } = event.currentTarget; if (naturalHeight) sizes.set(path, { wide: naturalWidth, high: naturalHeight }); setDrawn(path); onShown?.(event.currentTarget); }}
      role={onActivate ? "button" : undefined} tabIndex={onActivate ? 0 : undefined}
      onClick={onActivate ? (event) => {
        // A click on an image in a note must not start editing that note's unit.
        event.stopPropagation();
        onActivate(event.currentTarget);
      } : undefined}
      onKeyDown={onActivate ? (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.stopPropagation();
        onActivate(event.currentTarget);
      } : undefined} />
  );
}

/** The picture or first page of a file under a File object's name, with the way to the file's own page. */
export function FilePreview({ host, path, kind, page, canWrite }: { host: NoteHost; path: string; kind: FileKind; page?: number; canWrite: boolean }) {
  const openFile = useFileOpening();
  const name = baseName(path);
  const [message, setMessage] = useState<string | null>(null);
  const run = (action: () => Promise<unknown>) => () => {
    setMessage(null);
    action().catch((failed) => setMessage(errorMessage(failed)));
  };
  if (kind.kind === "pdf") return <PdfEmbedView host={host} path={path} page={page ?? 1} canWrite={canWrite} />;
  if (kind.kind !== "image") return null;
  return <div className="att-image-view">
    <AttachmentImage host={host} path={path} mime={kind.mime} alt={name} style={{ maxWidth: "100%", maxHeight: "70vh", objectFit: "contain" }} onActivate={() => openFile({ path })} />
    <div className="att-actions">
      <button type="button" className="secondary" data-view-larger onClick={() => openFile({ path })}>{t("viewer.open", "View larger")}</button>
      {canWrite && canAnnotate(host) && canMark(kind.mime) && <button type="button" className="secondary" data-annotate-open onClick={() => openFile({ path, annotate: true })}>{annotateLabel()}</button>}
      <button type="button" className="secondary" onClick={run(() => host.openExternal(path))}>{host.openExternalLabel}</button>
      {host.revealInFolder !== null && <button type="button" className="ghost" onClick={run(() => host.revealInFolder!(path))}>{t("embed.reveal", "Show in folder")}</button>}
    </div>
    {message && <p className="notice" role="alert">{message}</p>}
  </div>;
}

const PdfNoteEmbed = lazy(() => import("./pdf-embed"));
function PdfEmbedView({ host, path, page, canWrite }: { host: NoteHost; path: string; page: number; canWrite: boolean }) {
  const openFile = useFileOpening();
  const { url, error } = useAttachmentUrl(host, path, "application/pdf");
  if (error) return <p role="alert">{error}</p>;
  const waiting = <p role="status">{t("attachments.pdfLoading", "Loading PDF…")}</p>;
  return url ? <Suspense fallback={waiting}><PdfNoteEmbed host={host} path={path} url={url} name={baseName(path)} startPage={page} canWrite={canWrite} list open={(next) => openFile({ path: next })} /></Suspense> : waiting;
}

/** A text file, read-only, in a monospace block. */
export function TextView({ host, path, language }: { host: NoteHost; path: string; language: string }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setText(null);
    setError(null);
    host.readText(path).then((next) => {
      if (live) setText(next);
    }, (failed) => {
      if (live) setError(errorMessage(failed));
    });
    return () => { live = false; };
  }, [host, path]);
  return (
    <div className="att-text-view">
      <p className="att-text-language secondary">{language}</p>
      {error && <p className="notice" role="alert">{error}</p>}
      {text !== null && <pre className="att-text">{text}</pre>}
    </div>
  );
}

/** A page of a PDF, from 1; a new object goes there again. */
export type PdfPlace = { page: number };

/** Why a sound or a video does not play here, once its player says so. */
export function useMediaProblem(host: NoteHost, path: string, mime: string, url: string | null) {
  const [failure, setFailure] = useState<{ url: string; message: string }>();
  const look = (failed: boolean) => {
    if (url) void import("./video-codecs").then(({ mediaProblem }) => mediaProblem(host, path, mime, url, failed))
      .then((message) => { if (message) setFailure({ url, message }); }, () => undefined);
  };
  return {
    message: failure?.url === url ? failure.message : null,
    onError: () => look(true),
    // A player without the picture's decoder plays the sound over an empty picture and calls that no error.
    onLoaded: (event: SyntheticEvent<HTMLVideoElement>) => { if (!event.currentTarget.videoWidth) look(false); },
  };
}

const MediaPage = lazy(() => import("./sound-embed").then((module) => ({ default: module.MediaPage })));
/** A sound or a video in its own tab, with the player notes and canvases have. */
export function MediaAttachment(props: { host: NoteHost; path: string; kind: Extract<FileKind, { kind: "media" }> }) {
  return <Suspense fallback={<p role="status">{t("attachments.loading", "Loading file…")}</p>}><MediaPage {...props} /></Suspense>;
}

/** A file the apps do not show: opened with another app, downloaded, or opened in a new tab. */
export function ExternalFile({ host, path, kind, compact }: { host: NoteHost; path: string; kind: FileKind; compact?: boolean }) {
  const name = baseName(path);
  const mime = kind.kind === "pdf" ? "application/pdf"
    : "mime" in kind ? kind.mime : "application/octet-stream";
  const tabable = host.canOpenInTab
    && (kind.kind === "pdf" || (kind.kind === "media" && /^(audio|video)\//.test(kind.mime)));
  const [message, setMessage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const run = (action: () => Promise<string | undefined>) => {
    setMessage(null);
    setFailed(false);
    action().then((note) => setMessage(note ?? null), (problem) => {
      setFailed(true);
      setMessage(errorMessage(problem));
    });
  };
  async function openInTab() {
    const next = await host.attachmentUrl(path, mime);
    window.open(next.url, "_blank", "noopener");
    window.setTimeout(next.release, TAB_RELEASE_MS);
    return undefined;
  }
  return (
    <section className="att-external">
      {!compact && <><p className="att-name">{name}</p><p className="att-type instruction">{mime}</p></>}
      <div className="att-actions">
        <button type="button" className="secondary" onClick={() => run(async () => {
          const result = await host.openExternal(path);
          return result === "downloaded" ? "Downloaded." : undefined;
        })}>{host.openExternalLabel}</button>
        {tabable && <button type="button" className="secondary" onClick={() => run(openInTab)}>Open in a new tab</button>}
        {host.revealInFolder !== null && (
          <button type="button" className="ghost" onClick={() => run(async () => {
            await host.revealInFolder!(path);
            return undefined;
          })}>Show in folder</button>
        )}
      </div>
      {message && <p className={failed ? "notice" : "instruction"} role={failed ? "alert" : "status"}>{message}</p>}
    </section>
  );
}
