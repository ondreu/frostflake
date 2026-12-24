import { useEffect, useState } from "react";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { pageHead, type PageHead } from "./page-head";
import { useSettings } from "./settings";
import { embedForUrl, isEmbedAddress, refusesFrames, type WebEmbedSpec } from "./web-embed-url";
import { WebEmbed } from "./web-embed";

// A link card on a canvas. Most sites refuse to stand in a frame, and a
// browser never says that one did: the frame is just blank. So a page is a
// card with its title, address and picture, and stands in a frame only where
// that is known to work: a video, a post or an address made for it; a site
// whose headers allow it, where the app can read them; or a site the user
// asked for, which is remembered.

/** What is known of a page: whether it may stand in a frame (null: nobody can tell), and what it says of itself. */
type Page = { frames: boolean | null; head: PageHead };

/** The pages asked for since the app started, by address. */
const asked = new WeakMap<object, Map<string, Promise<Page>>>();

function askPage(host: NoteHost, url: string): Promise<Page> {
  let pages = asked.get(host);
  if (!pages) asked.set(host, (pages = new Map()));
  let page = pages.get(url);
  if (!page) {
    if (pages.size > 300) pages.clear();
    page = host.pageCard!(url).then(({ url: at, frames, html }) => ({ frames, head: pageHead(html, at) }), () => ({ frames: null, head: {} }));
    pages.set(url, page);
  }
  return page;
}

/** The page of a link card, or null while it is asked for or when it is not to be asked. */
function usePage(host: NoteHost, url: string, wanted: boolean): Page | null {
  const [found, setFound] = useState<{ url: string; page: Page } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void askPage(host, url).then((page) => { if (live) setFound({ url, page }); });
    return () => { live = false; };
  }, [host, url, wanted]);
  return found?.url === url ? found.page : null;
}

/** As many sites as are remembered; the ones asked for last stay. */
const SITES = 200;

export function LinkCard({ host, url, interactive }: { host: NoteHost; url: string; interactive: boolean }) {
  const { settings, update } = useSettings();
  const embed = embedForUrl(url, location.origin);
  const load = settings.loadRemote;
  const [once, setOnce] = useState<string | null>(null);
  const site = embed && new URL(embed.open).host;
  const chosen = !!site && settings.framedSites.includes(site);
  const made = !!embed && (embed.provider !== "page" || isEmbedAddress(url));
  // Where the setting is off, nothing is read from the internet until the user says so.
  const page = usePage(host, url, load && !!embed && !made && !chosen && !!host.pageCard);
  const openUrl = (address: string) => void host.openUrl(address);
  if (!embed || !site) return <a className="canvas-link" href={url} target="_blank" rel="noopener noreferrer"
    onClick={(event) => { event.preventDefault(); openUrl(url); }}>{url}</a>;
  const frame = (asCard?: () => void) => <WebEmbed embed={embed} host={host} load={load} openUrl={openUrl} interactive={interactive} className="canvas-web" asCard={asCard} />;
  if (made || (page?.frames && !chosen)) return frame();
  if (chosen) return frame(() => update({ framedSites: settings.framedSites.filter((item) => item !== site) }));
  // Where the setting is off, "Load" shows this one page; it is not remembered.
  if (once === url) return <WebEmbed embed={embed} host={host} load openUrl={openUrl} interactive={interactive} className="canvas-web" asCard={() => setOnce(null)} />;
  // A page that could not be read says nothing of frames.
  const refused = page?.frames === false || refusesFrames(url);
  return <PageCard embed={embed} head={page?.head} refused={load && refused} pictures={load} openUrl={openUrl} busy={load && !page && !!host.pageCard}
    // A site that is known to refuse would only show the browser's blank page.
    once={!load}
    show={refused ? undefined : load ? () => update({ framedSites: [...settings.framedSites, site].slice(-SITES) }) : () => setOnce(url)} />;
}

/** A page as a card: its picture if it has one, its title, a sentence and its address. */
function PageCard({ embed, head = {}, pictures, refused, busy, once, openUrl, show }: {
  embed: WebEmbedSpec; head?: PageHead; pictures: boolean; refused: boolean; busy: boolean; once: boolean; openUrl: (url: string) => void; show?: () => void;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const picture = pictures && head.picture !== broken ? head.picture : undefined;
  const address = embed.open.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  const about = head.description ?? (refused ? t("web.refuses", "This site does not let other apps show its pages.") : undefined);
  return <div className={picture ? "canvas-page pictured" : "canvas-page"} data-page-card={embed.host} aria-busy={busy || undefined}>
    {picture && <img className="canvas-page-picture" src={picture} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setBroken(picture)} />}
    <div className="canvas-page-words">
      <b>{head.title ?? embed.host.replace(/^www\./, "")}</b>
      {about && <p>{about}</p>}
      <small title={embed.open}>{address}</small>
    </div>
    <div className="canvas-page-tools">
      <button type="button" className="secondary" onClick={() => openUrl(embed.open)}>{t("web.openInBrowser", "Open in browser")}</button>
      {show && !busy && <button type="button" className="secondary" title={t("web.showHereHint", "Some sites do not allow this; then the card stays empty until you show it as a card again.")}
        onClick={show}>{once ? t("web.load", "Load") : t("web.showHere", "Show the page here")}</button>}
    </div>
  </div>;
}
