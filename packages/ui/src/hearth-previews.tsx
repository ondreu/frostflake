import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import "./artifact-motion.css";
import { followMotion } from "./artifact-motion.ts";

/**
 * Small pictures of the showcase cards for the library. They are drawn here
 * and run none of a card's code; they move with the same movements the app
 * runs for the cards, and stop with them.
 */
const moves = (motion: string, time: number, delay = 0, more: Record<string, string> = {}) =>
  ({ "data-moves": motion, style: { "--motion-time": `${time}s`, "--motion-delay": `${-delay}s`, ...more } as CSSProperties });
const arms = (path: string) => [0, 60, 120, 180, 240, 300].map((turn) => <path key={turn} d={path} transform={`rotate(${turn})`} />);
const Snow = ({ count = 7 }: { count?: number }) => <>{Array.from({ length: count }, (_, at) => {
  const { style, ...motion } = moves("fall", 8 + at % 4 * 2, at * 2.3, { "--motion-y": "44px" });
  return <i key={at} {...motion} style={{ ...style, left: `${(at * 37 + 9) % 96}%`, top: `${20 + at * 23 % 60}%` }} />;
})}</>;

const SHOWN: Record<string, () => ReactNode> = {
  snowflake: () => <><Snow /><svg viewBox="-100 -100 200 200" {...moves("turn", 90)}><g className="lines">
    {arms("M0 0V-92M-14-58L0-44L14-58M0-16L13.9-8")}</g><g className="lines earned">{arms("M-11-82L0-71L11-82M-9-34L0-25L9-34")}</g><g className="plates">{arms("M0 0L-7-14L0-32L7-14Z")}</g></svg></>,
  valley: () => <><Snow count={9} /><svg viewBox="0 0 240 104" preserveAspectRatio="xMidYMax slice">
    <circle cx="128" cy="13" r="8" className="moon" /><path className="far" d="M10 104C24 60 44 30 72 44S132 36 166 26S220 60 232 104Z" /><path className="near" d="M0 104C4 82 50 76 90 80S200 70 222 82S238 96 240 104Z" />
    {[[62, 88], [116, 80], [172, 87]].map(([x, y]) => <g key={x} transform={`translate(${x} ${y})`}><path className="wall" d="M-13 0V-15H13V0Z" /><path className="roof" d="M-17-14L0-28L17-14Z" /><path className="window" d="M-4-11H4V-4H-4Z" /></g>)}
    {[[30, 92], [90, 90], [144, 92], [208, 92]].map(([x, y]) => <path key={x} className="tree" d={`M${x! - 9} ${y}L${x} ${y! - 26}L${x! + 9} ${y}Z`} />)}</svg></>,
  constellation: () => <><svg viewBox="0 0 240 104" preserveAspectRatio="none"><path className="links" d="M34 66L72 30L112 52L160 26L204 58L150 82L112 52M72 30L88 84L150 82" /></svg>
    {[[14, 63, 5], [30, 29, 7], [46.7, 50, 10], [66.7, 25, 6], [85, 56, 7], [62.5, 79, 8], [36.7, 81, 5]].map(([left, top, size], at) => {
      const { style, ...motion } = moves("twinkle", 4 + at % 3, at);
      return <b key={at} {...motion} style={{ ...style, left: `${left}%`, top: `${top}%`, width: size, height: size }} />;
    })}</>,
  "snow-globe": () => <><svg viewBox="-60 -8 120 122"><path className="base" d="M-36 82L-42 106Q0 114 42 106L36 82Z" /><circle className="glass" cy="50" r="48" />
    <path className="tree" d="M-34 70L-24 42L-14 70ZM18 70L27 46L36 70Z" /><path className="wall" d="M-10 54H11V70H-10Z" /><path className="roof" d="M-15 55L.5 40L16 55Z" /><path className="window" d="M-3 59H4V65H-3Z" />
    <path className="ground" d="M-42 73Q-20 64 4 70T42 73A48 48 0 0 1-42 73Z" /><path className="shine" d="M-36 36Q-30 18-13 11" /></svg><div className="inside"><Snow count={6} /></div></>,
  breathe: () => <div className="flower" {...moves("turn", 90)}>{[0, 60, 120, 180, 240, 300].map((turn) => <span key={turn} style={{ transform: `rotate(${turn}deg)` }} />)}
    {[30, 90, 150, 210, 270, 330].map((turn) => <span key={turn} className="small" style={{ transform: `rotate(${turn}deg)` }} />)}</div>,
};

export default function HearthPreview({ id }: { id: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current ? followMotion(box.current) : undefined, []);
  return <div ref={box} className="hearth-preview" data-preview={id}>{SHOWN[id]?.()}</div>;
}
