// Which way of paying /c/<reference> comes first on this device. Detection (user agent + feature
// checks) only orders the options; every option stays on the page, so a wrong guess costs a scroll,
// never a payment. Pure: unit-tested per platform (test/wallet-platform.test.ts).

/** The ways a payer reaches the /api/pay transaction from this page. */
export type PayOption =
  | "connect" // Wallet Standard: browser extensions, in-app wallet browsers, MWA on Android Chrome
  | "browse" // open this page inside a wallet app (officially documented browse links)
  | "walletconnect" // a phone wallet through WalletConnect (QR on a computer, deep link on a phone)
  | "qr" // the Solana Pay QR, scanned by a phone wallet
  | "ledger" // Ledger over USB (WebHID: Chromium desktop only)
  | "trezor" // Trezor Connect
  | "niara"; // the Niara Wallet

export type PlatformKind =
  | "wallet-browser" // inside a wallet app's browser (a wallet registered itself)
  | "desktop" // Chrome, Edge, Opera, Firefox, Safari on a computer
  | "android-chrome" // MWA available
  | "android-other" // Samsung Internet, Firefox, Opera, other Android browsers: no MWA
  | "ios" // iPhone, iPad (any browser: all are WebKit, no MWA)
  | "qr-first"; // Tor Browser, game consoles, TVs: no wallet here, pay with a phone

export interface PlatformInput {
  userAgent: string;
  /** Wallet Standard wallets registered in this page (0 on the server). */
  wallets?: number;
  /** navigator.hid exists (WebHID). */
  webHid?: boolean;
  /** navigator.maxTouchPoints: an iPad with a desktop user agent reports touch points; a Mac has none. */
  maxTouchPoints?: number;
}

export interface Platform {
  kind: PlatformKind;
  /** Every option, the primary one first. */
  order: PayOption[];
  /** Ledger over USB works here (Chromium desktop with WebHID). */
  ledgerUsb: boolean;
  /** Mobile Wallet Adapter works here (Android Chrome only, per Solana Mobile). */
  mwa: boolean;
  /** A phone or tablet: WalletConnect opens a wallet app instead of showing its QR. */
  mobile: boolean;
}

const ALL: PayOption[] = ["connect", "browse", "walletconnect", "qr", "ledger", "trezor", "niara"];

const ORDER: Record<PlatformKind, PayOption[]> = {
  "wallet-browser": ["connect", "niara", "walletconnect", "qr", "browse", "ledger", "trezor"],
  desktop: ["connect", "qr", "walletconnect", "ledger", "trezor", "niara", "browse"],
  "android-chrome": ["connect", "browse", "walletconnect", "qr", "niara", "trezor", "ledger"],
  "android-other": ["browse", "walletconnect", "connect", "qr", "niara", "trezor", "ledger"],
  ios: ["browse", "walletconnect", "connect", "qr", "niara", "trezor", "ledger"],
  "qr-first": ["qr", "walletconnect", "connect", "niara", "browse", "trezor", "ledger"],
};

const has = (ua: string, re: RegExp) => re.test(ua);

/** Game consoles and TV browsers: no wallet extension or app lives there. */
export function isConsoleOrTv(ua: string): boolean {
  return has(ua, /PlayStation|Xbox|Nintendo|SmartTV|SMART-TV|Tizen|Web0S|WebOS|NetCast|HbbTV|BRAVIA|AFT[A-Z]|CrKey|Roku|AppleTV|GoogleTV|Android TV/i);
}

/**
 * Tor Browser sends a Firefox ESR user agent normalised to "Windows NT 10.0; rv:<esr>" with no
 * "Win64; x64" (regular Firefox on Windows always includes it). A heuristic: a plain Firefox user
 * with that exact shape only sees the QR first, every option is still there.
 */
export function looksLikeTor(ua: string): boolean {
  return /^Mozilla\/5\.0 \(Windows NT 10\.0; rv:(\d+)\.0\) Gecko\/20100101 Firefox\/\1\.0$/.test(ua);
}

export function isIos(input: PlatformInput): boolean {
  const ua = input.userAgent;
  return has(ua, /iPhone|iPad|iPod/) || (has(ua, /Macintosh/) && (input.maxTouchPoints ?? 0) > 0);
}

export function isAndroid(ua: string): boolean {
  return has(ua, /Android/i) && !isConsoleOrTv(ua);
}

/** Android Chrome proper: not Samsung Internet, Opera, Edge, Firefox, a WebView or another Chromium skin. */
export function isAndroidChrome(ua: string): boolean {
  return isAndroid(ua) && has(ua, /Chrome\/\d/) && !has(ua, /SamsungBrowser|OPR\/|OPT\/|EdgA\/|Firefox|; wv\)|YaBrowser|UCBrowser|MiuiBrowser|HuaweiBrowser|DuckDuckGo|Brave/);
}

/** Desktop Chromium (Chrome, Edge, Opera, Brave...): the browsers with WebHID. */
export function isDesktopChromium(ua: string): boolean {
  return !isAndroid(ua) && !has(ua, /iPhone|iPad|iPod|Mobile/) && has(ua, /Chrome\/\d|Edg\/|OPR\//) && !isConsoleOrTv(ua);
}

export function detectPlatform(input: PlatformInput): Platform {
  const ua = input.userAgent;
  const ios = isIos(input);
  const android = isAndroid(ua);
  const mobile = ios || android || has(ua, /Mobile/);
  let kind: PlatformKind;
  if (isConsoleOrTv(ua) || looksLikeTor(ua)) kind = "qr-first";
  else if (mobile && (input.wallets ?? 0) > 0) kind = "wallet-browser";
  else if (ios) kind = "ios";
  else if (isAndroidChrome(ua)) kind = "android-chrome";
  else if (android) kind = "android-other";
  else kind = "desktop";
  // Every option, always: the table above lists them all; this keeps that true if it changes.
  const order = [...ORDER[kind], ...ALL.filter((o) => !ORDER[kind].includes(o))];
  return {
    kind,
    order,
    ledgerUsb: isDesktopChromium(ua) && input.webHid !== false,
    mwa: isAndroidChrome(ua),
    mobile,
  };
}
