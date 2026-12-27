// The welcome screen's winter: one landscape and the covers of the notebooks,
// small views of the same place. Drawn in theme colours (welcome.css), so both
// themes come from one drawing. Decoration only: hidden from a screen reader.
import type { CSSProperties } from "react";

const tree = (x: number, y: number, size: number) =>
  <path key={x} transform={`translate(${x} ${y}) scale(${size})`} d="M0-92L15-58H8L22-28H12L28 4H-28L-12-28H-22L-8-58H-15Z" />;

/** The mountains beside the notebooks. Their snow has the colour of the page, so the two flow together. */
function WideLand() {
  return <svg className="welcome-land welcome-land-wide" viewBox="40 550 600 350" preserveAspectRatio="none" aria-hidden="true">
    <path d="M40 742L150 640L214 690L330 566L452 700L520 640L640 736V790H40Z" fill="var(--land-far)" />
    <path d="M330 566L452 700L430 800L352 672ZM150 640L214 690L206 770L164 706ZM520 640L640 736V800L548 710Z" fill="var(--land-shade)" />
    <path d="M40 770C190 716 300 742 420 756S580 742 640 728V850H40Z" fill="var(--land-mid)" />
    <path d="M40 780C52 791 68 796 90 800C250 832 420 786 640 806V900H40Z" fill="var(--land-snow)" />
    <g className="welcome-trees" fill="var(--land-tree)">{[tree(478, 806, .62), tree(516, 810, .86), tree(556, 808, .55)]}</g>
  </svg>;
}

/** The strip above the notebooks on a phone. */
function NarrowLand() {
  return <svg className="welcome-land welcome-land-narrow" viewBox="0 50 390 128" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 126L64 88L108 112L196 62L274 118L318 92L390 128V150H0Z" fill="var(--land-far)" />
    <path d="M196 62L274 118L262 150L210 104ZM64 88L108 112L100 140L72 110ZM318 92L390 128V150L334 118Z" fill="var(--land-shade)" />
    <path d="M0 138C90 112 180 126 250 132S350 126 390 118V153L0 150Z" fill="var(--land-mid)" />
    <path d="M0 144C110 164 240 136 390 152V178H0Z" fill="var(--land-snow)" />
    <g fill="var(--land-tree)">{[tree(300, 151, .27), tree(317, 152, .38), tree(335, 151, .25)]}</g>
  </svg>;
}

export function WelcomeScene() {
  return <div className="welcome-scene" aria-hidden="true"><i className="welcome-moon" /><WideLand /><NarrowLand /></div>;
}

const flakes = Array.from({ length: 48 }, (_, index) => ({
  left: `${(index * 37 + 13) % 100}%`, top: `${(index * 61 + 17) % 100}%`,
  animationDelay: `${-(index * 17 % 36)}s`, animationDuration: `${21 + index * 13 % 18}s`,
  opacity: 0.045 + (index * 7 % 10) / 100,
} satisfies CSSProperties));

/** Snow that falls over the landscape. */
export function WelcomeSnow() {
  return <div className="welcome-snow" aria-hidden="true">{flakes.map((style, index) => <i key={index} style={style} />)}</div>;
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
