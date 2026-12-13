"use client";

// /loans: Niara Loans (Empréstimos) is under construction, and this page says so plainly, then says what
// the product will do (the founder's decisions in docs/lending-design.md, in plain words). Nothing
// simulated may look real: no rate, amount, balance, form or button, and no number of any kind (unit
// test: test/loans.test.ts; e2e: e2e/loans.spec.ts). It reads no wallet data, so it needs no session.
import { Construction, HandCoins } from "lucide-react";
import type { ReactNode } from "react";
import { useI18n } from "./providers";
import { Card, PageTitle } from "./ui";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <h2 className="mb-2 text-base font-semibold text-text-primary">{title}</h2>
      <div className="space-y-2 text-sm text-text-secondary">{children}</div>
    </Card>
  );
}

export function LoansScreen() {
  const { t } = useI18n();
  const l = t.loans;
  return (
    <div className="mx-auto max-w-2xl space-y-4" data-testid="loans-page">
      <PageTitle icon={<HandCoins className="h-7 w-7 shrink-0 text-text-muted" aria-hidden="true" />}>{l.title}</PageTitle>
      <Card>
        <div className="flex items-start gap-3">
          <Construction className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
          <div className="space-y-2 text-sm text-text-secondary">
            <p data-testid="loans-status" className="font-semibold uppercase tracking-wide text-warning">
              {l.status}
            </p>
            <p>{l.intro}</p>
          </div>
        </div>
      </Card>
      <Section title={l.howTitle}>
        <ul className="list-disc space-y-1 pl-5">
          <li>{l.howP2p}</li>
          <li>{l.howPool}</li>
        </ul>
      </Section>
      <Section title={l.currencyTitle}>
        <p>{l.currencyText}</p>
      </Section>
      <Section title={l.collateralTitle}>
        <p>{l.collateralText}</p>
      </Section>
      <Section title={l.kindsTitle}>
        <ul className="list-disc space-y-1 pl-5">
          <li>{l.kindPrice}</li>
          <li>{l.kindTerm}</li>
        </ul>
      </Section>
      <Section title={l.escrowTitle}>
        <p>{l.escrowText}</p>
      </Section>
      <Section title={l.openTitle}>
        <p>{l.openText}</p>
      </Section>
    </div>
  );
}
