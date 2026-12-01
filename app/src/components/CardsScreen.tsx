"use client";

// /cards: an honest "coming soon". No card, no card number and no balance are shown, real or fake:
// the card (program-owned escrow, debit first) is a specification (docs/program-v2-spec.md) that
// waits for the legal audit.
import { CreditCard } from "lucide-react";
import { useI18n } from "./providers";
import { Card, PageTitle } from "./ui";

export function CardsScreen() {
  const { t } = useI18n();
  return (
    <div className="mx-auto max-w-xl space-y-6">
      <PageTitle>{t.cards.title}</PageTitle>
      <Card>
        <div className="flex items-start gap-3" data-testid="cards-coming-soon">
          <CreditCard className="mt-0.5 h-5 w-5 shrink-0 text-text-muted" aria-hidden="true" />
          <div className="space-y-2 text-sm text-text-secondary">
            <p className="font-semibold text-text-primary">{t.cards.comingSoon}</p>
            <p>{t.cards.text}</p>
          </div>
        </div>
      </Card>
    </div>
  );
}
