// Records how evenly the app moves on this computer (Settings, About): while
// it runs, the person uses the app, and gets a file of times at the end. It is
// loaded only when it is asked for, and stands outside of React, so that it
// stays while the page under it changes and costs the movements nothing.
import { t } from "./i18n.ts";
import { HOLD } from "./motion.ts";
import { movementHost } from "./movement-host.ts";
import { kindOf, reportText, type Recording } from "./movement-report.ts";

const LONGEST = 30;
const TICK = 10;
const BUSY = 50;
let running = false;

/** The graphics the browser draws with, as it calls them. */
function renderer(): string {
  const gl = document.createElement("canvas").getContext("webgl");
  if (!gl) return "no WebGL";
  const more = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return name;
}

function about(version: string): [string, string][] {
  return [
    ["Version", version || "unknown"],
    ["Browser", navigator.userAgent],
    ["Renderer, as the browser tells it", renderer()],
    ["Window", `${innerWidth} x ${innerHeight}, scale ${devicePixelRatio}`],
    ["Screen", `${screen.width} x ${screen.height}`],
    ["Processor threads", String(navigator.hardwareConcurrency ?? "unknown")],
    ["Reduced motion", matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "reduce" ? "yes" : "no"],
    ["Elements on the page", String(document.getElementsByTagName("*").length)],
  ];
}

/** A browser puts it with its downloads. */
function download(name: string, text: string): void {
  const link = document.createElement("a"), url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Starts a recording; it ends by its button or after half a minute. */
export async function recordMovements(version: string): Promise<void> {
  if (running) return;
  running = true;
  const host = movementHost();
  const recording: Recording = { seconds: 0, frames: [], moving: [], acts: [], busy: [], about: about(version) };
  const { frames, moving, acts, busy } = recording;
  const start = performance.now();

  const bar = document.createElement("div");
  bar.className = "movement-bar";
  bar.setAttribute("role", "status");
  // Over an open dialog as well, and never a part of what is recorded.
  bar.popover = "manual";
  const words = document.createElement("span"), stop = document.createElement("button");
  stop.type = "button";
  stop.className = "primary";
  stop.textContent = t("movement.stop", "Stop");
  bar.append(words, stop);
  // A modal dialog lets nothing outside of it be pressed, and takes the bar along when it goes.
  const settle = () => {
    const home = [...document.querySelectorAll("dialog:modal")].at(-1) ?? document.body;
    if (bar.parentNode === home) return;
    const focused = bar.contains(document.activeElement);
    home.append(bar);
    bar.showPopover();
    if (focused) stop.focus();
  };
  settle();
  const settling = window.setInterval(settle, 250);

  // A thing on its way: by a style sheet, by the page, or because it is scrolled.
  let frame = requestAnimationFrame(function look() {
    const now = performance.now();
    frames.push(now);
    for (const animation of document.getAnimations()) {
      const effect = animation.effect, on = effect instanceof KeyframeEffect ? effect.target : null;
      // What never ends (the caret, the embers) is no movement, nor is a colour that fades under the pointer.
      if (!on || bar.contains(on) || animation.playState !== "running" || animation.timeline !== document.timeline || effect!.getTiming().iterations === Infinity) continue;
      // It stands at its start until its first picture is out.
      const time = Number(animation.currentTime), duration = Number(effect!.getTiming().duration);
      if (duration > HOLD && time < HOLD) continue;
      if ("transitionProperty" in animation && !/^(transform|translate|scale|rotate|opacity)$/.test(String(animation.transitionProperty))) continue;
      moving.push({ at: now, kind: kindOf(document.querySelector(".app[data-moving]") ?? on), until: now + Math.max(0, Number(effect!.getComputedTiming().endTime) - time) || now });
    }
    frame = requestAnimationFrame(look);
  });
  const scrolled = ({ target }: Event) => { moving.push({ at: performance.now(), kind: `scrolling: ${target instanceof Element ? kindOf(target) : "page"}` }); };
  // Followed by hand: a panel's edge, a card, the board.
  const dragged = ({ buttons, target }: PointerEvent) => { if (buttons && target instanceof Element && !bar.contains(target)) moving.push({ at: performance.now(), kind: `dragging: ${kindOf(target)}` }); };
  const acted = (event: Event) => { if (!bar.contains(event.target as Node)) acts.push(performance.now()); };
  let last = start;
  const ticking = window.setInterval(() => {
    const now = performance.now();
    if (now - last - TICK > BUSY) busy.push({ at: last, ms: now - last });
    last = now;
  }, TICK);
  document.addEventListener("scroll", scrolled, { capture: true, passive: true });
  document.addEventListener("pointermove", dragged, { capture: true, passive: true });
  const kinds = ["pointerdown", "keydown", "wheel"] as const;
  for (const kind of kinds) document.addEventListener(kind, acted, { capture: true, passive: true });
  await host?.start?.().catch(() => {});

  const left = () => {
    const seconds = Math.max(0, Math.ceil(LONGEST - (performance.now() - start) / 1000));
    words.textContent = t("movement.recording", "Recording. Use the app as you always do. {seconds} s left.", { seconds });
    return seconds;
  };
  left();
  await new Promise<void>((done) => {
    const counting = window.setInterval(() => { if (!left()) over(); }, 1000);
    const over = () => { window.clearInterval(counting); done(); };
    stop.onclick = over;
  });

  cancelAnimationFrame(frame);
  window.clearInterval(ticking);
  document.removeEventListener("scroll", scrolled, { capture: true });
  document.removeEventListener("pointermove", dragged, { capture: true });
  for (const kind of kinds) document.removeEventListener(kind, acted, { capture: true });
  recording.seconds = (performance.now() - start) / 1000;
  const seen = await host?.stop?.().catch(() => null);
  if (seen) {
    if (seen.pictures.length) recording.pictures = seen.pictures.map((at) => at - performance.timeOrigin);
    recording.about.push(...seen.about);
  }
  const text = reportText(recording), name = "frostflake-movements.txt";

  words.textContent = t("movement.done", "The recording is ready. It holds times only: no text, names or paths.");
  const close = document.createElement("button");
  close.type = "button";
  close.className = "secondary";
  close.textContent = t("movement.close", "Close");
  close.onclick = () => { window.clearInterval(settling); bar.remove(); running = false; };
  stop.textContent = t("movement.save", "Save the file");
  stop.onclick = async () => {
    try {
      const saved = host ? await host.save(name, new TextEncoder().encode(text)) : download(name, text);
      if (saved !== false) close.click();
    } catch { words.textContent = t("movement.notSaved", "The file could not be saved. Choose another name or folder, then try again."); }
  };
  bar.append(close);
  stop.focus();
}
