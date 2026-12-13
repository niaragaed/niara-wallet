// The Nia-Orb: Niara's AI-agent mascot. It marks the Agents area and everything an agent does.
// The art is the designer's vector redraw (design/nia-orb-icon.svg for 16-48 px, design/nia-orb.svg
// for large uses), inlined here with its own colors: it does not follow `currentColor`, so it reads
// on light and dark backgrounds. The icon renders many times on one page, so every id (clipPath,
// gradients, filters) is made unique per instance with `useId`. Vector only, no raster images.
import { useId, type SVGProps } from "react";

type OrbProps = Omit<SVGProps<SVGSVGElement>, "viewBox" | "children"> & { title: string };

/** React's `useId` (":r1:") as a token that is safe inside an id and a `url(#...)` reference. */
function useUid(): string {
  return `nia${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

/** The icon version (16-48 px): outlines, no blur, no glow. */
export function NiaOrb({ title, className, ...rest }: OrbProps) {
  const u = useUid();
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width={24} height={24} role="img" aria-label={title} className={className} {...rest}>
      <title>{title}</title>
        <g transform="rotate(-20 31 32)" fill="none" strokeLinecap="round">
          <path d="M3 32 A28 8 0 0 1 59 32" stroke="#0b0b0d" strokeWidth="4.2"/>
          <path d="M3 32 A28 8 0 0 1 59 32" stroke="#f4f2f0" strokeWidth="2.2"/>
        </g>
        <ellipse cx="31" cy="53" rx="6.2" ry="6.6" fill="#f4f2f0" stroke="#0b0b0d" strokeWidth="1"/>
        <ellipse cx="32.2" cy="53.4" rx="4.6" ry="5.4" fill="#0b0b0d"/>
        <ellipse cx="32.8" cy="54.4" rx="2" ry="2.7" fill="#f4f2f0"/>
        <circle cx="31" cy="29" r="19.5" fill="#f4f2f0" stroke="#0b0b0d" strokeWidth="1"/>
        <clipPath id={`${u}-nia-orb-icon-head`}><circle cx="31" cy="29" r="19"/></clipPath>
        <g clipPath={`url(#${u}-nia-orb-icon-head)`}>
          <circle cx="33.4" cy="27.6" r="18.2" fill="#0b0b0d"/>
          <path fill="#f4f2f0" d="M19.6 16.2 C21.4 14.2 25.2 13.6 28.2 13.8 C30.8 13.6 33.6 14.2 35.4 15.8 C35 17 33.4 17.2 32.8 18 C33 19 32.2 19.6 31.4 20.1 C30.6 20.9 29.6 21.7 28.6 22 C27.4 22 26.4 21.4 25.6 20.6 C24.8 19.8 24.4 18.8 23.6 18.2 C22.2 17.9 20.4 17.2 19.6 16.2 Z"/>
          <path fill="#f4f2f0" d="M31.9 24.3 C32.9 23.9 34.2 24.3 35.1 25.1 C36.1 25.7 36.8 26.7 36.7 27.9 C36.5 29.2 35.7 30.2 35.1 31.5 C34.6 32.5 33.9 33.3 33.5 33.3 C33.2 32.3 33.5 31.3 33.1 30.2 C32.7 29.2 32.1 28.4 32.1 27.2 C31.7 26.3 31.4 25.2 31.9 24.3 Z"/>
          <g fill="#f8fbff" stroke="#f8fbff" strokeWidth="0.6" strokeLinejoin="round">
            <path transform="translate(26 37.2) rotate(-12)" d="M-3.4 0.7 A3.6 3.6 0 0 1 3.4 0.7 A5.2 5.2 0 0 0 -3.4 0.7 Z"/>
            <path transform="translate(44.6 29.4) rotate(-12)" d="M-3.4 0.7 A3.6 3.6 0 0 1 3.4 0.7 A5.2 5.2 0 0 0 -3.4 0.7 Z"/>
          </g>
        </g>
        <g transform="rotate(-20 31 32)" fill="none" strokeLinecap="round">
          <path d="M3 32 A28 8 0 0 0 59 32" stroke="#0b0b0d" strokeWidth="4.4"/>
          <path d="M3 32 A28 8 0 0 0 59 32" stroke="#f4f2f0" strokeWidth="2.4"/>
        </g>
        <path transform="translate(52 13)" fill="#f4f2f0" stroke="#0b0b0d" strokeWidth="0.8" strokeLinejoin="round" d="M0 -5 C0.4 -1.6 1.6 -0.4 4.4 0 C1.6 0.4 0.4 1.6 0 5 C-0.4 1.6 -1.6 0.4 -4.4 0 C-1.6 -0.4 -0.4 -1.6 0 -5 Z"/>
    </svg>
  );
}

