"use client";

// The error page for a failure inside a route, in the language of the `niara_lang` cookie.
import Link from "next/link";
import { useI18n } from "@/components/providers";
import { Button, buttonClass } from "@/components/ui";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = useI18n();
  return (
    <div className="mx-auto max-w-md space-y-4 py-10 text-center" role="alert" data-testid="error-page">
      <h1 className="text-2xl font-semibold">{t.errorPage.title}</h1>
      <p className="text-sm text-text-secondary">{t.errorPage.text}</p>
      <div className="flex justify-center gap-2">
        <Button onClick={reset}>{t.errorPage.retry}</Button>
        <Link href="/" className={buttonClass("secondary")}>
          {t.errorPage.home}
        </Link>
      </div>
    </div>
  );
}
