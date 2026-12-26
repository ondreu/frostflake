import { useEffect, useState } from "react";
import type { NoteHost } from "./host";
import { t } from "./i18n";
import { pageHead, type PageHead } from "./page-head";
import { useSettings } from "./settings";
import { embedForUrl, isEmbedAddress, refusesFrames, type WebEmbedSpec } from "./web-embed-url";
import { WebEmbed } from "./web-embed";

// A link card on a canvas shows the page itself, in a frame. Only a site known
// to refuse frames is a card instead, with its title, address and picture, and
// says why: one the app knows by name, one whose headers say so where the app
// can read them, or one the user has set to a card, because a browser never
// says that a site refused: its frame is just blank. That choice is remembered.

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
  const site = embed && new URL(embed.open).host;
  // A video, a post or an address made for a frame.
  const made = !!embed && (embed.provider !== "page" || isEmbedAddress(url));
  const chosen = !!site && !made && settings.cardSites.includes(site);
  const known = !!embed && !made && refusesFrames(url);
  // Where the setting is off, nothing is read from the internet until the user says so.
  const page = usePage(host, url, load && !!embed && !made && !!host.pageCard);
  const openUrl = (address: string) => void host.openUrl(address);
  if (!embed || !site) return <a className="canvas-link" href={url} target="_blank" rel="noopener noreferrer"
    onClick={(event) => { event.preventDefault(); openUrl(url); }}>{url}</a>;
  const refused = known || page?.frames === false;
  // Until the site has answered, a frame could turn out to be the browser's blank page.
  const asking = load && !made && !page && !!host.pageCard;
  if (refused || chosen || asking) {
    return <PageCard embed={embed} head={page?.head} pictures={load} openUrl={openUrl} busy={asking} why={refused ? "refused" : chosen ? "chosen" : undefined}
      show={chosen && !refused ? () => update({ cardSites: settings.cardSites.filter((item) => item !== site) }) : undefined} />;
  }
  return <WebEmbed embed={embed} host={host} load={load} openUrl={openUrl} interactive={interactive} className="canvas-web"
    asCard={made ? undefined : () => update({ cardSites: [...settings.cardSites, site].slice(-SITES) })} />;
}

/** A page as a card: its picture if it has one, its title, a sentence, its address, and why it is not the page itself. */
function PageCard({ embed, head = {}, pictures, busy, why, openUrl, show }: {
  embed: WebEmbedSpec; head?: PageHead; pictures: boolean; busy: boolean; why?: "refused" | "chosen"; openUrl: (url: string) => void; show?: () => void;
}) {
  const [broken, setBroken] = useState<string | null>(null);
  const picture = pictures && head.picture !== broken ? head.picture : undefined;
  const address = embed.open.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  return <div className={picture ? "canvas-page pictured" : "canvas-page"} data-page-card={embed.host} aria-busy={busy || undefined}>
    {picture && <img className="canvas-page-picture" src={picture} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setBroken(picture)} />}
    <div className="canvas-page-words">
      <b>{head.title ?? embed.host.replace(/^www\./, "")}</b>
      {head.description && <p>{head.description}</p>}
      <small title={embed.open}>{address}</small>
    </div>
    {why && <p className="canvas-page-why">{why === "refused" ? t("web.refuses", "This site does not let other apps show its pages.")
      : t("web.chosenCard", "You chose a card for this site.")}</p>}
    <div className="canvas-page-tools">
      <button type="button" className="secondary" onClick={() => openUrl(embed.open)}>{t("web.openInBrowser", "Open in browser")}</button>
      {show && <button type="button" className="secondary" onClick={show}>{t("web.showHere", "Show the page here")}</button>}
    </div>
  </div>;
}
