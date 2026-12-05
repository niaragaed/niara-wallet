// The no-JavaScript part of /c/<reference> (Tor Browser at Safest, console and text browsers): the
// server's own read of the charge as a Solana Pay QR in inline SVG, the same request string the
// browser shows once it has read the chain again. Pure apart from the QR encoder.
import QRCode from "qrcode";
import { chargeRequest, payOriginFor, type OpenChargeView } from "../charge-link.ts";
import { PAY_ORIGIN } from "../pay-request.ts";

/** The app's own origin from the request's Host (and the proxy's protocol). */
export function requestOrigin(host: string | null, proto: string | null): string {
  const h = host ?? "localhost";
  const p = proto === "http" || proto === "https" ? proto : /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h) ? "http" : "https";
  return `${p}://${h}`;
}

export interface ServerQr {
  request: string;
  svg: string;
}

export async function serverChargeQr(view: OpenChargeView, appOrigin: string): Promise<ServerQr> {
  const request = chargeRequest(payOriginFor(appOrigin, PAY_ORIGIN), view);
  const svg = await QRCode.toString(request, {
    type: "svg",
    errorCorrectionLevel: request.length > 300 ? "L" : "M",
    margin: 2,
    color: { dark: "#05070e", light: "#ffffff" },
  });
  return { request, svg };
}
