// The welcome screen's winter: one landscape and the covers of the notebooks,
// small views of the same place. Drawn in theme colours (welcome.css), so both
// themes come from one drawing. Decoration only: hidden from a screen reader.
import { useEffect, useRef, useState, type CSSProperties } from "react";

const tree = (x: number, y: number, size: number) =>
  <path key={x} transform={`translate(${x} ${y}) scale(${size})`} d="M0-92L15-58H8L22-28H12L28 4H-28L-12-28H-22L-8-58H-15Z" />;

type Point = [x: number, y: number];
/** A line down a mountain, and the number of its last point that lies in snow. */
type Line = [points: Point[], snow: number];
type Peak = { box: [x: number, width: number, height: number]; planes: [tone: string, d: string][] };

const apart = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];

/** A mountain, drawn as lines from the summit to the foot, from the left skyline over
 *  its ridges and gullies to the right one. Flat planes lie between two lines. `light`
 *  has, for each such strip, the tones from the top down in snow and in rock: 0 is
 *  turned to the light, which comes from the moon's side, the highest away from it. */
function peak(lines: Line[], light: [snow: string, rock: string][]): Peak {
  const tones = new Map<string, string>();
  light.forEach(([snowy, rocky], strip) => {
    const [left, leftSnow] = lines[strip], [right, rightSnow] = lines[strip + 1];
    let i = 0, j = 0, count = 0;
    while (i < left.length - 1 || j < right.length - 1) {
      const onLeft = j === right.length - 1 || (i < left.length - 1 && apart(left[i + 1], right[j]) <= apart(left[i], right[j + 1]));
      const corners: Point[] = onLeft ? [left[i], left[i + 1], right[j]] : [left[i], right[j + 1], right[j]];
      if (onLeft) i++; else j++;
      // Where two lines still run together there is nothing between them.
      if (corners.some((corner, at) => same(corner, corners[(at + 1) % 3]))) continue;
      const snowed = i <= leftSnow && j <= rightSnow, row = snowed ? snowy : rocky;
      const tone = (snowed ? "s" : "r") + row[Math.min(count++, row.length - 1)];
      tones.set(tone, `${tones.get(tone) ?? ""}M${corners.map((corner) => corner.join(" ")).join("L")}Z`);
    }
  });
  const [first] = lines[0], [last] = lines[lines.length - 1], start = first[first.length - 1], end = last[last.length - 1];
  return { box: [start[0], end[0] - start[0], end[1]], planes: [...tones] };
}

const HIGH = peak([
  [[[300, 0], [278, 30], [252, 50], [222, 92], [186, 122], [156, 132], [118, 168], [66, 204], [8, 252], [-46, 300]], 6],
  [[[300, 0], [278, 30], [252, 50], [222, 92], [186, 122], [194, 152], [172, 196], [180, 250], [150, 300]], 5],
  [[[300, 0], [276, 72], [262, 122], [240, 166], [248, 214], [228, 250], [232, 300]], 4],
  [[[300, 0], [308, 40], [292, 86], [318, 134], [302, 172], [330, 226], [318, 300]], 3],
  [[[300, 0], [338, 84], [360, 138], [366, 186], [392, 226], [398, 262], [410, 300]], 4],
  [[[300, 0], [318, 26], [346, 46], [372, 84], [408, 108], [438, 114], [430, 150], [454, 196], [446, 248], [478, 300]], 6],
  [[[300, 0], [318, 26], [346, 46], [372, 84], [408, 108], [438, 114], [482, 160], [524, 184], [582, 240], [650, 300]], 7],
], [["3343", "3323"], ["23322323", "2212"], ["4434343", "3233"], ["0010010", "1010"], ["23223232", "2322"], ["01001", "0101"]]);