/** The large version (gradients, glow): for empty states and other big spots. */
export function NiaOrbLarge({ title, className, ...rest }: OrbProps) {
  const u = useUid();
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width={128} height={128} role="img" aria-label={title} className={className} {...rest}>
      <title>{title}</title>
        <defs>
          <radialGradient id={`${u}-no-sphere`} cx="0.62" cy="0.38" r="0.75">
            <stop offset="0" stopColor="#3a3b42"/>
            <stop offset="0.45" stopColor="#141519"/>
            <stop offset="1" stopColor="#040405"/>
          </radialGradient>
          <linearGradient id={`${u}-no-shell`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffffff"/>
            <stop offset="0.55" stopColor="#e7e4e2"/>
            <stop offset="1" stopColor="#a9a6a4"/>
          </linearGradient>
          <linearGradient id={`${u}-no-ring`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#f4f2f0"/>
            <stop offset="0.5" stopColor="#ffffff"/>
            <stop offset="1" stopColor="#d9d6d3"/>
          </linearGradient>
          <radialGradient id={`${u}-no-body`} cx="0.4" cy="0.35" r="0.8">
            <stop offset="0" stopColor="#2b2c31"/>
            <stop offset="1" stopColor="#050506"/>
          </radialGradient>
          <radialGradient id={`${u}-no-floor`} cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0.55"/>
            <stop offset="1" stopColor="#ffffff" stopOpacity="0"/>
          </radialGradient>
          <filter id={`${u}-no-glow`} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="4" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          <filter id={`${u}-no-glow-soft`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="2.5" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
          <clipPath id={`${u}-no-head-clip`}><circle cx="250" cy="230" r="150"/></clipPath>
        </defs>
        <ellipse cx="252" cy="470" rx="70" ry="10" fill={`url(#${u}-no-floor)`}/>
        <g transform="rotate(-20 250 254)">
          <path d="M30 254 A220 62 0 0 1 470 254" fill="none" stroke={`url(#${u}-no-ring)`} strokeWidth="9" strokeLinecap="round" opacity="0.9" filter={`url(#${u}-no-glow-soft)`}/>
        </g>
        <ellipse cx="246" cy="372" rx="34" ry="17" fill={`url(#${u}-no-shell)`}/>
        <ellipse cx="250" cy="410" rx="40" ry="44" fill={`url(#${u}-no-shell)`}/>
        <ellipse cx="258" cy="413" rx="32" ry="38" fill={`url(#${u}-no-body)`}/>
        <ellipse cx="262" cy="420" rx="15" ry="20" fill="#f2efed"/>
        <circle cx="250" cy="230" r="150" fill={`url(#${u}-no-shell)`}/>
        <g clipPath={`url(#${u}-no-head-clip)`}>
          <circle cx="268" cy="219" r="140" fill={`url(#${u}-no-sphere)`}/>
          <ellipse cx="300" cy="150" rx="70" ry="34" fill="#ffffff" opacity="0.07" transform="rotate(-25 300 150)"/>
          <g fill="#f3f1ef" filter={`url(#${u}-no-glow-soft)`}>
            <path d="M160 126 C172 112 200 107 222 109 C242 107 263 112 276 124 C273 133 261 134 256 140
                     C258 148 251 152 245 156 C239 162 232 168 224 170 C214 171 206 166 200 160
                     C194 154 191 146 185 142 C175 140 166 134 160 126 Z"/>
            <path d="M222 168 C226 172 230 176 236 177 C240 180 244 184 247 189 C244 191 240 189 237 186
                     C233 183 228 179 224 175 Z"/>
            <path d="M249 189 C256 186 266 189 273 195 C281 199 287 207 286 216 C284 226 278 234 273 244
                     C269 252 264 258 261 258 C259 250 261 242 258 234 C255 226 250 220 250 211
                     C247 204 245 196 249 189 Z"/>
          </g>
          <g fill="#f8fbff" stroke="#f8fbff" strokeWidth="3" strokeLinejoin="round" filter={`url(#${u}-no-glow)`}>
            <path transform="translate(204 294) rotate(-12)" d="M-20 4 A21 21 0 0 1 20 4 A30 30 0 0 0 -20 4 Z"/>
            <path transform="translate(348 233) rotate(-12)" d="M-20 4 A21 21 0 0 1 20 4 A30 30 0 0 0 -20 4 Z"/>
          </g>
        </g>
        <g transform="rotate(-20 250 254)">
          <path d="M30 254 A220 62 0 0 0 470 254" fill="none" stroke={`url(#${u}-no-ring)`} strokeWidth="10" strokeLinecap="round" filter={`url(#${u}-no-glow-soft)`}/>
        </g>
        <g transform="translate(402 121)" filter={`url(#${u}-no-glow)`}>
          <path d="M0 -26 C2 -8 8 -2 22 0 C8 2 2 8 0 26 C-2 8 -8 2 -22 0 C-8 -2 -2 -8 0 -26 Z" fill="#ffffff"/>
        </g>
    </svg>
  );
}
