import { useEffect, useState } from "react";
import { Floating } from "./floating";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import type { WebEmbedSpec } from "./web-embed-url";

// A web embed: a page from the internet shown in a frame (YouTube, X posts,
// iframes, and pages linked from canvas cards). The frame is cross-origin to
// the app: web-embed-url.ts refuses the app's own origin, so allow-same-origin
// with allow-scripts does not give the page the app's storage or DOM. There is
// no allow-top-navigation, so the page cannot navigate the app away. Sites
// that refuse framing (X-Frame-Options, CSP frame-ancestors) show a blank or
// error frame that the page cannot detect to us, so the bar's "Open in
// browser" is always shown, and a canvas shows a card instead (canvas-link.tsx).
//
// The referrer is sent to nobody but YouTube: without one its player answers
// "Error 153". It gets the app's address, never the note's.

export const EMBED_SANDBOX = "allow-scripts allow-same-origin allow-popups allow-forms";
export const EMBED_ALLOW = "fullscreen; autoplay; encrypted-media";

/** The address the frame loads: a host whose pages have no web address puts one around YouTube. Null while it is asked. */
function useFrameSource(embed: WebEmbedSpec, host: Pick<NoteHost, "videoFrame"> | undefined, wanted: boolean): string | null {
  const wrapped = embed.provider === "youtube" && !!host?.videoFrame;
  const [found, setFound] = useState<{ src: string; frame: string } | null>(null);
  useEffect(() => {
    if (!wrapped || !wanted) return;
    let live = true;
    const show = (frame: string | null) => { if (live) setFound({ src: embed.src, frame: frame ?? embed.src }); };
    host!.videoFrame!(embed.src).then(show, () => show(null));
    return () => { live = false; };
  }, [wrapped, wanted, host, embed.src]);
  return !wrapped ? embed.src : found?.src === embed.src ? found.frame : null;
}

/**
 * One web embed: a bar (title or host, "Open in browser") and either the frame or, when remote
 * content is off and the user has not clicked Load, a placeholder with a "Load" button.
 * `interactive=false` makes the frame ignore the pointer (canvas: pan and zoom keep working).
 */
export function WebEmbed({ embed, load, openUrl, host, interactive = true, className = "", asCard }: {
  embed: WebEmbedSpec;
  /** The "Load remote content" setting. */
  load: boolean;
  openUrl: (url: string) => void;
  host?: Pick<NoteHost, "videoFrame">;
  interactive?: boolean;
  /** Extra class on the root (e.g. "canvas-web"). */
  className?: string;
  /** Shows a card in place of the frame, where there is one. */
  asCard?: () => void;
}) {
  // Loading for this one embed only, when the setting is off.
  const [loaded, setLoaded] = useState(false);
  const title = embed.title ?? embed.host;
  const src = useFrameSource(embed, host, load || loaded);
  return (
    <figure className={"web-embed " + className} data-web-embed={embed.host}>
      <div className="web-embed-bar">
        <span>{title}</span>
        {asCard && (load || loaded) && <button type="button" className="secondary" onClick={asCard}>{t("web.asCard", "Show as a card")}</button>}
        <button type="button" className="secondary" onClick={() => openUrl(embed.open)}>{t("web.openInBrowser", "Open in browser")}</button>
      </div>
      {load || loaded ? src && <Floating fill className="web-embed-frame" style={{ width: embed.width, height: embed.height }}>
        <iframe className={interactive ? "web-embed-frame" : "web-embed-frame inert"} src={src}
          sandbox={EMBED_SANDBOX} allow={EMBED_ALLOW} allowFullScreen referrerPolicy={embed.provider === "youtube" ? "strict-origin" : "no-referrer"}
          loading="lazy" title={title} width={embed.width} height={embed.height} />
      </Floating> : (
        <div className="web-embed-off">
          <p>{t("web.notLoaded", "Web embed from {host} not loaded.", { host: embed.host })}</p>
          <button type="button" onClick={() => setLoaded(true)}>{t("web.load", "Load")}</button>
        </div>
      )}
    </figure>
  );
}
