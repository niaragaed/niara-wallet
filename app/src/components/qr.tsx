"use client";

// QR code display (SVG, rendered locally) and a camera scanner (jsQR).
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import jsQR from "jsqr";

export function QrCode({ value, size = 240, label, ecl = "M" }: { value: string; size?: number; label: string; ecl?: "L" | "M" }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toString(value, { type: "svg", errorCorrectionLevel: ecl, margin: 2, color: { dark: "#05070e", light: "#ffffff" } })
      .then((svg) => {
        if (live) setSrc(`data:image/svg+xml;base64,${btoa(svg)}`);
      })
      .catch(() => setSrc(null));
    return () => {
      live = false;
    };
  }, [value, ecl]);
  return (
    <div className="inline-block rounded-md bg-white p-2" style={{ width: size + 16, height: size + 16 }}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- a local data: URL, nothing to optimize
        <img src={src} width={size} height={size} alt={label} data-testid="qr" data-value={value} />
      ) : null}
    </div>
  );
}

/** Opens the rear camera and calls onResult with the first QR text it reads. */
export function QrScanner({ onResult, onError }: { onResult: (text: string) => void; onError: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const done = useRef(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    const tick = () => {
      if (stopped) return;
      const v = videoRef.current;
      if (v && ctx && v.readyState >= 2 && v.videoWidth > 0) {
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
        ctx.drawImage(v, 0, 0);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
        if (code?.data && !done.current) {
          done.current = true;
          onResult(code.data);
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };

    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((s) => {
        if (stopped) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        const v = videoRef.current;
        if (v) {
          v.srcObject = s;
          v.play().catch(() => {});
        }
        frame = requestAnimationFrame(tick);
      })
      .catch(() => onError());
    if (!navigator.mediaDevices) onError();

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onResult, onError]);

  return <video ref={videoRef} muted playsInline className="aspect-square w-full max-w-sm rounded-md border border-border bg-black object-cover" />;
}
