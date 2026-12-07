// The Nia-Orb: Niara's AI-agent mascot, marking transactions an agent executed. A sphere with a
// continent silhouette, a tilted orbit ring that crosses it, and two crescent-shaped eyes.
//
// PLACEHOLDER: a simplified monochrome drawing until the designer delivers the final vector. It is
// kept in this one component so the swap is one file: keep the props (`className`, `title`), the
// 24x24 viewBox and `currentColor`. Same stroke style as the lucide icons used elsewhere (2 px
// stroke, round caps and joins, no fill except the continent). Vector only, no raster images.
import type { SVGProps } from "react";

export function NiaOrb({ title, className, ...rest }: Omit<SVGProps<SVGSVGElement>, "viewBox" | "children"> & { title: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={24}
      height={24}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
      className={className}
      {...rest}
    >
      <title>{title}</title>
      {/* the sphere */}
      <circle cx={12} cy={12} r={7.8} />
      {/* the continent: a small filled silhouette on the upper left of the sphere */}
      <path d="M8.3 7.7c.3-1.3 1.6-2.1 2.9-1.8.9.2 1.2.9.6 1.4-.5.4-.2.9-.7 1.1-.7.3-1.1-.3-1.8-.1-.6.2-1.2-.1-1-.6z" fill="currentColor" strokeWidth={0.5} />
      {/* the orbit ring, tilted: its far side disappears behind the sphere, its near side crosses in front of it */}
      <path d="M17.89 6.88A11 3.1-24 1 1 4.26 12.95" strokeWidth={1.7} />
      {/* two crescent eyes */}
      <path d="M8 12.6a1.2 1.2 0 0 1 2.4 0M13.6 12.6a1.2 1.2 0 0 1 2.4 0" strokeWidth={1.6} />
    </svg>
  );
}
