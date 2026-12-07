"use client";

// The 404 page, in the language of the `niara_lang` cookie (English on a first visit).
import Link from "next/link";
import { useI18n } from "@/components/providers";
import { buttonClass } from "@/components/ui";

export default function NotFound() {
  const { t } = useI18n();
  return (
    <div className="mx-auto max-w-md space-y-4 py-10 text-center" data-testid="not-found">
      <h1 className="text-2xl font-semibold">{t.notFound.title}</h1>
      <p className="text-sm text-text-secondary">{t.notFound.text}</p>
      <Link href="/" className={buttonClass("secondary")}>
        {t.notFound.home}
      </Link>
    </div>
  );
}
