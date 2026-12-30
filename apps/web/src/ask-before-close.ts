/**
 * The browser's question before the tab goes, while `unsent` says so.
 *
 * It is asked after every other listener: an editor hands its text to the
 * vault during this very event, and what is on its way from one to the other
 * would be seen by neither. Listeners run in the order they were added, so
 * this one goes to the end whenever another one is.
 */
export function askBeforeClose(unsent: () => boolean, window: EventTarget = globalThis): void {
  const ask = (event: Event) => { if (unsent()) event.preventDefault(); };
  const add = window.addEventListener.bind(window);
  add("beforeunload", ask);
  window.addEventListener = (type: string, ...rest: [EventListenerOrEventListenerObject | null, (boolean | AddEventListenerOptions)?]) => {
    add(type, ...rest);
    if (type !== "beforeunload") return;
    window.removeEventListener(type, ask);
    add(type, ask);
  };
}
