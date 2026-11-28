"use client";

import { HomeScreen } from "@/components/HomeScreen";
import { Onboarding } from "@/components/Onboarding";
import { useI18n, useSession } from "@/components/providers";

export default function Page() {
  const { ready, session } = useSession();
  const { t } = useI18n();
  if (!ready) return <p className="text-sm">{t.common.loading}</p>;
  return session ? <HomeScreen session={session} /> : <Onboarding />;
}
