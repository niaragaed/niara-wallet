"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { Session } from "@/lib/session";
import { useI18n, useSession } from "./providers";
import { Button } from "./ui";

/** Renders children only for a browser with a wallet; otherwise points to onboarding. */
export function WithSession({ children }: { children: (s: Session) => ReactNode }) {
  const { ready, session } = useSession();
  const { t } = useI18n();
  if (!ready) return <p className="text-sm">{t.common.loading}</p>;
  if (!session) {
    return (
      <div className="mx-auto max-w-md space-y-4 text-center">
        <p className="text-text-secondary">{t.onboarding.subtitle}</p>
        <Link href="/">
          <Button>{t.onboarding.create}</Button>
        </Link>
      </div>
    );
  }
  return <>{children(session)}</>;
}
