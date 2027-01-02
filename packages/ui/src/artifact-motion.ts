import { watchPerson } from "./hearth-rest.ts";

/**
 * Stops what moves in a page (`data-motion`, drawn by artifact-motion.css)
 * while nobody can see it. `data-unseen` halts everything: the page is out of
 * view or the window is hidden. `data-still` halts what goes on and on: nobody
 * touched anything for a minute, or another window is the active one.
 * Attributes and no state: a page is not drawn again for this.
 */
export function followMotion(node: HTMLElement, onSeen?: (seen: boolean) => void): () => void {
  let inView = false, known = false, seen = true;
  const look = () => {
    const now = inView && document.visibilityState !== "hidden";
    node.toggleAttribute("data-unseen", !now);
    if (!known || now === seen) return;
    seen = now;
    onSeen?.(now);
  };
  look();
  const stop = watchPerson(() => node.toggleAttribute("data-still", true), () => node.toggleAttribute("data-still", false));
  const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
    inView = entries[entries.length - 1]!.isIntersecting; known = true;
    look();
  });
  if (observer) observer.observe(node); else { inView = known = true; look(); }
  document.addEventListener("visibilitychange", look);
  return () => {
    stop();
    observer?.disconnect();
    document.removeEventListener("visibilitychange", look);
    node.removeAttribute("data-unseen");
    node.removeAttribute("data-still");
  };
}
