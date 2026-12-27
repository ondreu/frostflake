// A plain .html file of the vault, as a page that can do nothing.
//
// The frame it is shown in has `sandbox=""`: no scripts, no forms, no popups,
// no storage and no way to the app. Its own Content Security Policy loads
// nothing from anywhere. What is left is taken out here: a frame may always
// lead itself to another address, so links and refreshes to one would tell
// that site who reads the page.

const POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";
/** Nothing of these is shown in such a frame, or it leads elsewhere. */
const TAKEN_OUT = "script, base, link, meta[http-equiv], iframe, frame, frameset, object, embed, portal, template, noembed";

/** The document for the frame. In-page links still work; all others are words. */
export function htmlPageDocument(source: string): string {
  const page = new DOMParser().parseFromString(source, "text/html");
  for (const part of Array.from(page.querySelectorAll(TAKEN_OUT))) part.remove();
  for (const part of Array.from(page.querySelectorAll("*"))) {
    for (const { name, value } of Array.from(part.attributes)) {
      const plain = name.toLowerCase();
      if (/(^|:)href$/.test(plain)) {
        const own = /^\s*#(.*)$/s.exec(value);
        // The frame's address is about:srcdoc; "#part" alone would be a part of the app's own page.
        if (own && part.localName === "a" && plain === "href") part.setAttribute(name, `about:srcdoc#${own[1].trim()}`);
        // <use href="#part"> draws a part of the same page.
        else if (!own) part.removeAttribute(name);
      } else if (["ping", "target", "action", "formaction", "srcdoc", "autofocus"].includes(plain) || plain.startsWith("on")
        // An animation can give a link an address.
        || (plain === "attributename" && /href/i.test(value))) part.removeAttribute(name);
    }
  }
  const policy = page.createElement("meta");
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  policy.setAttribute("content", POLICY);
  page.head.prepend(policy);
  return `${page.doctype ? "<!doctype html>" : ""}${page.documentElement.outerHTML}`;
}
