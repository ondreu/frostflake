import type { CSSProperties } from "react";

/** A quiet snowfall: decorative only, never intercepts pointer input. */
export function Snowfall({ count = 48 }: { count?: number }) {
  return <div className="graph-snow" aria-hidden="true">
    {Array.from({ length: count }, (_, index) => {
      const size = 2 + (index * 7) % 5;
      return <span key={index} className="snow-particle" style={{
        left: `${(index * 37.13) % 100}%`,
        width: size, height: size,
        "--duration": `${18 + (index * 7) % 24}s`,
        "--delay": `-${(index * 13) % 36}s`,
        "--opacity": 0.08 + (index % 7) * 0.018,
        "--static-y": `${(index * 17) % 100}%`,
      } as CSSProperties} />;
    })}
  </div>;
}
