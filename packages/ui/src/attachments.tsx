import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { t } from "./i18n";
import { FullScreen } from "./fullscreen";
import { annotateLabel, annotatePdf, annotatePicture, canAnnotate, canMark } from "./annotate-open";
import { isEditedName } from "./annotate-model";
import { useFileVersion } from "./attachment-changes";
import { errorMessage, type AttachmentUrl, type FileKind, type NoteHost } from "./host";

// Attachments: images, text files, and files the apps open with another app.
// Every view reads its bytes through the host; only the editors for marks write.

/** How long an opened tab's blob URL lives: long enough for the browser to load it. */
const TAB_RELEASE_MS = 60_000;

/** Shapes of images seen in this session, so one that loads again keeps its room. */
const shapes = new Map<string, number>();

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
export function AttachmentImage({ host, path, mime, alt, width, height, className, style, onActivate, fallback }: {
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
  /** Told why the image cannot be shown, in place of the words and button here. */
  fallback?: (problem: string) => void;
}) {
  const { url, error } = useAttachmentUrl(host, path, mime);
  const [converted, setConverted] = useState<AttachmentUrl | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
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
    const shape = shapes.get(path);
    return <span className="att-pending" style={shape ? { display: "inline-block", maxWidth: "100%", width: width ?? "100%", aspectRatio: shape } : undefined}>{alt}</span>;
  }
  return (
    <img className={["att-image", className].filter(Boolean).join(" ")} src={shown} alt={alt}
      width={width} height={height} style={style} onError={() => void onError()} data-name={baseName(path)}
      onLoad={(event) => { const { naturalWidth, naturalHeight } = event.currentTarget; if (naturalHeight) shapes.set(path, naturalWidth / naturalHeight); }}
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

/** An image file: fit to the window, with full screen, open with another app, and show in folder. */
export function ImageView({ host, path, mime, canWrite = false, open }: {
  host: NoteHost; path: string; mime: string;
  /** Marks may be saved; `open` then shows the file they are in. */
  canWrite?: boolean; open?: (path: string) => void;
}) {
  const name = baseName(path);
  const [full, setFull] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const run = (action: () => Promise<unknown>) => {
    setMessage(null);
    action().catch((failed) => setMessage(errorMessage(failed)));
  };
  return (
    <div className="att-image-view">
      <AttachmentImage host={host} path={path} mime={mime} alt={name}
        style={{ maxWidth: "100%", maxHeight: "70vh", objectFit: "contain" }} />
      <div className="att-actions">
        <button type="button" className="secondary" onClick={() => setFull(true)}>Full screen</button>
        {canWrite && canAnnotate(host) && canMark(mime) && <button type="button" className="secondary" data-annotate-open
          onClick={() => run(() => annotatePicture({ host, path, place: null, onSaved: (saved) => { if (saved !== path) open?.(saved); } }))}>{annotateLabel()}</button>}
        {open && host.readAttachment && isEditedName(name) && <button type="button" className="secondary" onClick={() => run(async () => {
          const original = await (await import("./annotate-picture")).originalOf(host, path);
          if (!original) throw new Error(t("annotate.noOriginal", "The original of this picture was not found beside it."));
          open(original);
        })}>{t("annotate.openOriginal", "Open the original")}</button>}
        <button type="button" className="secondary" onClick={() => run(() => host.openExternal(path))}>
          Open with another app
        </button>
        {host.revealInFolder !== null && (
          <button type="button" className="ghost" onClick={() => run(() => host.revealInFolder!(path))}>
            Show in folder
          </button>
        )}
      </div>
      {message && <p className="notice" role="alert">{message}</p>}
      {full && (
        <FullScreen title={name} onClose={() => setFull(false)}>
          <AttachmentImage host={host} path={path} mime={mime} alt={name}
            style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
        </FullScreen>
      )}
    </div>
  );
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

const PdfView = lazy(() => import("./pdf-view"));

/** A page of a PDF, from 1; a new object goes there again. */
export type PdfPlace = { page: number };

export function hasMediaViewer(kind: FileKind): boolean {
  return kind.kind === "pdf" || (kind.kind === "media" && kind.mime.startsWith("audio/"));
}

export function MediaAttachment({ host, path, kind, at, canWrite = false }: {
  host: NoteHost; path: string; kind: FileKind;
  /** Where a link into a PDF goes. */
  at?: PdfPlace;
  canWrite?: boolean;
}) {
  const name = baseName(path);
  const pdf = kind.kind === "pdf";
  const { url, error } = useAttachmentUrl(host, path, pdf ? "application/pdf"
    : kind.kind === "media" ? kind.mime : "application/octet-stream");
  const [audioFailed, setAudioFailed] = useState(false);
  const loading = t("attachments.loading", "Loading file…");
  return <div className="attachment-media">
    {error ? <p role="alert">{error}</p> : !url ? <p role="status">{loading}</p> : pdf
      ? <Suspense fallback={<p role="status">{loading}</p>}>
        <PdfView url={url} name={name} at={at} annotate={canWrite && canAnnotate(host) ? (at) => annotatePdf({ host, path, page: at }) : undefined} />
      </Suspense>
      : <audio controls preload="metadata" aria-label={name} src={url} onError={() => setAudioFailed(true)} />}
    {audioFailed && <p role="alert">{t("attachments.audioError", "This audio could not be played.")}</p>}
    <ExternalFile host={host} path={path} kind={kind} compact />
  </div>;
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
