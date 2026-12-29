/** What a player that does not move is looked at for. */
type Player = Pick<HTMLMediaElement, "paused" | "ended" | "seeking" | "currentTime" | "pause" | "play" | "addEventListener" | "removeEventListener">;

const LOOK = 500;
/** So many looks without a move; a file on this device never needs that long. What `buffered` says is no help: for sound it is often wrong. */
const STILL = 3;
/** So often, until it has played for `WHILE` seconds: a player that WebKit holds for another reason is not fought with. */
const NUDGES = 2, WHILE = 3;

/**
 * WebKitGTK, with a file of a very high bit rate and with any server, sometimes
 * stands still when it plays on after a jump, or a moment later: it says that it plays.
 * Pause and play again gets it going. Returns what ends this.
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
    let [last, still, left, moved] = [player.currentTime, 0, NUDGES, 0];
    timer = setInterval(() => {
      const at = player.currentTime;
      if (player.paused || player.ended) { stop(); return; }
      if (player.seeking || at !== last) {
        // It can also stop a moment after it began. What has played for a while may be helped anew.
        if (!player.seeking && (moved += Math.max(0, at - last)) > WHILE) [left, moved] = [NUDGES, 0];
        [last, still] = [at, 0];
        return;
      }
      if (++still < STILL) return;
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
