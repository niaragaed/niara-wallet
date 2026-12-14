import type { Metadata } from "next";
import { headers } from "next/headers";
import { Space_Grotesk, Inter, JetBrains_Mono } from "next/font/google";
import { ClientErrorReporter } from "@/components/ClientErrorReporter";
import { Providers } from "@/components/providers";
import { Shell } from "@/components/Shell";
import { en } from "@/lib/i18n/en";
import { pt } from "@/lib/i18n/pt";
import { htmlLang } from "@/lib/lang";
import { requestLang } from "@/lib/server/request-lang";
import "./globals.css";

const spaceGrotesk = Space_Grotesk({ variable: "--font-display", subsets: ["latin"] });
const inter = Inter({ variable: "--font-sans", subsets: ["latin"] });
const jetbrainsMono = JetBrains_Mono({ variable: "--font-mono", subsets: ["latin"] });

// The title and description follow the language cookie (English on a first visit).
export async function generateMetadata(): Promise<Metadata> {
  const meta = (requestLang(await headers()) === "pt" ? pt : en).meta;
  return { ...baseMetadata, title: meta.title, description: meta.description };
}

const baseMetadata: Metadata = {
  icons: {
    icon: [
      { url: "/icons/icon-dark-mark-16.png", sizes: "16x16", type: "image/png", media: "(prefers-color-scheme: light)" },
      { url: "/icons/icon-dark-mark-32.png", sizes: "32x32", type: "image/png", media: "(prefers-color-scheme: light)" },
      { url: "/icons/icon-light-mark-16.png", sizes: "16x16", type: "image/png", media: "(prefers-color-scheme: dark)" },
      { url: "/icons/icon-light-mark-32.png", sizes: "32x32", type: "image/png", media: "(prefers-color-scheme: dark)" },
    ],
    apple: [{ url: "/icons/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Reading the request makes every page render per request, which the CSP
  // nonce set in src/proxy.ts requires (Next.js puts it on its own scripts). The `niara_lang`
  // cookie sets the language of this render (English when there is none; never Accept-Language).
  const lang = requestLang(await headers());
  return (
    <html lang={htmlLang(lang)} className={`${spaceGrotesk.variable} ${inter.variable} ${jetbrainsMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <ClientErrorReporter />
        <Providers initialLang={lang}>
          <Shell />
          <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">{children}</main>
          <footer className="border-t border-border px-4 py-6 text-center text-xs text-text-muted">
            Niara Wallet · Solana devnet · TESTNET
          </footer>
        </Providers>
      </body>
    </html>
  );
}
