import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";
import { stillness } from "./motion.ts";

const key = (id: string) => `pkm-side-${id}`;
function closedBefore(id: string): boolean {
  try { return localStorage.getItem(key(id)) === "closed"; } catch { return false; }
}

const LIST = ".side-scroll";
/** Says to each heading of the list how many stand over and under it: that is where it stops when its part scrolls away. */
function place(list: Element | null | undefined) {
  const all = Array.from(list?.querySelectorAll<HTMLElement>(".side-section:not([hidden]) > .cap") ?? []);
  all.forEach((heading, index) => {
    heading.style.setProperty("--over", String(index));
    heading.parentElement!.toggleAttribute("data-later", index > 0);
    heading.style.setProperty("--under", String(all.length - 1 - index));
  });
}

/**
 * One part of the sidebar. Its heading folds it to a single row, and it stays so until it is opened again.
 * While the part is scrolled out of sight its heading stays at the edge of the list, and leads back to its start.
 */
export function SideSection({ id, title, hidden, className, children }: {
  id: string; title: string; hidden?: boolean; className?: string; children: ReactNode;
}) {
  const [closed, setClosed] = useState(() => closedBefore(id));
  const heading = useRef<HTMLHeadingElement>(null), start = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = heading.current?.closest(LIST);
    place(list);
    return () => place(list);
  }, [hidden]);
  function toggle() {
    setClosed(!closed);
    try { if (closed) localStorage.removeItem(key(id)); else localStorage.setItem(key(id), "closed"); } catch { /* not kept */ }
  }
  /** How far the list is from showing this part under the headings before it. */
  function away(list: Element): number {
    const over = Number(heading.current!.style.getPropertyValue("--over")) * heading.current!.offsetHeight;
    return start.current!.getBoundingClientRect().bottom - list.getBoundingClientRect().top - over;
  }
  function press() {
    const list = heading.current?.closest(LIST);
    const held = list && Math.abs(heading.current!.getBoundingClientRect().top - start.current!.getBoundingClientRect().bottom) > 2;
    if (!held) { toggle(); return; }
    if (closed) toggle();
    // Once a part that was folded has its rows.
    requestAnimationFrame(() => list.scrollBy({ top: away(list), behavior: stillness() ? "instant" : "smooth" }));
  }
  return <section className={className ? `side-section ${className}` : "side-section"} data-side-section={id} aria-label={title} hidden={hidden}>
    <div ref={start} className="side-start" />
    <h2 ref={heading} className="cap"><button type="button" className="side-section-head" aria-expanded={!closed} onClick={press}>
      <span>{title}</span><Icon name="chevron" /></button></h2>
    {!closed && children}
  </section>;
}
