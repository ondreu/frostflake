/**
 * Sanitizer for raw HTML blocks. Like Obsidian, a block of HTML is shown as
 * HTML; unlike a browser, nothing in it may run or load. The allowlist is
 * deliberately small: structure and text formatting only. Scripts, styles,
 * forms, frames, remote sources and every `on*` attribute are removed before
 * the markup reaches the document.
 */

const ALLOW = new Set([
  "p", "div", "span", "br", "hr", "pre", "code", "blockquote",
  "strong", "b", "em", "i", "u", "s", "del", "mark", "small", "sub", "sup",
  "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6",
  "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
  "a",
]);

/** These never contribute safe visible text: drop the element and its content. */
const DROP = new Set([
  "script", "style", "iframe", "object", "embed", "form", "input", "button",
  "select", "textarea", "option", "link", "meta", "base", "template", "svg", "math",
]);

const SAFE_HREF = /^(https?:|mailto:|#)/i;

/** A raw HTML block as markup that is safe to put in the page. */
export function sanitizeHtmlBlock(html: string): string {
  const parsed = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const root = parsed.body.firstElementChild;
  if (!root) return "";
  for (const element of Array.from(root.querySelectorAll("*"))) {
    const tag = element.nodeName.toLowerCase();
    if (DROP.has(tag)) {
      element.remove();
      continue;
    }
    if (!ALLOW.has(tag)) {
      element.replaceWith(...Array.from(element.childNodes));
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value;
      if (name.startsWith("on") || name === "style" || name === "srcdoc"
        || name === "formaction" || name === "xlink:href") {
        element.removeAttribute(attribute.name);
      } else if (name === "href") {
        if (tag === "a" && SAFE_HREF.test(value.trim())) {
          element.setAttribute("rel", "noreferrer noopener");
          element.setAttribute("target", "_blank");
        } else {
          element.removeAttribute(attribute.name);
        }
      } else if (name === "class") {
        if (!/^[a-z0-9 _-]+$/i.test(value)) element.removeAttribute(attribute.name);
      } else if ((name === "colspan" || name === "rowspan") && /^\d{1,3}$/.test(value)) {
        // Table spans are safe numbers.
      } else if (name !== "title" && name !== "aria-label" && name !== "lang") {
        element.removeAttribute(attribute.name);
      }
    }
  }
  return root.innerHTML;
}
