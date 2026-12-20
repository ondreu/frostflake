import { useMemo, useState } from "react";
import { FullScreen } from "./fullscreen";

// An HTML embed: a fenced block whose info string is `artefact` holds HTML
// (docs/syntax-tree.md, "HTML embeds"). It is shown in a sandboxed frame:
// `sandbox=""` gives no scripts, no same-origin access, no forms, no popups
// and no top navigation. The frame's own Content Security Policy blocks every
// network load (images and fonts only as data: URLs, inline styles allowed).
// The frame has a fixed height, since without scripts it cannot report its
// content's height. The user's HTML is never put into the app's DOM: only
// the frame's srcdoc carries it.

const FRAME_TITLE = "HTML embed";

/** The document the frame shows: the HTML, under a policy that blocks network loads. */
export function artefactDocument(html: string): string {
  return '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">'
    + "</head><body>" + html + "</body></html>";
}

function Frame({ srcDoc, className }: { srcDoc: string; className: string }) {
  return (
    <iframe className={className} sandbox="" srcDoc={srcDoc} title={FRAME_TITLE}
      referrerPolicy="no-referrer" loading="lazy" />
  );
}

/** An HTML embed in the preview: a clean window, with Full screen as a quiet corner control. */
export function ArtefactFrame({ html, id }: { html: string; id: string }) {
  const [full, setFull] = useState(false);
  const srcDoc = useMemo(() => artefactDocument(html), [html]);
  return (
    <figure className="u-code artefact embed-window" data-artefact={id}>
      <button type="button" className="icobtn embed-full" title="Full screen"
        onClick={() => setFull(true)}><span className="sr-only">Full screen</span></button>
      <Frame srcDoc={srcDoc} className="artefact-frame" />
      {full && (
        <FullScreen title={FRAME_TITLE} onClose={() => setFull(false)}>
          <Frame srcDoc={srcDoc} className="artefact-full-frame" />
        </FullScreen>
      )}
    </figure>
  );
}
