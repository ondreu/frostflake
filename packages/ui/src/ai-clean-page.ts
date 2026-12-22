// The text of a web page without its menus and ads (Defuddle, MIT), as light
// Markdown. The page is only parsed: a DOMParser document runs no script and
// loads nothing.
import Defuddle from "defuddle";

const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "TEMPLATE", "IFRAME", "FORM", "BUTTON"]);

export function markdownOf(root: Node): string {
  const walk = (node: Node): string => {
    if (node.nodeType === 3) return (node.textContent ?? "").replace(/\s+/g, " ");
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return "";
    const element = node as Element;
    const name = element.tagName?.toUpperCase() ?? "";
    if (SKIP.has(name)) return "";
    if (name === "PRE") return `\n\n\`\`\`\n${element.textContent ?? ""}\n\`\`\`\n\n`;
    const inner = Array.from(node.childNodes).map(walk).join("");
    if (/^H[1-6]$/.test(name)) return `\n\n${"#".repeat(Number(name[1]))} ${inner.trim()}\n\n`;
    if (name === "BR") return "\n";
    if (name === "LI") return `\n- ${inner.trim()}`;
    if (name === "TD" || name === "TH") return `${inner.trim()} | `;
    if (["P", "DIV", "SECTION", "ARTICLE", "UL", "OL", "TABLE", "BLOCKQUOTE", "FIGURE", "MAIN"].includes(name)) return `\n\n${inner.trim()}\n\n`;
    if (name === "TR") return `\n${inner.trim()}`;
    return inner;
  };
  return walk(root).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function cleanPage(html: string, url: string): { title: string; text: string } {
  const page = new DOMParser().parseFromString(html, "text/html");
  const title = page.title.trim();
  try {
    const clean = new Defuddle(page, { url }).parse();
    const text = markdownOf(new DOMParser().parseFromString(clean.content, "text/html").body);
    if (text) return { title: clean.title || title, text };
  } catch { /* an unusual page: its whole text is still better than nothing */ }
  return { title, text: markdownOf(new DOMParser().parseFromString(html, "text/html").body) };
}
