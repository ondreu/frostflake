import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { t } from "./i18n";
import { embedMenus, showMenuFor } from "./menu-targets";

// A picture or a page, large, over the note. The note stays where it was:
// Escape, Close or a click beside the picture returns to it.

const STEPS = [1, 1.5, 2, 3, 4, 6];

export function MediaViewer({ name, index, total, onStep, onClose, onAnnotate, children }: {
  name: string;
  /** Which of `total` is shown, from 0. */
  index: number;
  total: number;
  onStep: (index: number) => void;
  onClose: () => void;
  /** Opens what is shown for marks; left out where it cannot be marked. */
  onAnnotate?: () => void;
  /** The picture; it fills the width it is given. */
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => { setZoom(1); }, [index]);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const surface = dialog.current;
    if (surface && !surface.open) surface.showModal();
    return () => {
      if (surface?.open) surface.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const scale = (step: 1 | -1) => setZoom((now) => step > 0
    ? STEPS.find((value) => value > now) ?? now : [...STEPS].reverse().find((value) => value < now) ?? now);
  const go = (step: number) => { if (index + step >= 0 && index + step < total) onStep(index + step); };
  function onKey(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "ArrowLeft") go(-1);
    else if (event.key === "ArrowRight") go(1);
    else if (event.key === "+" || event.key === "=") scale(1);
    else if (event.key === "-") scale(-1);
    else if (event.key === "Escape") onClose();
    else return;
    event.preventDefault();
  }
  const stop = (event: SyntheticEvent) => event.stopPropagation();
  return createPortal(
    <dialog ref={dialog} className="media-viewer" aria-modal="true" aria-label={name} onKeyDown={onKey}
      onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={stop} onPointerDown={stop} onContextMenu={(event) => showMenuFor(event)}>
      <header>
        <b>{name}</b>
        {total > 1 && <span data-viewer-count>{t("viewer.count", "{index} of {total}", { index: index + 1, total })}</span>}
        <button type="button" className="icobtn" aria-label={t("viewer.smaller", "Zoom out")} disabled={zoom === 1} onClick={() => scale(-1)}><Icon name="minus" /></button>
        <output>{Math.round(zoom * 100)} %</output>
        <button type="button" className="icobtn" aria-label={t("viewer.larger", "Zoom in")} disabled={zoom === STEPS[STEPS.length - 1]} onClick={() => scale(1)}><Icon name="plus" /></button>
        {onAnnotate && <button type="button" className="icobtn" data-viewer-annotate aria-label={t("annotate.open", "Annotate")} title={t("annotate.open", "Annotate")}
          onClick={() => { onClose(); onAnnotate(); }}><Icon name="marks" /></button>}
        <button type="button" className="icobtn" autoFocus aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>
      </header>
      <div className="viewer-stage" data-zoomed={zoom > 1 ? "" : undefined} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
        onDoubleClick={(event) => { if (event.target !== event.currentTarget) setZoom((now) => now === 1 ? 2 : 1); }}>
        <div className="viewer-page" style={{ "--zoom": zoom } as React.CSSProperties}
          onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>{children}</div>
      </div>
      {total > 1 && <>
        <button type="button" className="icobtn viewer-step back" aria-label={t("viewer.previous", "Previous")} disabled={index === 0} onClick={() => go(-1)}><Icon name="chevron" /></button>
        <button type="button" className="icobtn viewer-step" aria-label={t("viewer.next", "Next")} disabled={index === total - 1} onClick={() => go(1)}><Icon name="chevron" /></button>
      </>}
    </dialog>, document.body);
}

type Picture = { src: string; name: string; annotate?: () => void };

/** What "Annotate" in the picture's own menu does. */
function annotateOf(image: HTMLImageElement): (() => void) | undefined {
  const frame = image.closest(".media-resize");
  const entry = frame && embedMenus.get(frame)?.().find((item) => item !== "-" && item.id === "annotate");
  return entry && entry !== "-" ? entry.run : undefined;
}

/** The pictures of the note around `image`, in reading order, and which one it is. */
export function picturesAround(image: HTMLImageElement): { pictures: Picture[]; index: number } {
  const note = image.closest(".preview") ?? image.parentElement!;
  const images = Array.from(note.querySelectorAll<HTMLImageElement>("img.att-image, img[data-remote-image]"))
    .filter((candidate) => candidate === image || candidate.naturalWidth > 0);
  return {
    pictures: images.map((candidate) => ({ src: candidate.src, name: candidate.dataset.name || candidate.alt, annotate: annotateOf(candidate) })),
    index: Math.max(0, images.indexOf(image)),
  };
}

export function PictureViewer({ pictures, index, onClose }: { pictures: Picture[]; index: number; onClose: () => void }) {
  const [at, setAt] = useState(index);
  const shown = pictures[at];
  return <MediaViewer name={shown.name} index={at} total={pictures.length} onStep={setAt} onClose={onClose} onAnnotate={shown.annotate}>
    <img src={shown.src} alt={shown.name} referrerPolicy="no-referrer" draggable={false} />
  </MediaViewer>;
}
