# Niara product principles

Status: recorded 2026-12-14 (W6e). These principles apply to the site, the Wallet app and the
Exchange. A change that contradicts one of them needs a founder decision first, recorded here.

## 1. Audience

- The site and the app are built for **users experienced in financial markets and crypto**. Screens
  use the vocabulary of that audience (charges, limits, collateral, LTV, order books) and do not
  simplify it away.
- The **Nia-Orb** is the main channel for **lay users**. The agent guides them with plain explanations
  of what a screen or an action means; the lay user only **approves transactions**, each one with
  their **passkey**.
- The Nia-Orb **never executes beyond what the user approved or the agent limits the user set**
  (per-payment maximum, cap per period, allowed recipients, expiry). Anything outside those limits
  becomes an approval request that the owner signs, or nothing happens.

## 2. Simulation agents (testnet only)

- After the Wallet and the Exchange are ready, Niara will run agents that trade on the Exchange to
  **simulate real user flow**.
- They run **only on testnet**. Every simulated order, trade and volume figure is **labeled as
  simulated**, both in the UI and in the data (a field on the record, not only a visual badge), so
  that no screen, export, API answer or statistic can present it as real activity.
- They **never run on mainnet**: no wash trading (rule 17), and nothing simulated may look real
  (rule 5).
- On mainnet, agents may only **provide real liquidity with their own capital**. Their orders are
  real orders and are shown and counted as such.

## 3. Activity (decided in W6d)

- **Activity** (Home) lists **value movements** (sent, received, charges paid) and **agent acts**
  (payments by an agent; an agent created, its limits changed or renewed, revoked) only.
- **Account events** (wallet created, payment key registered, devices, policy and other settings
  changes) are not in Activity: they are in **Settings → Account history**, newest first, each with
  the icon of its kind.
- **The Nia-Orb is on every agent act, on both sides**: the payer sees it on the row and the receipt
  ("Paid by your agent"), and the payee sees it on the payment received from an agent and on its
  receipt.
- Rows carry no direction words (no "Sent"/"Received"): the sign of the amount and the counterparty
  say it. Dates follow the app language.

The checks: `app/e2e/w6d.spec.ts` (Chromium, Firefox, WebKit) and the Activity and Account history
steps of `app/e2e/wallet.spec.ts`.
