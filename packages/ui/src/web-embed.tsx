import { useState } from "react";
import type { WebEmbedSpec } from "./web-embed-url";

// A web embed: a page from the internet shown in a frame (YouTube, X posts,
// iframes, and pages linked from canvas cards). The frame is cross-origin to
// the app: web-embed-url.ts refuses the app's own origin, so allow-same-origin
// with allow-scripts does not give the page the app's storage or DOM. There is
// no allow-top-navigation, so the page cannot navigate the app away. The
// referrer is not sent. Sites that refuse framing (X-Frame-Options, CSP
// frame-ancestors) show a blank or error frame that the page cannot detect to
// us, so the bar's "Open in browser" is always shown.

export const EMBED_SANDBOX = "allow-scripts allow-same-origin allow-popups allow-forms";
export const EMBED_ALLOW = "fullscreen; autoplay; encrypted-media";

/**
 * One web embed: a bar (title or host, "Open in browser") and either the frame or, when remote
 * content is off and the user has not clicked Load, a placeholder with a "Load" button.
 * `interactive=false` makes the frame ignore the pointer (canvas: pan and zoom keep working).
 */
export function WebEmbed({ embed, load, openUrl, interactive = true, className = "" }: {
  embed: WebEmbedSpec;
  /** The "Load remote content" setting. */
  load: boolean;
  openUrl: (url: string) => void;
  interactive?: boolean;
  /** Extra class on the root (e.g. "canvas-web"). */
  className?: string;
}) {
  // Loading for this one embed only, when the setting is off.
  const [loaded, setLoaded] = useState(false);
  const title = embed.title ?? embed.host;
  return (
    <figure className={"web-embed " + className} data-web-embed={embed.host}>
      <div className="web-embed-bar">
        <span>{title}</span>
        <button type="button" className="secondary" onClick={() => openUrl(embed.open)}>Open in browser</button>
      </div>
      {load || loaded ? (
        <iframe className={interactive ? "web-embed-frame" : "web-embed-frame inert"} src={embed.src}
          sandbox={EMBED_SANDBOX} allow={EMBED_ALLOW} allowFullScreen referrerPolicy="no-referrer"
          loading="lazy" title={title} width={embed.width} height={embed.height} />
      ) : (
        <div className="web-embed-off">
          <p>Web embed from {embed.host} not loaded.</p>
          <button type="button" onClick={() => setLoaded(true)}>Load</button>
        </div>
      )}
    </figure>
  );
}
