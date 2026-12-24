import { useState, type ReactNode } from "react";
import { Icon } from "./icons";

const key = (id: string) => `pkm-side-${id}`;
function closedBefore(id: string): boolean {
  try { return localStorage.getItem(key(id)) === "closed"; } catch { return false; }
}

/** One part of the sidebar. Its heading folds it to a single row, and it stays so until it is opened again. */
export function SideSection({ id, title, hidden, className, children }: {
  id: string; title: string; hidden?: boolean; className?: string; children: ReactNode;
}) {
  const [closed, setClosed] = useState(() => closedBefore(id));
  function toggle() {
    setClosed(!closed);
    try { if (closed) localStorage.removeItem(key(id)); else localStorage.setItem(key(id), "closed"); } catch { /* not kept */ }
  }
  return <section className={className ? `side-section ${className}` : "side-section"} data-side-section={id} aria-label={title} hidden={hidden}>
    <h2 className="cap"><button type="button" className="side-section-head" aria-expanded={!closed} onClick={toggle}>
      <span>{title}</span><Icon name="chevron" /></button></h2>
    {!closed && children}
  </section>;
}