const BROAD = peak([
  [[[200, 0], [176, 22], [150, 30], [118, 62], [84, 80], [40, 122], [-20, 160], [-60, 190]], 4],
  [[[200, 0], [184, 46], [158, 84], [166, 126], [136, 190]], 2],
  [[[200, 0], [208, 34], [196, 70], [222, 106], [212, 146], [236, 190]], 3],
  [[[200, 0], [238, 60], [262, 104], [280, 148], [300, 190]], 2],
  [[[200, 0], [222, 20], [256, 34], [284, 64], [276, 104], [306, 140], [312, 190]], 4],
  [[[200, 0], [222, 20], [256, 34], [284, 64], [322, 84], [362, 128], [420, 160], [460, 190]], 4],
], [["2323", "323"], ["4343", "332"], ["0100", "101"], ["2322", "232"], ["0010", "011"]]);

const SLIM = peak([
  [[[130, 0], [112, 26], [90, 38], [62, 78], [24, 108], [-30, 150]], 3],
  [[[130, 0], [122, 44], [100, 88], [110, 150]], 2],
  [[[130, 0], [138, 36], [126, 74], [150, 112], [144, 150]], 2],
  [[[130, 0], [150, 24], [176, 44], [204, 86], [246, 110], [300, 150]], 3],
], [["334", "332"], ["323", "233"], ["0010", "101"]]);

/** Its place and height come from welcome.css, for each shape of the landscape. */
const Mountain = ({ of: { box: [x, width, height], planes }, name }: { of: Peak; name: string }) =>
  <svg className={`land-peak land-${name}`} viewBox={`${x} 0 ${width} ${height}`}>
    {planes.map(([tone, d]) => <path key={tone} className={tone} d={d} />)}
  </svg>;

const pine = (x: number, y: number, size: number) => <g key={x} transform={`translate(${x} ${y}) scale(${size})`}>
  <path className="t1" d="M0-100L-13-66L-7-68L-20-34L-10-37L-27 0L0 3Z" />
  <path className="t0" d="M0-100L13-66L7-68L20-34L10-37L27 0L0 3Z" />
</g>;

/** True once the screen itself has been drawn, so nobody waits for the landscape. */
function useAfterFirstFrame() {
  const [after, setAfter] = useState(false);
  useEffect(() => {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setAfter(true)); });
    return () => cancelAnimationFrame(frame);
  }, []);
  return after;
}

/** Three ranges, each in its own mist, behind two folds of snow. */
export function WelcomeScene() {
  const drawn = useAfterFirstFrame();
  return <div className="welcome-scene" aria-hidden="true">
    <i className="welcome-moon" />
    {drawn && <div className="welcome-land">
      <div className="land-range land-far"><Mountain of={BROAD} name="far-1" /><Mountain of={SLIM} name="far-2" /><Mountain of={SLIM} name="far-3" /></div>
      <div className="land-range land-mid"><Mountain of={BROAD} name="mid-1" /><Mountain of={SLIM} name="mid-2" /></div>
      <div className="land-range"><Mountain of={HIGH} name="high" /></div>
      <svg className="land-ground" viewBox="0 0 100 24" preserveAspectRatio="none">
        <path className="f1" d="M0 4L16 .5L34 6L52 9L74 4.5L90 2L100 5V24H0Z" />
        <path className="f0" d="M16 .5L34 6L52 9L30 16ZM90 2L100 5V16L95 14ZM0 13L12 11.5L30 15.5L55 17L80 12.5L100 15V24H0Z" />
        <path className="f1" d="M80 12.5L55 17L68 21Z" />
        <path className="f2" d="M12 11.5L0 13V21Z" />
      </svg>
      <svg className="land-pines land-pines-1" viewBox="0 0 150 120">{[pine(30, 110, .74), pine(72, 115, 1), pine(118, 113, .61)]}</svg>
      <svg className="land-pines land-pines-2" viewBox="0 0 110 120">{[pine(30, 110, .75), pine(72, 115, 1)]}</svg>
    </div>}
  </div>;
}

/** Every third flake is far, every third near. A negative delay puts each somewhere on its way from the start. */
const flakes = Array.from({ length: 42 }, (_, index) => {
  const depth = index % 3, spread = (index * 7 % 10) / 10;
  return {
    left: `${(index * 37 + 13) % 104 - 2}%`,
    "--fall": `${[46, 34, 25][depth] + spread * 9}s`, "--at": (index * 61 + 17) % 97 / 97,
    "--drift": `${[14, 26, 40][depth] * (index % 5 ? 1 : -.6) + spread * 12}px`, "--seen": [.4, .6, .8][depth] + spread * .15,
  } as CSSProperties;
});

