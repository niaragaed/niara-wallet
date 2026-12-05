// The platforms the /c/ screenshots cover (W3b Step 4), with the option each puts first.
import { UA } from "../test/helpers/user-agents.ts";

export interface ShotPlatform {
  id: string;
  ua: string;
  viewport: { width: number; height: number };
  mobile: boolean;
  primary: "connect" | "browse" | "qr";
  /** Also shot with JavaScript off. */
  nojs: boolean;
}

const desk = { width: 1280, height: 900 };
const phone = { width: 412, height: 915 };

export const SHOT_PLATFORMS: ShotPlatform[] = [
  { id: "windows-chrome", ua: UA.winChrome, viewport: desk, mobile: false, primary: "connect", nojs: true },
  { id: "windows-edge", ua: UA.winEdge, viewport: desk, mobile: false, primary: "connect", nojs: true },
  { id: "windows-firefox", ua: UA.winFirefox, viewport: desk, mobile: false, primary: "connect", nojs: true },
  { id: "windows-opera", ua: UA.winOpera, viewport: desk, mobile: false, primary: "connect", nojs: true },
  { id: "macos-safari", ua: UA.macSafari, viewport: desk, mobile: false, primary: "connect", nojs: true },
  { id: "android-chrome", ua: UA.androidChrome, viewport: phone, mobile: true, primary: "connect", nojs: true },
  { id: "android-samsung-internet", ua: UA.samsung, viewport: phone, mobile: true, primary: "browse", nojs: true },
  { id: "iphone-safari", ua: UA.iphone, viewport: { width: 402, height: 874 }, mobile: true, primary: "browse", nojs: true },
  { id: "ipad-safari", ua: UA.ipad, viewport: { width: 820, height: 1180 }, mobile: true, primary: "browse", nojs: true },
  { id: "tor-browser", ua: UA.tor, viewport: desk, mobile: false, primary: "qr", nojs: true },
  { id: "playstation-5", ua: UA.ps5, viewport: { width: 1920, height: 1080 }, mobile: false, primary: "qr", nojs: true },
  { id: "xbox-edge", ua: UA.xbox, viewport: { width: 1920, height: 1080 }, mobile: false, primary: "qr", nojs: true },
];
