/** What a player that does not move is looked at for. */
type Player = Pick<HTMLMediaElement, "paused" | "ended" | "seeking" | "currentTime" | "buffered" | "pause" | "play" | "addEventListener" | "removeEventListener">;

const LOOK = 500;
/** So often for each start: a player that WebKit holds for another reason is not fought with. */
const NUDGES = 2;

/**
 * WebKitGTK, with a file of a very high bit rate and with any server, sometimes
 * stands still when it plays on after a jump: it says that it plays and holds
 * the next seconds. Pause and play again gets it going. Returns what ends this.
 */
export function unstick(player: Player): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => { clearInterval(timer); timer = undefined; };
  let nudged = false;
  const start = () => {
    // Our own play is no new start.
    if (nudged) { nudged = false; return; }
    stop();
    if (player.paused) return;
    let [last, still, left] = [player.currentTime, 0, NUDGES];
    timer = setInterval(() => {
      const at = player.currentTime;
      if (player.paused || player.ended) { stop(); return; }
      if (player.seeking || at !== last) {
        // It plays: only a start needs looking after.
        if (!player.seeking && at - last > LOOK / 4000) stop();
        [last, still] = [at, 0];
        return;
      }
      const held = Array.from({ length: player.buffered.length }, (_, i) => i).some((i) => player.buffered.start(i) <= at && player.buffered.end(i) > at + 0.5);
      if (!held || ++still < 2) return;
      if (!left--) { stop(); return; }
      still = 0;
      nudged = true;
      player.pause();
      void player.play().catch(() => { nudged = false; });
    }, LOOK);
  };
  player.addEventListener("play", start);
  player.addEventListener("seeked", start);
  return () => { stop(); player.removeEventListener("play", start); player.removeEventListener("seeked", start); };
}