/** WebKitGTK, the engine of the Linux app, draws the whole window again for every
 *  step of an animation, as often as the screen can. Snow this slow needs far fewer. */
const drawsAll = () => /Linux.*AppleWebKit/.test(navigator.userAgent) && !/Chrome|Android/.test(navigator.userAgent);
const STEPS_PER_SECOND = 20;

/** Snow that falls over the landscape, and rests while nobody can see the window. */
export function WelcomeSnow() {
  const snow = useRef<HTMLDivElement>(null), drawn = useAfterFirstFrame();
  useEffect(() => {
    let clock: ReturnType<typeof setInterval> | undefined, last = 0;
    const step = () => {
      const now = performance.now(), passed = now - last;
      last = now;
      for (const fall of snow.current?.getAnimations({ subtree: true }) ?? []) {
        if (fall.playState === "running") fall.pause();
        fall.currentTime = Number(fall.currentTime) + passed;
      }
    };
    const look = () => {
      snow.current?.toggleAttribute("data-resting", document.hidden);
      clearInterval(clock);
      if (document.hidden || !drawsAll()) return;
      last = performance.now();
      clock = setInterval(step, 1000 / STEPS_PER_SECOND);
    };
    look();
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(clock); document.removeEventListener("visibilitychange", look); };
  }, []);
  return <div className="welcome-snow" aria-hidden="true" ref={snow}>{drawn && flakes.map((style, index) => <i key={index} style={style} />)}</div>;
}

const snow = "var(--cover-snow)";
const COVERS = [
  { sky: "var(--color-accent)", land: <>
    <circle cx="146" cy="58" r="17" fill="var(--color-frost)" />
    <path d="M0 196L92 96L200 206V212H0Z" fill="var(--color-frost)" />
    <path d="M92 96L200 206V230L108 160Z" fill="var(--color-accent-strong)" opacity=".55" />
    <path d="M0 214C70 192 130 226 200 206V260H0Z" fill={snow} />
  </> },
  { sky: "var(--color-slate-soft)", land: <>
    <path d="M0 170C60 130 120 150 200 120V212H0Z" fill="var(--color-surface-4)" />
    <path d="M0 206C70 180 130 206 200 186V260H0Z" fill={snow} />
    <g fill="var(--color-accent-strong)">{[tree(118, 204, 1.05), tree(152, 204, .7)]}</g>
  </> },
  { sky: "var(--color-accent-strong)", land: <>
    <path d="M0 190L60 118L104 162L150 104L200 160V212H0Z" fill="var(--color-accent)" opacity=".75" />
    <path d="M0 214C80 196 120 220 200 204V260H0Z" fill={snow} />
  </> },
  { sky: "var(--color-frost)", land: <>
    <circle cx="100" cy="112" r="30" fill="var(--color-accent)" />
    <path d="M0 150C60 136 140 160 200 146V212H0Z" fill="var(--color-accent-strong)" opacity=".5" />
    <path d="M0 200C80 178 140 214 200 196V260H0Z" fill={snow} />
  </> },
];

/** The cover a notebook always has, whatever else is in the list. */
export function coverOf(id: string): { view: number; mirrored: boolean } {
  let sum = 0;
  for (const letter of id) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
  return { view: sum % COVERS.length, mirrored: (sum >>> 8) % 2 === 1 };
}

/** The covers of the three ways to begin; Snowbox keeps its own once it is made. */
export const OBJECTS_COVER = 0, OWN_WAY_COVER = 1, SNOWBOX_COVER = 3;

export function Cover({ view, mirrored = false }: { view: number; mirrored?: boolean }) {
  const { sky, land } = COVERS[view];
  return <span className="welcome-cover" aria-hidden="true">
    <svg viewBox="0 0 200 260" preserveAspectRatio="xMidYMax slice">
      <g transform={mirrored ? "matrix(-1 0 0 1 200 0)" : undefined}><path d="M-20-60H220V208H-20Z" fill={sky} />{land}</g>
    </svg>
  </span>;
}
