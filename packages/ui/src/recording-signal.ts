/** A recording was left on this device: it is offered. */
export const LEFT_EVENT = "frostflake:recording-left";

const listeners = new Set<() => void>();
let goes = false;

/** Whether there is a recording, for what must not load the recorder to know. */
export const recordingSignal = {
  subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  read: () => goes,
  tell(now: boolean) {
    if (now === goes) return;
    goes = now;
    for (const listener of listeners) listener();
  },
};
