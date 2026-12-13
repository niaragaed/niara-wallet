# Niara KYC and KYB: design (2026-12-06)

Status: **design only. Nothing in this document is built.** Revised 2026-12-06 (K0b) to record the founder decisions D1 to D5 and F1 to F13 of §1.4, which are **under legal review**. No code, dependency or configuration
changes with it. Niara Wallet is a **testnet-only** project and is not audited; nothing here changes
that. Where this document says "will" or "would", it is a plan.

Sources: official documents of regulators, legislatures, standards bodies and platform owners, read
or searched on 2026-12-06. Each fact names its source. **NOT CONFIRMED** marks a fact that no official
source confirmed on that date; each one says how to check it. It is never filled in from memory. A
source marked "(not read for this document)" is the official location of a text that was not opened
this time; the fact it supports is also marked NOT CONFIRMED. Vendor marketing is never a source for a
capability.

Related: [unified-account-design.md](unified-account-design.md) (T0; §5.5 KYC and SAS, phase P5),
[program-v2-spec.md](program-v2-spec.md) (§8, D5 decided in §15.2; open items K1 to K3),
[hosted-connector-design.md](hosted-connector-design.md) (Mode A, readable approval),
[SECURITY.md](../SECURITY.md), [pre-mainnet-checklist.md](pre-mainnet-checklist.md).

**Naming.** The founder's decisions of 2026-12-06 are **K1 to K10** (§1.2). program-v2-spec already
uses K1 to K3 for its open KYC items; this document calls those **spec-K1 to spec-K3**. The phases of
the implementation plan (§12) are **KP1 to KP16**, so they cannot be confused with the decisions.
Unified-account decisions keep their names (T1, T21, T22, ...).

**What this changes in earlier documents.** unified-account-design §5.5 step 2 and T21 assumed a KYC
provider that keeps the data. **K1 replaces that:** Niara runs its own KYC/KYB and keeps the data in
its own vault (§6). spec-K1 (the provider) is answered by K1. spec-K2 (attestation subject) stays as
T22: the Solana wallet PDA. spec-K3 (KYB for merchants) is answered by K7. The earlier documents are
not edited by this change, except for one link from the unified-account plan. **The decisions of §1.4 contradict several passages there** (gate A, EURCV); they are listed in §13.3 (C7) and need their own edit.

## Contents

1. [Scope, goals, non-goals](#1-scope-goals-non-goals) (§1.4: [founder decisions of 2026-12-06](#14-founder-decisions-of-2026-12-06-under-legal-review))
2. [Regulatory map](#2-regulatory-map)
3. [Threat model](#3-threat-model)
4. [Flows](#4-flows)
5. [Verification levels and the SAS attestation](#5-verification-levels-and-the-sas-attestation)
6. [Data model and data map](#6-data-model-and-data-map)
7. [Native app architecture](#7-native-app-architecture)
8. [Screening architecture](#8-screening-architecture)
9. [KYB architecture](#9-kyb-architecture)
10. [Build vs buy](#10-build-vs-buy)
11. [Integration](#11-integration)
12. [Phased implementation plan](#12-phased-implementation-plan)
13. [Open questions](#13-open-questions)
- [Appendix A: draft DPIA / RIPD](#appendix-a-draft-dpia--ripd-for-the-legal-audit)
- [Appendix B: NOT CONFIRMED register](#appendix-b-not-confirmed-register)

---

## 1. Scope, goals, non-goals

### 1.1 Scope

Identity verification of **natural persons (KYC)** and **legal entities (KYB)** for every Niara product:
Niara Wallet (**no KYC/KYB**, D1), Exchange (niara-site), Register and SME (niara-PMEs). It covers capture (web and native),
document authenticity, liveness and face match, sanctions and PEP screening, verification levels, the
on-chain SAS attestation, the server-side vault, review and appeal, and the native apps on the Apple
App Store, Google Play and the Solana dApp Store.

### 1.2 Founder decisions (inputs, binding)

| # | Decision (2026-12-06) |
|---|---|
| K1 | Own KYC/KYB, **global from day one**. Jurisdiction-agnostic person/entity model. National identifiers are typed optional fields `{scheme, issuing_country, value}`, validated per scheme by country adapters. Not centred on CPF/CNPJ. |
| K2 | Assurance ladder. **Step 1** document authenticity by **A**, a government digital credential through the W3C Digital Credentials API (ISO 18013-5/-7 mdoc, OpenID4VP where supported), or **B**, the passport's eMRTD chip over NFC (ICAO 9303: BAC/PACE, passive authentication against CSCA master lists, chip or active authentication where present). **Step 2, always after A or B: C**, liveness plus face match against the portrait from step 1 (mdoc portrait or chip DG2). A photo of the document only where step 1 did not yield what is needed. **The path for people with neither A nor B is decided in F1 (§1.4).** |
| K3 | Native apps on the App Store, Google Play and the Solana dApp Store. NFC chip reading lives inside the main Niara app. One passkey across web and native with rpId `wallet.niaraglobal.com` (T1). |
| K4 | Verification levels with per-level limits. This document proposes the structure and the triggers; the numbers are founder decisions (placeholders). |
| K5 | Coverage order: passport (A where a digital credential exists, B elsewhere) → Brazil CIN → United States (state ID / driver's licence via A; **never the SSN as an identity document**) → Argentina DNI → other countries through adapters. |
| K6 | Screening: sanctions (UN Security Council, OFAC, EU, UK and others), PEP (including family and close associates), continuous re-screening whenever a list changes; Brazil Lei 13.810/2019 immediate compliance. |
| K7 | KYB, global: entity identity from official registries; LEI/GLEIF where it exists; ownership graph and ultimate beneficial owners (UBOs) with a per-jurisdiction threshold; every representative and UBO goes through natural-person KYC; proof of signing powers. |
| K8 | No personal data on-chain; none in browser storage (never CPF, date of birth or address in `localStorage`); encrypted vault server-side; no biometric template kept after the match unless a legal duty requires it; on-chain only a minimal SAS attestation (level, expiry, coarse jurisdiction if needed) consumed by Register, Exchange and SME (D5 = A + C). |
| K9 | Build our own components; paid per-use components only where unavoidable, and **no paid cost before the legal-audit phase**. Name them and say why. |
| K10 | Low light: the screen may be used as a light source during capture. |


### 1.4 Founder decisions of 2026-12-06 (under legal review)

Binding for implementation. A legal opinion (Dr. Ari Bertoldo Peters, Dr. Rafael Packer, FGV) may
change any of them later; each one that depends on the law is also a question in §13.2 or a conflict
in §13.3. Numbers (limits, validity, refresh periods) stay `[FD-...]` placeholders until that opinion.
"D" decisions are product and compliance rules; "F" decisions answer the founder questions this
document raised in its first version (same numbers, §13.1).

| # | Decision | Where it changes this document |
|---|---|---|
| D1 | **Account opening for Exchange, Register and SME takes at most 10 minutes. Niara Wallet has no KYC/KYB.** | §4 (target and provisional P1), §5.1 (P0), §11.1 (gate A is removed), §12 KP14, §13.3 C2 |
| D2 | **No proof of address.** The user declares the address and the countries where they file income tax, with the tax identification number for each country (self-certification). | §5.1 (P2), §6.1 and §6.2 (data), §12 KP15, §13.3 C6, L21 |
| D3 | **Niara never freezes funds in a wallet on its own.** Freezing happens only on an order from a body with legal power to give it (for example UN sanctions under Lei 13.810, COAF, Receita Federal, courts). Tokens issued in the Niara ecosystem are frozen by the Niara multisig; stablecoins (USDT, USDC, EURC, BRS) by their issuers, together with Niara. Freezing comes with blocking access to Exchange, Register, SME and charges. The Wallet's and each token's terms disclose this before use. | §4.7, §8.5, §12 KP14, §13.3 C1, C3, C4, L19, L20 |
| D4 | **Accounts for minors from age 8**, opened and consented by a parent or guardian at level P2, who sets limits and approves transactions. At 18 the account becomes independent automatically. **No date of birth on-chain**; the date of birth is extracted from the document into the vault. | §4.8, §5.1, §6, §12 KP13, §13.3 C5, L15 to L18 |
| D5 | **The UBO threshold (F8) applies to public tokens.** For **closed tokens** (restricted holders, for example a tokenised farm) there is **no threshold**: every holder goes through KYC. | §9.2, L23 |
| F1 | **People without A or B: path O5** (document photo + liveness), **native app only**, manual review, **level P1**. Later O2 (CIN signed QR, once its key is confirmed) and O3 (Datavalid, RENAPER) after the legal audit. | §5.1, §13.1, §12 KP7 |
| F2 | Levels **P0** (no KYC: Wallet only), **P1** (O5, low limit), **P2** (A or B, then C), **P3** (P2 + source of funds, reviewed); **E1/E2** for entities. Numbers after the legal opinion. | §5.1 |
| F3 | **Passive authentication only: capped at P2.** P3 also needs active or chip authentication where the document supports it. | §3 H3, §5.1 |
| F4 | **Liveness always on the phone**; desktop hands off by QR to the app. | §3.1, §4, §5.1 |
| F5 | **No jurisdiction on-chain.** | §5.2, §5.3 |
| F6 | **PEPs accepted** with enhanced due diligence and senior approval. | §5.1 (P3), §8.4 |
| F7 | **No face template kept.** Duplicates are detected by a keyed HMAC of (scheme, country, document number) and of (name + date of birth). | §3 H8, §6.2 |
| F8 | **UBO threshold 25% by default, 10% for high-risk jurisdictions or structures**; always identify who controls in fact. Closed tokens: D5. | §9.2 |
| F9 | **Google and Apple IDs accepted as path A, capped at P2.** | §5.1 |
| F10 | **Ask ICAO** for commercial-use permission; use the BSI master list meanwhile. | §7.4 |
| F11 | **Solana Mobile build in the first release**; passport NFC there only after the hardware is confirmed. | §7.2, §7.3 |
| F12 | **Refused countries:** FATF "call for action" plus countries under comprehensive UN, US or EU sanctions, taken from official sources and reviewed by legal; **never hard-coded**. | §5.1, §8.1 |
| F13 | **Independent accounts from 18**; minors 8 to 17 under D4. | §5.1, §4.8 |

**Still open:** the numeric limits and periods (F2, K4); the **country of the vault (L8) is not
decided** (options: Brazil, the United States, a neutral country such as Switzerland; §6.4).

**F12 mechanics.** A table `restricted_jurisdictions` in the compliance configuration, filled by a job
that reads the FATF list of "High-Risk Jurisdictions subject to a Call for Action" and the official
sanctions programme pages of the UN, OFAC and the EU, stored with source, fetch time and a reviewer's
approval; a change goes live only after legal approves it. The code holds no country list. **NOT
CONFIRMED:** the exact official URLs and the machine-readable form of those lists (N35).

### 1.3 Goals

- **G1. Strong evidence first.** Identity comes from data signed by an issuing state (chip or
  government credential), never from a picture of a card when a signed source exists.
- **G2. Global data model.** No field is Brazilian by default; Brazil is one adapter among many.
- **G3. Minimal, provable data handling.** No personal data on-chain or in browser storage; biometric
  data processed in memory and deleted after the match (K8); every read of the vault logged.
- **G4. One identity per human.** A person verified once is recognised again (re-verification,
  recovery, a second device) without keeping a face template (F7: keyed HMACs of document and of name + date of birth).
- **G5. Screening that keeps up with the lists.** A sanctions designation reaches every affected
  account in hours, not days (Lei 13.810: "sem demora: imediatamente ou dentro de algumas horas",
  §2.1).
- **G6. Same login everywhere.** The KYC level travels in the Niara login session (unified-account
  §5.2) and on-chain in the SAS attestation; no app re-runs KYC.
- **G7. No paid cost before the legal audit** (K9); paid items are gated in §12.

### 1.5 Non-goals

- Choosing numeric limits (K4: founder), retention periods (legal audit) or the K2 open path (§13.1).
- Credit scoring, income verification for lending, or transaction monitoring rules beyond the
  triggers that move a user between levels (transaction monitoring is a separate design).
- Issuing our own verifiable credentials to users for use elsewhere (a later product question).
- KYC gating on EVM or Tempo contracts (T13 stays: apps gate by session).
- KYC or KYB for using Niara Wallet itself (D1): the Wallet stays open.
- Writing code, adding dependencies or changing configuration.

---

## 2. Regulatory map

Official sources only. Each row says what the source establishes for this design. **Whether Niara is
an obliged entity under each regime is itself a legal-audit question (§13.2, L1):** Niara Wallet is a
self-custodial smart wallet; the Exchange, the card escrow and SME may be custodial or intermediating
services. The map lists the duties that apply *if* Niara is in scope, so the design can meet them.

### 2.1 Brazil

| Instrument | What it establishes for this design | Source |
|---|---|---|
| **Resolução BCB 519/2025** | Authorisation process for virtual-asset service providers (SPSAVs); in force 2026-02-02. | BCB press note "BCB details rules on virtual assets" ([bcb.gov.br](https://www.bcb.gov.br/en/pressdetail/2639/nota)); BCB presentation of 10.11.2025 ([PDF](https://www.bcb.gov.br/conteudo/home-ptbr/TextosApresentacoes/AVs_mercado_cambio_%20e_capitais_coletiva1_10.11.25.pdf)) |
| **Resolução BCB 520/2025** | Constitution and operation of SPSAVs (intermediary, custodian, broker); extends to them obligations already applying to other institutions, including AML/CFT. A 2026 BCB vote proposes amendments (reporting periodicity; art. 91 start date 2026-11-06). | same press note; [Voto 108/2026–BCB](https://normativos.bcb.gov.br/Votos/BCB/2026108/Voto_do_BC_108_2026.pdf). **NOT CONFIRMED:** the consolidated text and the exact articles that apply Circular 3.978 to SPSAVs; whether the Voto 108/2026 changes were published. Check: [normativos.bcb.gov.br](https://www.bcb.gov.br/estabilidadefinanceira/buscanormas), search "Resolução BCB 520". |
| **Resolução BCB 521/2025** | Certain virtual-asset activities treated as foreign-exchange operations; reporting of these operations to the BCB. | same press note and presentation. **NOT CONFIRMED:** reporting start date (the presentation says May 2026). |
| **Circular BCB 3.978/2020** (as amended) | AML/CFT policy, internal risk assessment, **customer identification and qualification**, PEP rules, beneficial owner, monitoring, COAF reporting, record keeping. Facts used here: **art. 25**: the institution sets a minimum ownership threshold for beneficial owners, **not above 25%**, direct and indirect; **art. 24 §2**: a representative with de-facto control is also a beneficial owner; **art. 19**: qualification includes PEP status and the status of a PEP's representative, **family member or close associate**; **art. 27**: PEP definition, domestic and foreign; **art. 27 §5**: PEP status lasts **five years** after leaving the function; **art. 67**: KYC information kept **at least ten years from 1 January of the year after the relationship ends**. | [Circular 3.978, consolidated v5 (PDF)](https://normativos.bcb.gov.br/Lists/Normativos/Attachments/50905/Circ_3978_v5_P.pdf), [v3](https://normativos.bcb.gov.br/Lists/Normativos/Attachments/50905/Circ_3978_v3_P.pdf). **NOT CONFIRMED:** that v5 is the text in force today, and later amendments (a 2026 vote proposes COAF-reporting changes). Check the consolidated text on normativos.bcb.gov.br. |
| **Lei 9.613/1998** | Money-laundering law: obliged persons (art. 9), identification and records (art. 10), records kept **at least five years** from account closing or transaction, extendable by the competent authority (art. 10 §2), suspicious-activity reporting to COAF (art. 11). | [Planalto, compiled](https://www.planalto.gov.br/ccivil_03/leis/l9613compilado.htm). **NOT CONFIRMED** in this session: that art. 9 lists virtual-asset service providers after Lei 14.478/2022 ([Planalto](https://www.planalto.gov.br/ccivil_03/_ato2019-2022/2022/lei/l14478.htm), not read for this document). |
| **Lei 13.810/2019** | UN Security Council sanctions and committee designations have **immediate effect** in Brazil (art. 6); compliance "**sem demora**", defined as "**imediatamente ou dentro de algumas horas**", and **without prior notice to the person** (art. 9); attempted transfers and freezes are reported to the Ministry of Justice, the regulator and COAF (art. 11); freezing is not loss of ownership (art. 4); partial release for expenses (art. 28). | [Planalto](https://www.planalto.gov.br/ccivil_03/_ato2019-2022/2019/lei/l13810.htm); [official English translation, MJSP](https://www.gov.br/mj/pt-br/acesso-a-informacao/atuacao-internacional/legislacao-traduzida/lei-no-13-810-de-8-de-marco-de-2019_ingles_final-1.pdf) |
| Circular BCB 3.942/2019 and **Resolução BCB 44/2020** | BCB-authorised institutions must comply immediately with UNSC freezing measures; Resolução BCB 44/2020 sets the procedures, and the BCB has sanctioned institutions for not monitoring freeze orders under it. | [Circular 3.942](https://normativos.bcb.gov.br/Lists/Normativos/Attachments/50763/Circ_3942_v1_O.pdf); BCB sanction decision citing Res. 44 ([PE 247583](https://www.bcb.gov.br/conteudo/decap/DecisoesColegiadas/PE%20247583%20-%20Deboni%20DTVM.pdf)). **NOT CONFIRMED:** the current text of Res. BCB 44/2020 and whether it replaced Circular 3.942. Check normativos.bcb.gov.br. |
| COAF Resolução 31/2019 | Same duty for sectors supervised by COAF (relevant only if Niara falls under COAF rather than the BCB). | [MJSP news](https://www.gov.br/mj/pt-br/assuntos/noticias/collective-nitf-content-1560445147.93) |
| **LGPD, Lei 13.709/2018** | **Art. 5 II**: biometric data linked to a natural person is **sensitive personal data**. **Art. 11 II "a"**: sensitive data may be processed without consent for compliance with a **legal or regulatory obligation**. **Art. 11 II "g"**: without consent for **fraud prevention and the data subject's security in identification and authentication processes in electronic systems**. ANPD guidance: "g" is limited to that purpose, requires checking whether a non-sensitive means exists, and applies a balancing test. Also used here: art. 6 (purpose, necessity), art. 16 (deletion at end of processing, retention for legal obligation), art. 18 (data-subject rights), art. 37 (records of processing), **art. 38 (RIPD, the data protection impact report)**, art. 46 (security), art. 48 (incident notice). | [Planalto, compiled](https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709compilado.htm); [ANPD, Guia de legítimo interesse](https://www.gov.br/anpd/pt-br/centrais-de-conteudo/materiais-educativos-e-publicacoes/guia_legitimo_interesse.pdf/@@display-file/file). **NOT CONFIRMED:** the exact wording of art. 11 II "g" was read through the ANPD guide (the Planalto extract was truncated); re-read the Planalto text before quoting it. ANPD incident-notice rule (Resolução CD/ANPD 15/2024, deadline) **NOT CONFIRMED**: check [gov.br/anpd](https://www.gov.br/anpd). |
| Decreto 10.977/2022 (CIN) | The Carteira de Identidade Nacional carries a **QR code** that lets anyone check validity in the issuer's system and an **ICAO-standard machine-readable zone**; it uses the CPF as the number. No chip is mentioned. | [Planalto](https://www.planalto.gov.br/ccivil_03/_ato2019-2022/2022/decreto/d10977.htm) |

**Record retention vs data minimisation (question for the legal audit, L4).** Circular 3.978 art. 67
requires KYC information to be kept **ten years** after the relationship ends; Lei 9.613 art. 10 §2
sets **five years** as the legal floor. LGPD art. 6 III (necessity) and K8 (no biometric template after
the match) push the other way. Open: (a) whether the selfie frames, the chip portrait (DG2) or the
mdoc portrait are "informações coletadas nos procedimentos destinados a conhecer os clientes" that
art. 67 requires keeping, or whether the verification **result** (who verified, when, how, scores,
document data) is enough; (b) whether the retention clock for a self-custodial wallet user starts at
account closure; (c) whether the duty exists at all if Niara is not an SPSAV (L1). Until answered, the
design keeps **no** biometric data after the match and keeps the textual and cryptographic evidence
(§6.3), and the retention column of §6.2 says **[LEGAL]**.

### 2.2 United States

| Instrument | What it establishes | Source |
|---|---|---|
| BSA / FinCEN **Customer Identification Program** (banks: 31 CFR 1020.220) | Minimum data before opening an account: **name, date of birth (individuals), address, identification number** (a TIN for US persons; for non-US persons a passport number and country, or another government document with a photo). Verification by **documents** or **non-documentary** means. | [FinCEN Federal Register notice (2015)](https://www.fincen.gov/system/files/federal_register_notice/Customer_Identification_Programs.pdf); rule text at [eCFR 31 CFR 1020.220](https://www.ecfr.gov/current/title-31/subtitle-B/chapter-X/part-1020/subpart-B/section-1020.220) (not read for this document) |
| Money services businesses (31 CFR 1022.210) | AML program for MSBs, including verifying customer identification. **NOT CONFIRMED** (no official text returned). Check [eCFR 31 CFR 1022.210](https://www.ecfr.gov/current/title-31/subtitle-B/chapter-X/part-1022/subpart-B/section-1022.210). Whether a self-custodial wallet provider is an MSB is a legal-audit question (FinCEN's 2019 guidance on convertible virtual currency, FIN-2019-G001, not read for this document). |
| **CDD rule** (31 CFR 1010.230) | Legal-entity customers: identify individuals owning **25% or more** and **one control person**, with name, DOB, address and SSN or other government ID number. | [FinCEN CDD FAQs](https://www.fincen.gov/resources/statutes-and-regulations/cdd-rule-faqs) |
| Corporate Transparency Act, BOI | Since the interim final rule of March 2025, **US-formed companies and US persons are exempt** from BOI reporting; only foreign companies registered to do business in a US state remain reporting companies. FinCEN's BOI database is therefore not a source for US UBOs. | [FinCEN news release](https://www.fincen.gov/news/news-releases/fincen-removes-beneficial-ownership-reporting-requirements-us-companies-and-us); [IFR Q&A](https://www.fincen.gov/boi/ifr-qa) |
| SSN | **Founder rule (K5): never accepted as an identity document.** The CIP may still require a TIN as an *identification number* for a US person; collecting a TIN as a data field (not as proof of identity) is a legal-audit question (L7). | — |
| State biometric privacy laws | Illinois BIPA (740 ILCS 14) requires written consent and a public retention schedule for biometric identifiers. **NOT CONFIRMED** (not read): check [ilga.gov, 740 ILCS 14](https://www.ilga.gov/legislation/ilcs/ilcs3.asp?ActID=3004). Other states may have similar laws; list for the legal audit. |

### 2.3 European Union

| Instrument | What it establishes | Source |
|---|---|---|
| **AMLR, Regulation (EU) 2024/1624** | Single rulebook. **Applies from 10 July 2027** (some obliged entities from 10 July 2029). Brings crypto-asset service providers into scope; prohibits anonymous crypto-asset accounts. Beneficial ownership by **25%** of shares, voting rights or other ownership interest (recital 22); the Commission is to assess lowering it (recital 165). | [EUR-Lex](https://eur-lex.europa.eu/eli/reg/2024/1624/oj/eng). **NOT CONFIRMED:** the operative article numbers for the 25% rule and for obliged entities' access to BO registers; which entities the 2029 exception covers. Check the articles on beneficial ownership in the EUR-Lex text. |
| AMLD6, Directive (EU) 2024/1640; AMLA, Regulation (EU) 2024/1620; Transfer of Funds Regulation (EU) 2023/1113; MiCA, Regulation (EU) 2023/1114 | Member-State registers and FIUs (AMLD6); the EU supervisor (AMLA); travel rule for crypto-asset transfers (TFR); CASP authorisation (MiCA). | [2024/1640](https://eur-lex.europa.eu/eli/dir/2024/1640/oj/eng), [2024/1620](https://eur-lex.europa.eu/eli/reg/2024/1620/oj/eng), [2023/1113](https://eur-lex.europa.eu/eli/reg/2023/1113/oj/eng), [2023/1114](https://eur-lex.europa.eu/eli/reg/2023/1114/oj/eng) (none read for this document; **NOT CONFIRMED** beyond their titles) |
| CJEU C-37/20 and C-601/20 (22 Nov 2022) | Public access to beneficial-ownership registers under Directive 2018/843 is **invalid**; persons with a legitimate interest (press, civil society working against money laundering) may have access. EU BO registers are not open data. | [CJEU press release 188/22](https://curia.europa.eu/site/upload/docs/application/pdf/2022-11/cp220188en.pdf) |
| **GDPR, Regulation (EU) 2016/679** | Biometric data for the purpose of uniquely identifying a person is a special category (art. 9(1)); processing needs an art. 9(2) condition; DPIA (art. 35); data protection by design (art. 25). | [EUR-Lex](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng) (not read for this document) |
| eIDAS 2, Regulation (EU) 2024/1183 | European Digital Identity Wallets: a future source for path A in the EU. **NOT CONFIRMED:** wallet availability dates per Member State and their presentation protocol (OpenID4VP and/or ISO mdoc). Check [EUR-Lex](https://eur-lex.europa.eu/eli/reg/2024/1183/oj/eng) and the Commission's EUDI pages. |

### 2.4 Argentina

| Instrument | What it establishes | Source |
|---|---|---|
| Ley 25.246 (as amended by Ley 27.739) | AML law; PSAVs are obliged persons; Ley 27.739 created the PSAV registry at the CNV. | [UIF news](https://www.argentina.gob.ar/noticias/normativa-uif-para-proveedores-de-servicios-de-activos-virtuales); [CNV registry news](https://www.argentina.gob.ar/noticias/inicio-de-registracion-para-los-proveedores-de-servicios-de-activos-virtuales) |
| **Resolución UIF 49/2024** | Minimum AML/CFT requirements for PSAVs: due diligence at the start of and during the relationship and for occasional transactions; **reinforced, medium or simplified** due diligence by risk; high-risk files updated **at least yearly**. | [Text (argentina.gob.ar)](https://www.argentina.gob.ar/normativa/nacional/norma-397597/texto); [Boletín Oficial](https://www.boletinoficial.gob.ar/detalleAviso/primera/305109/20240325) |
| CNV Resolución General 994/2024 | Registry of PSAVs, including foreign PSAVs operating in Argentina. A later modification exists; its content is **NOT CONFIRMED**. | CNV registry news (above) |
| **Resolución UIF 112/2021** | Beneficial owner: a natural person holding **at least 10%** of capital or voting rights, or exercising final control by other means; fallback to the person in charge of management or representation. | [Text](https://www.argentina.gob.ar/normativa/nacional/resoluci%C3%B3n-112-2021-355684/texto) |
| New DNI (Disposición RENAPER 1255/2023, amended by 55/2026) | A polycarbonate card with a **contactless chip** and a QR code that allow electronic validation of the document. Older DNIs stay valid until expiry. | [Nuevo DNI electrónico](https://www.argentina.gob.ar/interior/dni/nuevo-dni-electronico); [Disposición 1255/2023](https://www.argentina.gob.ar/normativa/nacional/norma-394189/actualizacion); [Disposición 55/2026](https://www.argentina.gob.ar/normativa/nacional/norma-422841/texto). **NOT CONFIRMED:** that the chip follows ICAO 9303 (LDS, SOD, passive authentication) and that Argentina's CSCA is in a usable master list. Check: read a real card in KP7 and look for Argentina in the BSI master list (§7.4). |
| RENAPER SID | Identity validation against RENAPER: document photo and/or selfie with random gestures compared with RENAPER's records. | [SID FAQ](https://www.argentina.gob.ar/sid/preguntasfrecuentes); [SID process](https://www.argentina.gob.ar/sid/proceso-de-verificacion). Access terms and price **NOT CONFIRMED**. |
| Ley 25.326 (personal data) | Argentina's data protection law. **NOT CONFIRMED** (not read): check [argentina.gob.ar/normativa](https://www.argentina.gob.ar/normativa). |
| PEP rules (UIF) | **NOT CONFIRMED:** the UIF resolution in force that defines PEPs. Check the [UIF resolutions page](https://www.argentina.gob.ar/uif/normativa/resoluciones). |

### 2.5 Standards and platform rules used throughout

| Topic | Fact | Source |
|---|---|---|
| W3C Digital Credentials API | `navigator.credentials.get({ digital: { requests: [...] } })`; protocol identifiers include `openid4vp` and `org-iso-mdoc` (ISO/IEC 18013-7 Annex C). | [W3C Digital Credentials](https://www.w3.org/TR/digital-credentials/); [Chrome blog](https://developer.chrome.com/blog/digital-credentials-api-shipped) |
| Chrome | Enabled by default from **Chrome 141** (stable 2025-09-30); presentation through Android's credential system; needs a wallet that supports the API. | [Chrome 141 notes](https://developer.chrome.com/release-notes/141); Chrome blog above |
| Safari | **Safari 26.0** (2025-09-15) supports the API with `org-iso-mdoc` (ISO/IEC 18013-7 Annex C); the server builds and **signs** the request, the encrypted response is decrypted and validated on the server; **not supported in WKWebView**; Safari 27 renamed `DigitalCredentialRequest` to `DigitalCredentialGetRequest`. | [WebKit blog](https://webkit.org/blog/17431/online-identity-verification-with-the-digital-credentials-api/); [Safari 26 notes](https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes); [WebKit: Safari 27](https://webkit.org/blog/18325/webkit-features-for-safari-27-0/) |
| Firefox | Mozilla's standards position is **negative** (issue #1003); Firefox does not ship the API. | [mozilla/standards-positions #1003](https://github.com/mozilla/standards-positions/issues/1003) |
| Apple: signing certificate for web requests | A website gets the request-signing certificate by submitting a CSR to **Apple Business Connect**. | [WWDC25 "Verify identity documents on the web"](https://developer.apple.com/videos/play/wwdc2025/232/); [Verify with Wallet](https://developer.apple.com/wallet/get-started-with-verify-with-wallet/). **NOT CONFIRMED:** whether a Brazilian company can register, and any cost. |
| ISO/IEC 18013-5 / TS 18013-7 | 18013-5 is the mDL base standard; **TS 18013-7:2025** (edition 2, May 2025) adds online presentation and normative **Annex C, Digital Credentials API retrieval**; edition 3 is in drafting. ISO announced free read-only access to the 18013 and 23220 series (Sept 2026). | [ISO TS 18013-7:2025](https://www.iso.org/standard/91154.html); [ISO 18013-5](https://www.iso.org/standard/69084.html) (not read); [ISO news](https://www.iso.org/news/2026/09/digital-identity-standards-freely-accessible-worldwide) |
| OpenID4VP | **OpenID for Verifiable Presentations 1.0 is Final** (approved 2025-07-10). | [Spec](https://openid.net/specs/openid-4-verifiable-presentations-1_0.html); [approval](https://openid.net/openid-for-verifiable-presentations-1-0-final-specification-approved/) |
| Apple Wallet IDs | US driver's licences/state IDs from **participating states** (12 states and Puerto Rico in Nov 2025); **Digital ID** created from a **US passport** (iOS 26.1+, iPhone 11+), which Apple says is not a replacement for a passport. | [Apple Support 123719](https://support.apple.com/en-us/123719); [Apple Newsroom, Nov 2025](https://www.apple.com/newsroom/2025/11/apple-introduces-digital-id-a-new-way-to-create-and-present-an-id-in-apple-wallet/). **NOT CONFIRMED:** current state list (check [learn.wallet.apple/id](https://learn.wallet.apple/id)); who signs the Digital ID (Apple or the US State Department). |
| Google Wallet IDs | mDL states listed with production IACA certificates (Arizona, Arkansas, California, Colorado, Georgia, Iowa, Maryland, Montana, New Mexico, North Dakota, Ohio, Puerto Rico); **ID pass** from a passport, issued by **Google**, "not a government document", with IACA entries for the **US, Brazil, Singapore, Taiwan and the UK**. | [Supported issuers and IACA certs](https://developers.google.com/wallet/identity/verify/supported-issuers-iaca-certs); [ID pass help](https://support.google.com/wallet/answer/15284332?hl=en); [DL help](https://support.google.com/wallet/answer/12436402?hl=en) |
| ICAO 9303 | eMRTD: BAC/PACE access, Document Security Object (SOD), passive authentication against the issuing state's CSCA, active/chip authentication. | [ICAO Doc 9303](https://www.icao.int/publications/pages/publication.aspx?docnum=9303) (not read for this document; the 8th edition is the reference) |
| ICAO master list | CSCA certificates from PKD members, downloadable from the ICAO site, **for personal or organisational non-commercial use** unless ICAO gives written permission; downloads are manual. | [ICAO master list](https://www.icao.int/icao-pkd/icao-master-list); [download terms](https://download.pkd.icao.int/); [ICAO PKD FAQ](https://www.icao.int/icao-pkd/frequently-asked-questions) |
| BSI (Germany) master list | German CSCA master list: DER certificates in a ZIP; version of 2026-10-01 lists **609 CSCA and link certificates from 119 countries or issuers**; **commercial use allowed** if not used for advertising and not suggesting cooperation with the BSI. | [BSI master list](https://www.bsi.bund.de/SharedDocs/Downloads/DE/BSI/ElekAusweise/CSCA/GermanMasterList.html); [BSI CSCA](https://www.bsi.bund.de/EN/Themen/Oeffentliche-Verwaltung/Elektronische-Identitaeten/Public-Key-Infrastrukturen/CSCA/csca.html) |
| ISO/IEC 30107-3:2023 | PAD testing and reporting (APCER, BPCER); attacks **at the capture device**. NIST SP 800-63A-4 requires PAD tests to conform to it. | [ISO 30107-3](https://www.iso.org/standard/79520.html); [NIST SP 800-63A-4](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-63A-4.pdf) |
| Injection attacks (CEN/TS 18099) | ENISA describes injection attack detection as a separate, still incomplete standardisation area (CEN TC 224). NIST SP 800-63A-4 (final, July 2025) recommends passive forged-media detection, **authenticated capture sensors or device attestation**, and combined active/passive PAD against injection. | [ENISA Remote ID Proofing Good Practices](https://www.enisa.europa.eu/sites/default/files/2024-11/Remote%20ID%20Proofing%20Good%20Practices_en_0.pdf); NIST SP 800-63A-4. **NOT CONFIRMED:** CEN/TS 18099's publication status and content (not read). Check [CEN-CENELEC standards search](https://standards.cencenelec.eu). |

### 2.6 Adding a country

A country enters through an **adapter** (§6.1) and a **regulatory row** in this section. Checklist,
each item with an official source or a NOT CONFIRMED mark:

1. Identity documents in use, and for each: chip (ICAO 9303 or not), digital credential (mdoc or
   OpenID4VP; which wallet; issuer certificates published where?), QR or barcode signatures.
2. Is the country's CSCA in the BSI master list (§7.4)? Is its IACA certificate published?
3. National identifier schemes and their validation rules (check digits, formats).
4. AML law, the supervisor, CDD tiers, PEP definition, UBO threshold, record retention.
5. Sanctions lists issued by the country (if any) and their official URLs.
6. Data protection law: biometric category, legal bases, cross-border transfer rules, breach notice.
7. Company registry and UBO register: access, format, cost (§9).
8. Store availability of the Niara app in the country (App Store, Google Play, dApp Store).

The adapter ships behind a feature flag and goes live only after the legal audit signs the row.

---

## 3. Threat model

Each row: the attack, the mitigation in this design, and the **residual risk** that remains.

| # | Threat | Mitigation | Residual risk |
|---|---|---|---|
| H1 | **Forged or altered physical document** | Step 1 never relies on a picture when a signed source exists: A (issuer-signed mdoc) or B (chip, passive authentication: every data group hash checked against the SOD, SOD signature against a DSC chained to a CSCA from the master list, §7.4). A photo of a document is only a supplement (K2). | Path for people without A or B (§13.1) has no cryptographic anchor. Compromised issuing-state PKI (out of our control). |
| H2 | **Altered chip data** | Passive authentication detects any change to DG1 (MRZ data) or DG2 (portrait): hashes mismatch the signed SOD. | None beyond PKI compromise. |
| H3 | **Cloned chip** (a copy of the data onto another chip) | Passive authentication alone does **not** detect a clone. Require **chip authentication** (CA, part of PACE-CAM or EAC) or **active authentication** (AA, DG15) where the chip supports them; record which ran. Face match (C) against DG2 means the clone is only useful to the person in the portrait. | Old passports without AA/CA: a clone of someone else's data still fails C unless combined with a deepfake (H6). Per F3, a "PA only" verification is capped at P2 (§5.1). |
| H4 | **Stolen or shared digital credential** (A) | mdoc **device authentication** proves the response came from the device holding the credential key; the holder's wallet unlocks with the device's biometric or PIN; C matches the live face to the mdoc portrait. Session transcript binds the response to our request (nonce, origin). | A credential presented by its real holder under coercion. A wallet bug that releases presentations without user verification (platform risk). |
| H5 | **Presentation attacks** on the selfie (photos, screens, masks; ISO/IEC 30107-3) | Passive PAD plus an active challenge; **screen-colour challenge** (K10, §7.6): the screen flashes a server-chosen random colour sequence and the reflection on the face must match; tests against an internal attack set with APCER/BPCER reported per ISO/IEC 30107-3 (KP6); an accredited lab test after the legal audit (§10). | High-quality 3D masks; PAD error rates are never zero. Thresholds trade fraud for false rejects (BPCER) and are tuned with the manual review queue. |
| H6 | **Injection attacks**: virtual cameras, emulators, hooked camera APIs, replayed or synthetic (deepfake) video (CEN/TS 18099 scope) | **C runs only in the native app** (F4; desktop hands off by QR), with device attestation (Apple App Attest; Google Play Integrity), detection of emulators, debuggers, hooking frameworks and virtual camera drivers; frames signed per session; the screen-colour challenge is unpredictable, so a pre-rendered video cannot match it; passive forged-media detection on the server (NIST SP 800-63A-4 recommendations, §2.5). | A rooted or jailbroken device that defeats attestation; real-time deepfakes that also render the colour reflections. A web capture would be far weaker (table below), which is why F4 excludes it. Device attestation availability on the Solana Seeker is **NOT CONFIRMED** (§7.3). |
| H7 | **Account takeover after KYC** (stolen session, new device added by an attacker, social engineering of support) | KYC binds the **person** to the account, not a device. Sensitive changes (new passkey, raising limits, the external exit key, changing payout destinations) need a passkey on an existing device; **recovery without any existing device requires re-running step 1 + C** and matching the identity to the stored person record (document keys, §6.3), never a support override. A login session never moves funds (unified-account §5.2). | A user who hands over their device and face. Re-verification cost for honest users who lose every device. |
| H8 | **Synthetic identities** (invented people) | Synthetic identities fail A and B: no issuing state signed them. Uniqueness keys (F7: keyed HMAC of (scheme, country, document number) and of (name + date of birth), §6.2) stop one real document from opening several accounts. | Fraudulently obtained genuine documents (a real chip with a fake identity, issued by a corrupt office); no defence beyond screening and monitoring. Without a face template we cannot detect **one face with several genuine documents** (for example two nationalities); this is the cost of K8 and F7, accepted by the founder. |
| H9 | **Insider access to the vault** | Envelope encryption with per-record data keys; the key-encryption key in a KMS/HSM the application cannot export; the review console decrypts **one record per justified request**, with the reason logged; bulk export needs two people (four-eyes); hash-chained audit log anchored daily on Solana (unified-account T20); roles from unified-account §8 extended (`compliance-reviewer`, `compliance-lead`); production database access only through break-glass with alerts. | A compliance reviewer reading the records they are allowed to read and copying them by hand (detectable in the log, not preventable). KMS operator compromise (provider risk). |
| H10 | **Issuer key of the SAS attestation stolen** | As unified-account E11: separate issuer key, multisig credential authority, expiry, programs trust only Niara's credential. Plus: the issuer service signs only for a `verification_id` whose decision record exists in the vault, and a daily reconciliation compares on-chain attestations with vault decisions. | Window between theft and rotation. |
| H11 | **Screening evasion** (name spelling, transliteration, aliases) | Matching on normalised and transliterated names, aliases from the lists, date of birth and document numbers as discriminators (§8.3); identity data comes from the chip or the mdoc, not typed by the user. | Designated persons using genuine documents under another name. |
| H12 | **Data leak through the client** | No personal data in `localStorage`, `sessionStorage`, IndexedDB, cookies or caches (K8); native capture streams frames over TLS and keeps them only in memory; native capture holds frames in memory and never writes them to disk or photo library; a CI check scans the built web bundle for writes of personal fields to storage (KP1). | A compromised device. |
| H13 | **Leak through the chain** | SAS attestation holds only level, version and expiry (option: a coarse jurisdiction class, §5.3). No hashes of identifiers on-chain (a hash of a CPF can be reversed by enumeration). | The attestation itself shows that a wallet passed Niara KYC (disclosed to the user before KYC, as unified-account §5.5). |

### 3.1 Web capture vs native capture

| Property | Web (browser) | Native app (iOS, Android, Seeker) |
|---|---|---|
| Path A (digital credential) | **Yes** where the browser supports the Digital Credentials API: Chrome 141+ (with a supporting Android wallet), Safari 26+ (mdoc). Not Firefox. Not inside WKWebView. | Yes through the platform APIs (Apple IdentityDocumentServices / Verify with Wallet; Android Credential Manager). |
| Path B (passport chip) | **No.** Web NFC in Chrome for Android handles NDEF messages only, not the ISO-DEP APDUs BAC/PACE need; iOS has no Web NFC. (Web NFC spec: [w3c.github.io/web-nfc](https://w3c.github.io/web-nfc/), not read for this document; **NOT CONFIRMED** that no browser exposes ISO-DEP.) | **Yes**: Core NFC `NFCTagReaderSession` with ISO 7816 tags; Android `IsoDep` (§7.2). |
| Device attestation | None usable from a page. | App Attest (iOS), Play Integrity (Android with Google Play services). |
| Injection resistance | **Weak.** `getUserMedia` accepts virtual cameras; the page cannot tell a virtual camera from a real one; browser extensions and DevTools can replace frames. | **Stronger**: direct camera APIs, attestation, emulator and hook detection. Not absolute on rooted devices. |
| Screen as light (K10) | A full-screen white page; the page **cannot raise screen brightness**. | Can raise brightness for the capture screen and restore it after. |
| Distribution and update | Instant. | Store review; dApp Store builds signed with a separate key (§7.3). |

**Consequence (F4, decided):** step C runs **only in the native app**. A desktop session hands off with
a QR code ("continue on your phone"); the app does B or A and C. Path A on the web (desktop Chrome with
a phone wallet, Safari with Apple Wallet) may still provide step 1, but its step C runs in the app.
The web column above stays as the reason for this rule, and for keeping O5 (document photo) native only.

---

## 4. Flows

**Time target (D1).** Account opening for Exchange, Register and SME is designed to take **at most 10
minutes**: no more than about 3 minutes for step 1 (a credential share or a chip read), 1 to 2 minutes for
liveness, the rest for declarations (D2). Anything that cannot finish inside that time (manual review of
O5, KYB documents, a screening hit) does not hold the user back: they receive a **provisional P1**
(§13.3 C2, L22) and the rest finishes afterwards. Niara Wallet itself needs none of this (D1).

Participants used below: **User**, **App** (native Niara app), **Web** (wallet.niaraglobal.com),
**KYC** (Niara KYC service, server), **Vault** (encrypted store), **Screen** (screening service),
**Rev** (compliance reviewer), **Issuer** (SAS issuer service), **Chain** (Solana). All server calls
are authenticated by the Niara login session; capture sessions get a single-use `verification_id`.

### 4.1 Natural person, A → C (digital credential, then liveness and face match)

```mermaid
sequenceDiagram
  participant User
  participant App
  participant KYC
  participant Vault
  participant Screen
  participant Issuer
  participant Chain
  User->>App: Start verification
  App->>KYC: start(account_id) 
  KYC-->>App: verification_id, nonce, signed mdoc request (org-iso-mdoc / openid4vp)
  App->>User: Platform sheet: share name, birth date, nationality, portrait, document number, expiry
  User-->>App: Approves in wallet (device biometric)
  App->>KYC: Encrypted mdoc response
  KYC->>KYC: Decrypt, check issuer chain to IACA trust list, MSO digests, validity, device auth over session transcript, nonce
  KYC->>KYC: Keep portrait in memory only
  KYC-->>App: Step 1 ok, start liveness (random colour sequence seed)
  App->>User: Liveness capture, screen as light (K10)
  App->>KYC: Attested frame stream + attestation token
  KYC->>KYC: PAD, injection checks, colour-challenge check, face match vs mdoc portrait
  KYC->>KYC: Delete portrait and frames, keep scores and model versions
  KYC->>Vault: Person record (encrypted), evidence record, uniqueness keys
  KYC->>Screen: Screen(person)
  Screen-->>KYC: clear / possible match / PEP
  alt clear
    KYC->>Issuer: issue(level, expiry, wallet PDA)
    Issuer->>Chain: Create SAS attestation
    KYC-->>App: Verified, level Pn
  else possible match or PEP
    KYC-->>App: In review (no reason given, §4.5)
  end
```

### 4.2 Natural person, B → C (passport chip, then liveness and face match)

```mermaid
sequenceDiagram
  participant User
  participant App
  participant KYC
  participant Vault
  participant Screen
  participant Issuer
  User->>App: Start verification with passport
  App->>User: Scan MRZ with camera (or type it) for BAC/PACE keys
  User->>App: Holds passport to phone
  App->>App: PACE (or BAC if PACE absent), read EF.COM, EF.SOD, DG1, DG2, DG14, DG15
  App->>App: Chip authentication (DG14) or active authentication (DG15) with a server nonce, if present
  App->>KYC: Raw SOD, DG1, DG2, DG14/DG15, AA/CA transcript, attestation token
  KYC->>KYC: Passive authentication: DG hashes vs SOD, SOD signature vs DSC, DSC vs CSCA (master list) and CRL
  KYC->>KYC: Verify AA signature over nonce or CA result, record "PA only" if neither
  KYC-->>App: Step 1 ok, start liveness
  App->>KYC: Liveness frames (as 4.1)
  KYC->>KYC: PAD, injection, colour challenge, face match vs DG2
  KYC->>KYC: Delete DG2 image and frames
  KYC->>Vault: Person record, evidence (SOD hash, DSC/CSCA ids, PA/AA/CA results)
  KYC->>Screen: Screen(person)
  Screen-->>KYC: result
  KYC->>Issuer: issue or hold for review (as 4.1)
```

Notes: the MRZ is read by the camera on the device only to derive the access key; the MRZ image is not
sent. Raw DG2 is sent to the server because the face match runs server-side (§7.5 explains why), and is
deleted after the match.

### 4.3 Legal entity (KYB)

```mermaid
sequenceDiagram
  participant Rep as Representative
  participant Web
  participant KYC
  participant Reg as Registries
  participant Vault
  participant Screen
  participant Rev
  participant Issuer
  Rep->>Web: Start company verification (country, registry number, LEI if any)
  Web->>KYC: start_entity
  KYC->>Reg: Fetch entity record (registry adapter), GLEIF record and Level 2 parents
  Reg-->>KYC: Legal name, status, address, officers, owners (where published)
  KYC->>KYC: Build ownership graph, compute effective ownership, apply threshold (lowest applicable, §9.2)
  KYC-->>Web: Owners above threshold, controllers, representatives to verify, documents still needed
  Rep->>Web: Upload articles, minutes, powers of attorney (where the registry lacks them)
  Web->>KYC: Documents (encrypted at rest)
  KYC-->>Rep: Invite links for each UBO and representative
  Note over KYC: Each person completes 4.1 or 4.2 in the app and is linked to the entity record
  KYC->>Screen: Screen entity, UBOs, representatives
  KYC->>Rev: Review: graph, signing powers, screening, documents
  Rev-->>KYC: Approve E1, request more, or reject (reason recorded)
  KYC->>Vault: Entity record, graph, decision
  KYC->>Issuer: issue(E-level, expiry, entity wallet PDA)
```

### 4.4 Re-verification and expiry

```mermaid
sequenceDiagram
  participant Sched as Scheduler
  participant KYC
  participant User
  participant Issuer
  participant Chain
  Sched->>KYC: Daily: attestations expiring in 30 days, documents expiring, periodic refresh due, level triggers hit
  KYC->>User: Notice in app and email (no personal data in the message)
  User->>KYC: Re-run step 1 (+ C), or update declarations (P2)
  alt done before expiry
    KYC->>Issuer: Close old attestation, issue new one with new expiry
  else not done
    Issuer->>Chain: Attestation expires (no action needed) or is closed
    KYC->>User: Level drops, regulated features off, wallet and independent exit stay usable
  end
```

Expiry never blocks the user's own funds in the self-custodial wallet: only the features that check
the attestation (Register, Exchange, SME, card) stop.

### 4.5 Failure and manual review

```mermaid
sequenceDiagram
  participant App
  participant KYC
  participant Rev
  participant User
  App->>KYC: Step result fails (PA invalid, AA fails, PAD fail, face mismatch, screening hit)
  alt technical failure (NFC timeout, low light, network)
    KYC-->>App: Retry with guidance (max N attempts per day)
  else risk failure
    KYC->>Rev: Case with evidence summary (no raw biometrics kept)
    KYC-->>User: "We need more time to review" (no reason that tips off, Lei 13.810 art. 9)
    Rev->>KYC: Decision: approve, request a new capture, reject, or escalate
    KYC->>User: Outcome, on reject, appeal link
  end
```

A sanctions match is handled by §8.5 and never tells the user why before the authorities are informed.

### 4.6 Appeal

```mermaid
sequenceDiagram
  participant User
  participant KYC
  participant Lead as Compliance lead
  User->>KYC: Appeal (free text, optional new documents) within the appeal window
  KYC->>Lead: Case assigned to someone who did not decide it
  Lead->>KYC: Uphold, overturn, or ask for a new verification
  KYC->>User: Written answer with the reason, except where the law forbids giving it
  Note over User,KYC: LGPD art. 18 rights (access, correction, review of automated decisions under art. 20) are answered in the same channel
```

LGPD art. 20 (review of decisions taken solely by automated processing) applies to automatic rejects;
every automatic reject is therefore reviewable by a person on request. (Art. 20 read in the compiled
law, link in §2.1.)

---

### 4.7 Freeze on a legal order (D3)

Niara never freezes on its own initiative. A freeze starts from an **order** and ends with a record.

```mermaid
sequenceDiagram
  participant Body as Ordering body
  participant Comp as Compliance lead
  participant Legal as Legal counsel
  participant Msig as Niara multisig
  participant Issuer as Stablecoin issuer
  participant Chain
  Body->>Comp: Order received through a published channel (UN list under Lei 13.810, COAF, Receita Federal, court)
  Comp->>Legal: Authenticate the order and its power (L19, L20)
  Legal-->>Comp: Valid, scope, deadline
  alt UN sanctions under Lei 13.810 (immediate effect)
    Note over Comp: Treated as an order by operation of law, no further decision needed
  end
  Comp->>Comp: Hash the order text and metadata, store it in the vault
  alt token issued in the Niara ecosystem
    Comp->>Msig: Freeze proposal with the order hash
    Msig->>Chain: Freeze executed WITHOUT timelock, order hash recorded on-chain (C1)
  else USDT, USDC, EURC, BRS
    Comp->>Issuer: Forward the authenticated order (agreement L20)
    Issuer->>Chain: Freeze by the issuer
  end
  Comp->>Chain: Close the SAS attestation (Exchange, Register, SME, charges refuse the wallet)
  Comp->>Comp: Stop sponsored services, report to authorities, keep the trail
  Note over Msig,Chain: Unfreeze and every other change go WITH the timelock
```

Blocking access (attestation, sponsorship, charges, connector) always accompanies a freeze (D3). The
Wallet's terms and each token's terms say this **before** first use (C4). Niara cannot freeze a
stablecoin balance itself; it only forwards the order and blocks its own services.

### 4.8 Minor's account under a guardian (D4)

```mermaid
sequenceDiagram
  participant G as Guardian
  participant App
  participant KYC
  participant Vault
  participant Prog as Wallet program
  G->>App: Add a minor (8 to 17)
  G->>KYC: Guardian verifies to P2 (flows 4.1 or 4.2)
  G->>KYC: Proof of the guardian link (birth certificate, custody or guardianship decision, L16)
  KYC->>KYC: Extract the minor's date of birth from the document into the vault (never on-chain)
  KYC->>Vault: Minor record, guardian link, evidence, consent
  G->>Prog: Passkey signs: guardian role for the minor's wallet, limits, approval rule
  Note over Prog: The guardian role holds no date of birth
  loop each transaction above the limits
    Prog-->>G: Approval request
    G->>Prog: Guardian approves with the passkey
  end
  KYC->>KYC: Scheduler in the vault: the minor turns 18
  KYC->>Prog: Release of the guardian role through the mechanism of L18
  KYC->>KYC: The adult runs their own verification before using Exchange, Register or SME
```

The on-chain release at 18 must not reveal the date of birth in advance. Options for L18: (a) the KYC
service signs a `release_guardian` instruction when the scheduler fires (the date of release appears
on-chain only when it happens); (b) an expiry stored on-chain (reveals the date of birth within a day:
rejected by D4 unless legal says otherwise); (c) the guardian signs the release (not automatic). The
design takes (a), which depends on a Niara-held authority in the Wallet program: an audit item and a
self-custody tension (§13.3 C5).

---

## 5. Verification levels and the SAS attestation

### 5.1 Levels (K4)

Limits are **founder decisions**; they appear as placeholders `[FD-...]`.

| Level | For | Requirements | Unlocks | Limits | Validity |
|---|---|---|---|---|---|
| **P0 No KYC** | person | Passkey only (login). | **Niara Wallet only**: create the wallet, send, receive, pay charges (D1). No Exchange, Register, SME or merchant charges. | `[FD-P0-*]` (wallet-level, if any) | — |
| **P1 Identity (document photo)** | person | **O5 (F1):** document photo + liveness, **native app only**, **manual review**; sanctions clear, PEP screened. Also the **provisional P1** granted while a review or KYB is pending (§13.3 C2). | Low limit: Register basic records, Exchange and SME at the lowest limits, merchant charges as a sole trader at the lowest limit. | `[FD-P1-daily]`, `[FD-P1-monthly]`, `[FD-P1-balance]` | `[FD-P1-validity]` months; provisional P1 `[FD-P1-prov]` days |
| **P2 Customer due diligence** | person | **A or B, then C** (liveness and face match in the app). Google and Apple IDs count as A but stay capped at P2 (F9); passive-authentication-only chips stay capped at P2 (F3). Plus the **self-certification of D2**: declared address, the countries where income tax is filed and the tax identification number for each country (no proof of address), occupation, purpose of the relationship, declared financial capacity (field list to confirm, L2, L21). **Minors 8 to 17:** the guardian is at P2 and consents (D4). | Exchange; SME investing; merchant charges; higher caps; **minors' accounts under a guardian** (D4). | `[FD-P2-*]` | `[FD-P2-refresh]` months, sooner if risk rises |
| **P3 Enhanced due diligence** | person | P2 + **source of funds or wealth evidence**, reviewed and approved by a senior compliance officer; **mandatory for PEPs** (F6: accepted, with enhanced due diligence and senior approval), high-risk jurisdictions and high-risk scores. Needs **active or chip authentication** where the document supports it (F3), and a document that is not a Google/Apple ID (F9). | Above P2 caps; PEP accounts. | `[FD-P3-*]` | `[FD-P3-refresh]` months (Argentina high-risk: at most 12 months, UIF 49/2024) |
| **E1 Entity verified** | entity | Registry identity, ownership graph to the threshold (§9.2), every UBO and representative at P2 (or P1 where the entity is on a provisional basis), proof of signing powers, screening of entity and persons, manual approval. | Merchant charges as a company, SME issuer, Register as an entity. | `[FD-E1-*]` | `[FD-E1-refresh]` months |
| **E2 Entity enhanced** | entity | E1 + financial statements or source of funds, P2 for every representative and P3 where the entity is high-risk, manual approval. | Above E1 caps; Exchange for companies. | `[FD-E2-*]` | `[FD-E2-refresh]` months |

**Sub-cap by evidence (F1, F3, F9).** The cap is the level, not a separate band: O5 evidence stops at
P1; passive authentication only and Google/Apple IDs stop at P2; active or chip authentication on a
government document is needed for P3. The attestation `band` field therefore carries the **evidence
class** (§5.2), so a program can refuse lower-evidence verifications for high-value actions.

**Minors and the independent account (D4, F13).** A minor from 8 to 17 has a Wallet only through the
guardian relationship of §4.8; the guardian is at P2 and sets limits and approves transactions. The
minor's own verification is the guardian's responsibility; **minors' biometrics are collected only if
indispensable** (§13.3 C5, L15). At 18 the account becomes independent automatically (the mechanism is
L18). Whether a minor may use Exchange, Register or SME at all is L17: until answered, the design
treats them as closed to minors.

**Refused countries (F12).** Verification is refused for residents or document issuers in the
`restricted_jurisdictions` table (§1.4), never from a list in code.

**Triggers to move up** (the user is told what is needed, never why a risk score moved):
- A limit at `[FD-warn]`% of its cap: in-app prompt to go up one level.
- A product that requires a level (Exchange → P2; SME investing → P2; company charges → E1; the Wallet needs none, D1).
- A risk event: PEP match confirmed, high-risk jurisdiction in the data, unusual activity flagged by
  monitoring → P3 review before more activity.

**Triggers to re-verify or move down:**
- Document expiry; periodic refresh due; attestation expiry.
- A sanctions or PEP list change that affects the person (§8).
- Recovery of an account with no existing device (H7): step 1 + C again.
- A confirmed fraud signal; data found false.
- A change of residence country (adapter rules may differ).

### 5.2 Attestation mapping

The attestation is the **only** thing on-chain. It follows unified-account §5.5 (subject = Solana
wallet PDA, T22; credential "Niara KYC"; issuer key separate from the credential authority; close to
revoke).

Proposed schema **`niara-kyc-v2`** (v1 in unified-account §5.5 had `level`, `version`):

| Field | Type | Values |
|---|---|---|
| `level` | `u8` | 1 = P1, 2 = P2, 3 = P3, 11 = E1, 12 = E2; 0 is never issued (P0 has no attestation). **Nothing identifies a minor and nothing carries an age or a date of birth (D4): a minor's account is recorded by the guardian role of the Wallet program (§4.8), not by the attestation.** |
| `band` | `u8` | Evidence class: 0 = O5 document photo, 1 = A or B with passive authentication only, or a Google/Apple ID, 2 = A or B with active/chip authentication. Lets programs refuse lower-evidence verifications for high-value actions without learning why. |
| `version` | `u8` | schema version, 2 |
| (attestation expiry) | SAS field | `min(document expiry, level validity)` |

There is **no jurisdiction field** (F5). Level changes: close the old attestation and create a new one. Whether SAS supports updating an
attestation's data in place is **NOT CONFIRMED** (solana.com docs unreadable on 2026-12-05,
unified-account header); close-and-create works either way.

Program checks (Register, Exchange, SME): Niara's credential address compiled in (behind the
timelock, D1); schema = `niara-kyc-v2`; subject = the wallet PDA acting; `expiry != 0 && expiry > now`;
`level >= required_level(instruction)`; `band >= required_band(instruction)` where the instruction requires it. Required levels
per instruction are listed in §11.

### 5.3 No jurisdiction on-chain (F5, decided)

K8 allowed a coarse jurisdiction "if needed". The founder decided **none**. Programs that must refuse a
class of users by jurisdiction (a product not licensed in a country, or a restricted holder of a
closed token) use a **Niara-signed per-transaction permit**, or the app refuses before it builds the
transaction. The attestation stays `level`, `band`, `version` and expiry only, so it adds no public
link between a wallet and a country (L9 stays open for the remaining fields). The earlier EURCV
example is void: **EURCV is removed from Niara** (L14 void).

---

## 6. Data model and data map

### 6.1 Model (K1)

```
Person
  person_id            uuid (internal; never on-chain)
  names[]              { full, given[], family[], script, source: mdoc|chip|declared|registry }
  birth_date           { value, precision: day|month|year, source }
  nationalities[]      ISO 3166-1 alpha-3, source
  sex                  as on the document (M|F|X|unspecified), source   -- only if a regime needs it
  identifiers[]        { scheme, issuing_country, value, source, validated_by: adapter@version }
  residence            { country, address lines, postal code, source: declared }   -- P2+, self-certified (D2), no proof of address
  tax_residencies[]    { country, tin_scheme, tin_value, declared_at }   -- P2+, self-certified (D2)
  guardianship         { guardian_person_id, minor_person_id, proof_ref, consent_ref, from, until: derived from date of birth in the vault }   -- D4
  minor                bool derived in the vault from birth_date; never exposed on-chain or in the session claims beyond what the guardian flow needs
  contact              { email, phone }   -- held by the account service, not the vault, if already there
  pep                  { status, role, country, since, until, source_list_version }
  risk                 { score, factors[], model_version }
  levels[]             { level, band, granted_at, expires_at, decision_id }

Entity
  entity_id            uuid
  legal_names[]        { value, script, source }
  identifiers[]        { scheme (cnpj, ein, company_number, lei, cuit, ...), issuing_country, value, source }
  registry             { jurisdiction, registry_id, status, retrieved_at, snapshot_ref }
  addresses[]
  ownership_edges[]    { from: person_id|entity_id, to: entity_id, kind: shares|votes|control|trust, pct, source }
  ubos[]               { person_id, basis: ownership|control|fallback_manager, effective_pct }
  representatives[]    { person_id, power: { scope, limits, source_doc_ref, valid_until } }

Identifier schemes (examples): passport_number, br_cpf, br_cin, br_cnpj, us_dl, us_state_id,
  ar_dni, ar_cuit, gb_company_number, lei, ...
Country adapter interface: validate(identifier) -> ok | error; normalise(identifier) -> value;
  documents() -> supported docs with paths A/B/photo; registry() -> KYB source or none;
  ubo_threshold(); retention_rule(); screening_lists_extra()
```

No field is required by the model; each adapter and level declares which fields it needs. A CPF is a
`{scheme: br_cpf, issuing_country: BRA}` identifier like any other; a CIN number is the CPF (Decreto
10.977/2022, §2.1).

### 6.2 Data map

`[LEGAL]` = retention set by the legal audit (§2.1 conflict). "Vault" = encrypted store (§6.4).

| Data | Collected in | Lives in | Encryption | Who can read | Retention | Deletion path |
|---|---|---|---|---|---|---|
| Passkey public key, credential id, account id, wallet addresses | Login | Account DB; browser `localStorage` (public data only, as today) | DB at rest | Account service | Account life | Account deletion |
| Names, birth date, nationality, sex | Step 1 (mdoc, DG1) | Vault | Envelope (per-record DEK, KEK in KMS) | KYC service; reviewer per case | `[LEGAL]` | Crypto-shred the record's DEK at end of retention |
| Document numbers and identifiers | Step 1, user, registry | Vault | Envelope | KYC service; reviewer per case | `[LEGAL]` | DEK shred |
| Uniqueness keys (**F7**: keyed HMAC of (scheme, country, document number) and of (name + date of birth)) | Derived | Vault index | HMAC key in KMS | KYC service (equality lookup only) | `[LEGAL]` (needed to stop re-registration after closure) | Delete row |
| **Declared address, tax countries and tax identification numbers (D2)**, occupation, purpose, income declaration | P2 form (native or web) | Vault | Envelope | KYC service; reviewer | `[LEGAL]` | DEK shred |
| mdoc response, SOD, DSC chain, AA/CA transcript | Step 1 | Vault (evidence) | Envelope | KYC service; reviewer; auditor | `[LEGAL]` | DEK shred |
| **mdoc portrait, DG2 image** | Step 1 | **Server memory only** during the match | TLS in transit; never written | KYC service process | **Deleted after the match** (K8), unless legal audit L4 says otherwise | Process memory freed; no copies |
| **Selfie frames, liveness video** | Step 2 | **Server memory only** | TLS; never written | KYC service process | **Deleted after the match** | as above |
| **Face embeddings (templates)** | Derived during match | Memory only | — | KYC service process | **Not kept** (K8) | — |
| Match, PAD, injection scores; model versions; device attestation verdict | Step 2 | Vault (evidence) | Envelope | KYC service; reviewer; auditor | `[LEGAL]` | DEK shred |
| Document photos (only where step 1 lacked data, K2) | Capture | Vault | Envelope | Reviewer per case | `[LEGAL]` | DEK shred |
| **Guardian link proof, consent record, limits and approvals (D4)**; minor's date of birth | Guardian flow (§4.8) | Vault (**never on-chain**) | Envelope | KYC service; reviewer per case | `[LEGAL]` | DEK shred at independence plus the legal period |
| **Freeze orders, order hash, issuer correspondence (D3)** | §4.7 | Vault (compliance space); **order hash on-chain** | Envelope | Compliance lead | `[LEGAL]` | Per legal advice |
| Screening results, list versions, reviewer dispositions | Screening | Vault | Envelope | Compliance roles | `[LEGAL]` | DEK shred |
| Sanctions freeze records and reports to authorities | §8.5 | Vault (compliance space) | Envelope | Compliance lead | `[LEGAL]` (likely the longest) | Per legal advice |
| Entity data, registry snapshots, ownership graph, signing-power documents | KYB | Vault | Envelope | KYC service; reviewer | `[LEGAL]` | DEK shred |
| Decisions, review notes, appeals | Review | Vault | Envelope | Compliance roles | `[LEGAL]` | DEK shred |
| Audit log of vault access (who, what record id, why, when) | Every access | Postgres, append-only, hash-chained; daily head on Solana (T20) | At rest | Owner, compliance lead, auditors | `[LEGAL]` | Not deletable by design (holds no personal data, only ids) |
| KYC level, band, expiry | Decision | Login session (server, Upstash); SAS attestation on-chain | — | Apps; anyone on-chain (attestation) | Attestation expiry; closed on deletion | Close attestation |
| **Browser storage** | — | **Nothing personal** (K8): no name, CPF, DOB, address, document data, images | — | — | — | — |

### 6.3 Evidence kept instead of biometrics

To prove later how a person was verified without keeping a face: the issuer-signed data (mdoc MSO or
the SOD with DG1 hashes), the DSC and CSCA identifiers, AA/CA results, the match/PAD/injection scores
with model versions and thresholds, the device attestation verdict, timestamps, and the decision id.
The signed SOD proves DG2 existed and was signed by the state; its hash is in the SOD, so the image
itself can be re-read from the passport if an authority asks, without Niara keeping it.

### 6.4 Vault design

- Separate database and network segment; only the KYC service and the review console reach it.
- **Envelope encryption:** each record has its own data key (DEK); DEKs are wrapped by a
  key-encryption key (KEK) held in a KMS or HSM that does not export it. Deletion = destroy the DEK
  (crypto-shredding); backups then hold only unreadable ciphertext.
- Field-level: the review console requests one record with a reason code; the KMS decrypt call is
  logged with the reviewer id.
- No personal data in logs, traces, error reports, analytics or the hosted connector (§11.3).
- Location: where the vault is hosted decides cross-border transfer rules (LGPD art. 33; GDPR ch. V):
  legal audit L8.

---

## 7. Native app architecture

### 7.1 One app, three stores

One codebase, three distributions: iOS (App Store), Android (Google Play, AAB), Android (Solana dApp
Store, APK). NFC chip reading, capture for C and passkeys all live in this main app (K3). The wallet's
transaction screens stay on the web origin's code or are rebuilt natively later; this document only
needs the KYC parts and the passkey.

### 7.2 NFC chip reading

**iOS (Core NFC).**
- `NFCTagReaderSession` with ISO 7816 polling; requires the **Near Field Communication Tag Reader
  Session Formats** entitlement (`com.apple.developer.nfc.readersession.formats`, value `TAG`) and a
  non-empty `NFCReaderUsageDescription`. ISO 7816 application identifiers the app may select are
  listed in the Info.plist key **`com.apple.developer.nfc.readersession.iso7816.select-identifiers`**;
  `NFCTagReaderSession` refuses payment AIDs. ([Core NFC](https://developer.apple.com/documentation/corenfc),
  [NFCTagReaderSession](https://developer.apple.com/documentation/corenfc/nfctagreadersession),
  [Entitlements](https://developer.apple.com/documentation/bundleresources/entitlements))
- The eMRTD application AID is **`A0000002471001`** (ICAO 9303 Part 10). It goes into that Info.plist
  array. Developer reports on Apple's forums show the passport flow working with that entry and also
  "Missing required entitlement" errors with PACE polling and on iOS 26.2
  ([thread 811220](https://developer.apple.com/forums/thread/811220),
  [thread 117329](https://developer.apple.com/forums/thread/117329)). **NOT CONFIRMED:** whether Apple
  must approve the passport AID or PACE polling for a given team; minimum iPhone model and iOS version
  for ISO 7816. Check: build a signed test app in KP3 and ask Apple Developer Technical Support.
- BAC/PACE, secure messaging, SOD parsing and AA/CA are our own code (§10), using platform crypto.

**Android.**
- `NfcAdapter.enableReaderMode` with `FLAG_READER_NFC_A | FLAG_READER_NFC_B`, then `IsoDep` APDU
  exchange with an extended timeout. ([IsoDep](https://developer.android.com/reference/android/nfc/tech/IsoDep),
  not read for this document.)
- Same protocol code as iOS where the shared core is portable (for example a Rust or Kotlin
  Multiplatform core); decision for KP4.

**Solana Mobile (Seeker).** An Android device; the same `IsoDep` path applies. Whether Seeker's NFC
controller reads ICAO passports reliably is **NOT CONFIRMED**; test on a device in KP4. **F11:** the Solana Mobile build ships in the first release, but **passport NFC is enabled there only after the hardware is confirmed**; until then the Seeker build offers A and O5 only.

### 7.3 One passkey across web and native (K3)

The rpId is **`wallet.niaraglobal.com`** (T1). A passkey created on the web for that rpId can be used
by the native app, and the reverse, only if the platform trusts the app for the domain.

**Apple (iOS).**
- The app's **Associated Domains** entitlement lists `webcredentials:wallet.niaraglobal.com`.
- The site serves `https://wallet.niaraglobal.com/.well-known/apple-app-site-association` with a
  `webcredentials.apps` entry `<TeamID>.<bundle id>`. Apple's sample code states this requirement
  ([Performing fast account creation with passkeys](https://developer.apple.com/documentation/AuthenticationServices/performing-fast-account-creation-with-passkeys);
  [Supporting passkeys](https://developer.apple.com/documentation/authenticationservices/supporting-passkeys)).
- Apple devices fetch the file through **Apple's CDN**, not from our server directly; developers report
  stale or failed cached copies that persist for days after a firewall blocked Apple's crawler or the
  bundle id changed ([forum 741679](https://developer.apple.com/forums/thread/741679)). A
  `?mode=developer` alternate mode exists for development builds.
- Passkeys made in the app sync through iCloud Keychain and work in Safari for the same rpId, and the
  reverse.
- **What `origin` iOS writes into `clientDataJSON` for a native app is NOT CONFIRMED** in Apple's
  documentation. A developer report shows `https://<domain>`
  ([forum 772217](https://developer.apple.com/forums/thread/772217)). Our Solana program checks the
  `(rpIdHash, origin)` pair (program-v2-spec §1), so this decides whether iOS needs its own config
  pair. Check: a devnet assertion from a TestFlight build in KP3, inspecting `clientDataJSON`.

**Android (Google Play build).**
- The site serves `https://wallet.niaraglobal.com/.well-known/assetlinks.json` with relations
  `delegate_permission/common.get_login_creds` (passkeys and passwords) and
  `delegate_permission/common.handle_all_urls` (App Links), the package name, and
  `sha256_cert_fingerprints`, an **array** that can hold several signing certificates
  ([Credential Manager prerequisites](https://developer.android.com/identity/credential-manager/prerequisites);
  [configure assetlinks](https://developer.android.com/training/app-links/configure-assetlinks)).
- With Play App Signing, the fingerprint that matters is the **app signing key from the Play Console**,
  not the local upload key; fingerprints in **upper case**; no redirect and a JSON content type
  ([troubleshoot](https://developer.android.com/training/app-links/troubleshoot)).
- **The origin in `clientDataJSON` is `android:apk-key-hash:<hash of the signing certificate>`, not
  `https://wallet.niaraglobal.com`.** The relying party must allowlist each app origin
  ([Sign in with a passkey](https://developer.android.com/identity/passkeys/sign-in-with-passkeys)).
  **NOT CONFIRMED:** the encoding. Android's passkey page says unpadded **base64url**; Google's
  Wallet verifier page says standard base64 without padding
  ([Verify with Google Wallet, RP integration](https://developers.google.com/wallet/identity/verify/accepting-ids-from-wallet-online)).
  Check: read `clientDataJSON` from a real assertion in KP3.

**Android (Solana dApp Store build).**
- The dApp Store **requires a signing key separate from Google Play's**; the Play key cannot be reused;
  the dApp Store takes an **APK**; every later release must use the same key; losing it means the app
  cannot be updated ([Publishing from Google Play](https://docs.solanamobile.com/dapp-store/publishing-from-google-play);
  [Build and sign an APK](https://docs.solanamobile.com/dapp-store/build-and-sign-an-apk)).
- Consequence: **a second fingerprint in `assetlinks.json` and a second Android origin**.
- Whether the Seeker ships Google Play services, and therefore Credential Manager with Google
  Password Manager as the passkey provider, is **NOT CONFIRMED**. Solana Mobile's help pages refer to
  Google's Find My Device on Seeker
  ([lost device](https://wallet-help.solanamobile.com/en/articles/11727989-what-to-do-if-your-solana-seeker-device-is-lost-or-stolen)),
  which suggests Google services, but no page states it. Check on a device in KP3. Device attestation
  (Play Integrity) on Seeker is NOT CONFIRMED for the same reason.

**The config-pair budget (finding).** The program's `Config` holds **at most 4** `(rpIdHash, origin)`
pairs (program-v2-spec §1). For rpId `wallet.niaraglobal.com` the origins would be:

| Origin | Mainnet | Devnet |
|---|---|---|
| `https://wallet.niaraglobal.com` (web; iOS if confirmed) | yes | yes |
| `android:apk-key-hash:<Play app signing key>` | yes | yes |
| `android:apk-key-hash:<dApp Store key>` | yes | yes |
| iOS-specific origin (only if iOS does not use `https://wallet...`) | maybe | maybe |
| legacy `niaraglobal.com` pair for existing devnet wallets (unified-account §5.1) | no (M1 fresh start) | yes |
| `http://localhost:3000` | **no** (pre-mainnet P5) | today yes |

**Mainnet fits** in 4 pairs (web, Play, dApp Store, one spare). **Devnet does not** if localhost, the
legacy pair and both Android builds all stay. Options: (1) drop localhost from the devnet config and
test locally on a local validator; (2) native builds run passkey ceremonies in a system browser tab
(`ASWebAuthenticationSession` on iOS, Custom Tabs on Android), so the origin is always
`https://wallet.niaraglobal.com` and no Android origin is needed (costs a browser hop per signature);
(3) raise the pair limit, a program change for the audit. **Recommendation: (1) on devnet; native
Credential Manager with both Android origins on mainnet; keep (2) as the fallback if the iOS origin
turns out not to be `https://wallet.niaraglobal.com`.** The login server (unified-account §5.2) needs
the same origin allowlist. The EVM and Tempo verifiers are assumed not to check the origin
(unified-account §5.1), so they are unaffected.

**What breaks if this is wrong:**

| Mistake | Effect |
|---|---|
| AASA missing, wrong Team ID or bundle id, redirect, blocked crawler | iOS refuses passkey creation and use in the app (error 1004, "not associated with domain"); Apple's CDN may keep the bad copy for days. Web keeps working. |
| `assetlinks.json` missing the dApp Store fingerprint | The dApp Store build cannot use the passkey; the Play build works. Looks like a device bug. |
| Upload key fingerprint instead of the Play signing key | The Play build fails on users' devices but may work in local builds. |
| Lower-case fingerprints, redirect, wrong content type | Verification fails on Android. |
| Android origin not in the program config | The passkey signs, the transaction **fails on-chain** (origin refused); login may still work if the login server allowlist differs: inconsistent behaviour. |
| dApp Store signing key lost | No updates possible; a new key is a new origin: needs a config change through the timelock, and a new app listing. Users' passkeys still work (same rpId). |
| Domain lost or `.well-known` files hijacked | An attacker app could be associated with the rpId on Android/iOS (if they control the files and their own signing key is listed). Mitigation: registrar lock, DNSSEC, CAA (pre-mainnet P2); monitor the two files' content hashes hourly; program config lists the exact app origins, so an attacker's app origin is refused on-chain. |
| rpId changed later | Every passkey becomes unusable on every chain (unified-account E7). Never change it; independent exit covers it. |

### 7.4 CSCA master list handling and updates

- **Source: the BSI German master list**, because its terms allow commercial use (with two
  conditions), while the ICAO master list download is for non-commercial use without ICAO's written
  permission (§2.5). **F10 (decided): the founder asks ICAO** for written commercial-use permission; until it is granted the BSI list is the only source, and the ICAO list is used to cross-check only afterwards.
- **Verification of the list itself:** a master list is a signed CMS object; verify its signature
  against the BSI master list signer certificate, which chains to the German CSCA published by the BSI
  ([BSI CSCA](https://www.bsi.bund.de/EN/Themen/Oeffentliche-Verwaltung/Elektronische-Identitaeten/Public-Key-Infrastrukturen/CSCA/csca.html)).
  Pin the German CSCA root out of band (published fingerprint, recorded in the repository).
- **Update:** a daily job fetches the page, downloads the ZIP if the version changed, verifies the
  signature, diffs the certificate set, and stages it; a person approves additions and removals
  (removals take effect immediately, additions after approval). The active set is versioned; every
  verification records the master-list version used.
- **DSC and CRLs:** the DSC is normally in the passport's SOD. CRLs come from each country's published
  CRL distribution points where available; a missing or stale CRL lowers the result to "PA without
  revocation check" (recorded; may cap the band). Access to the ICAO PKD for DSCs and CRLs is a paid
  membership (**NOT CONFIRMED** cost) and not needed at first.
- **Coverage check per country (KP4/KP7):** whether Brazil's, Argentina's and the US's CSCAs are in the
  BSI list is **NOT CONFIRMED**; check the certificate subjects after download.

### 7.5 Where the face match runs

Server-side, in memory, so the model, thresholds and logs of scores are under our control and a
modified app cannot report "match = true". The app sends attested frames; the server decides. Cost:
DG2 and frames travel to the server (TLS, deleted after the match). On-device matching would keep
images on the phone but trusts the client's verdict; rejected for the default flow.

### 7.6 Low light: the screen as a light source (K10)

- The capture screen fills with a light colour at full brightness (native APIs set screen brightness;
  the web cannot).
- The colour sequence is **random per session, chosen by the server**, and timed; the server checks
  that the reflection on the face follows it. This both lights the face and acts as an active
  challenge against replay and pre-rendered deepfakes (H5, H6).
- Accessibility: warn before flashing; never strobe; respect the reduced-motion and
  photosensitivity settings; offer a "use room light" path. The flash rate stays far below rates
  associated with photosensitive seizures (the exact limit to be taken from WCAG 2.2 "Three Flashes"
  in KP6; **NOT CONFIRMED** here).
- Its effectiveness against real-time deepfakes is **not established** by any source read; KP6 measures
  it on our own attack set.

---

## 8. Screening architecture

### 8.1 Lists and official sources

| List | Official source | Format | Update signal |
|---|---|---|---|
| UN Security Council Consolidated List | [main.un.org Consolidated List](https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list) | XML, HTML, PDF | Page date; committee press releases ([press.un.org](https://press.un.org)) |
| OFAC SDN and Consolidated (non-SDN) | [Sanctions List Service](https://ofac.treasury.gov/sanctions-list-service); [file formats](https://ofac.treasury.gov/faqs/topic/1641) | `SDN.XML`, `SDN_ADVANCED.XML`, `CONSOLIDATED.XML`, `CONS_ADVANCED.XML`; SHA-256/384/512 published per file | File hashes change |
| EU consolidated financial sanctions | [data.europa.eu dataset](https://data.europa.eu/data/datasets/consolidated-list-of-persons-groups-and-entities-subject-to-eu-financial-sanctions?locale=en); [FSF RSS](https://webgate.ec.europa.eu/fsd/fsf/public/rss) | XML (XSD 1.1), CSV, PDF; links with a token and checksum from the feed | RSS; dataset updated daily |
| UK Sanctions List (FCDO) | [The UK Sanctions List](https://www.gov.uk/government/publications/the-uk-sanctions-list); [format guide](https://www.gov.uk/guidance/format-guide-for-the-uk-sanctions-list) | ODT, ODS, XML, HTML, TXT, CSV, PDF | **Single UK source since 2026-01-28**; the OFSI Consolidated List is no longer updated; new designations carry only the UK "Unique ID" ([moving to a single list](https://www.gov.uk/guidance/moving-to-a-single-list-for-uk-sanctions-designations-28-january-2026)) |
| Brazil, Lei 13.810 | The UNSC list above has immediate effect (art. 6); no separate Brazilian list needed for UNSC measures | — | UNSC updates |
| Brazil PEP | [Portal da Transparência, PEP download](https://portaldatransparencia.gov.br/download-de-dados/pep) (CGU): CSV with CPF, name, function, agency, start/end and grace dates | ZIP of CSV | Periodic; **NOT CONFIRMED** cadence (catalog dates inconsistent). **Does not include family members or close associates** (CGU note), so those come from declarations and review. |
| Argentina | RePET (terrorism-related persons and entities) and UIF PEP rules: **NOT CONFIRMED** official URLs; check [argentina.gob.ar/uif](https://www.argentina.gob.ar/uif) | — | — |
| Others to add per country (§2.6) | Canada (SEMA), Australia (DFAT), Switzerland (SECO), Japan, and any list a licence requires: **NOT CONFIRMED** URLs; each must come from the issuing government's site before it is added | — | — |

**Restricted jurisdictions (F12)** come from the FATF "call for action" list and the comprehensive sanctions programmes of the UN, the US and the EU, loaded as data and approved by legal (§1.4); never hard-coded.

PEPs outside Brazil: there is no single official global PEP list. Sources: the user's declaration
(asked at P2, including family and close associates, Circular 3.978 art. 19), official lists where a
government publishes one, and the Commission's list of prominent public functions per Member State
under the EU framework (**NOT CONFIRMED** location; check EUR-Lex/OJ). Whether this is enough without a
commercial PEP database is a legal-audit question (L5); a commercial database is the one screening item
that may have to be bought (§10).

### 8.2 Update cadence and re-screening

- Poll every list at least **every 15 minutes** (UN, OFAC, EU, UK); download only on a changed hash,
  date or feed entry. The Lei 13.810 target ("within a few hours") becomes an internal SLO: **from list
  publication to every affected account frozen and reported in under 1 hour**, alert at 30 minutes.
- On a change, compute the **delta** (added, changed, removed entries) and re-screen **every person and
  entity** against the added and changed entries (the full customer base, since it is small; switch to
  an index lookup when it is not). Also re-screen everyone in full nightly.
- Each list version is stored with its hash and fetch time; every screening result records the list
  versions it used.

### 8.3 Matching

- **Normalisation:** Unicode NFKC, case folding, diacritics removed for a secondary key, punctuation
  and honorifics removed, tokens sorted for an order-independent key.
- **Transliteration:** names from non-Latin scripts kept in both original and Latin forms; the chip's
  MRZ name follows ICAO 9303 transliteration (Part 3) and DG11 may hold the full name in national
  script; list entries often carry aliases and original-script names; match all forms.
- **Scoring:** per-token fuzzy similarity (Jaro-Winkler or similar) plus phonetic keys per language
  family; aliases treated as names; weak aliases (list-flagged "low quality") down-weighted.
- **Discriminators:** date of birth (exact, year-only, ranges in the list), nationality, document
  numbers, place of birth. A strong discriminator mismatch (different full DOB) lowers a hit to
  "auto-cleared with record"; a document-number match is a hit regardless of name.
- **Entities:** legal name normalisation (remove legal-form suffixes such as "Ltda", "S.A.", "LLC"),
  registry numbers, LEI, addresses; screen UBOs and representatives as persons.
- Thresholds tuned on a labelled set built from public list entries and synthetic variants (KP2);
  report recall at the chosen false-positive rate.

### 8.4 False positives and escalation

- Every hit above the threshold goes to the review queue with the list entry, the matched fields and
  the score. A reviewer marks **true match**, **false positive** (reason), or **needs information**.
- A false-positive disposition is stored against **(person, list entry id, entry version)**; if the
  entry changes, the hit returns for review.
- Second-level review for any true match and for PEP decisions; the compliance lead signs. **F6:** a confirmed PEP is accepted only at P3, after enhanced due diligence and the approval of a senior compliance officer.

### 8.5 On a confirmed sanctions match, and the freeze (D3)

**Niara never freezes funds in a wallet on its own** (D3). A confirmed match is therefore split into
what Niara may do **at once, without an order**, and what needs an order.

*Without an order (Niara's own services, not the user's funds):*
1. Do not complete an onboarding and do not issue or renew a SAS attestation for the match.
2. Hold the case for the compliance lead and legal counsel, with the list entry, the match and the
   evidence. No notice to the person (Lei 13.810 art. 9; L12).

*With an order (§4.7):* an order from a body with legal power. **UN Security Council sanctions have
immediate effect in Brazil by Lei 13.810 art. 6, so a confirmed UN-list match is treated as an order
by operation of law and executed without waiting.** For matches only on the OFAC, EU or UK lists, or
on a PEP basis, whether an order exists is a legal question (L19, C3). On an order:
1. **Ecosystem tokens:** the Niara multisig freezes them **without timelock** and records the order
   hash on-chain (C1).
2. **Stablecoins (USDT, USDC, EURC, BRS):** Niara forwards the authenticated order to the issuer, which
   freezes together with Niara (L20). Niara has no technical power to freeze them.
3. **Blocking access** to Exchange, Register, SME and charges: close the SAS attestation; stop
   sponsorship (relayer, Kora, paymasters) and the hosted connector for the account.
4. Freeze any assets in Niara's custody (Exchange balances, card escrow, SME positions), where Niara
   is the holder.
5. Report per Lei 13.810 art. 11 (Ministry of Justice, the regulator, COAF) and per other regimes; the
   exact channels are a legal-audit item (L6).
6. Keep the full trail (list version, match, order, hash, actions, timestamps) in the vault.

The Wallet's terms and each token's terms disclose this before use (C4). The user's independent exit
(unified-account §5.4) still works for assets Niara cannot freeze, and a frozen token stays frozen at
the issuer or by the multisig.

### 8.6 Audit trail

Every screening run, hit, disposition, freeze action and report is an append-only, hash-chained log
row (unified-account T20) with the list versions used. Reviewers cannot edit or delete rows.

---

## 9. KYB architecture

### 9.1 Steps

1. **Identity of the entity** from the official registry of its jurisdiction (adapter), plus the LEI
   record where the entity has one.
2. **Ownership graph:** edges from registry owners and partners, GLEIF Level 2 parents, declarations
   and uploaded documents (shareholder registers, trust deeds). Each edge carries its source.
3. **Effective ownership:** multiply along paths, sum over paths; persons at or above the threshold are
   UBOs; persons with control by other means are UBOs; if nobody qualifies, the senior managing
   official (fallback in Circular 3.978 art. 24 §2 for de-facto control, UIF 112/2021 for the managing
   person, CDD rule's control person).
4. **Every UBO and every representative** completes natural-person KYC (§4.1/4.2) and screening.
5. **Signing powers:** who may bind the entity, from the articles, minutes and powers of attorney, or
   the registry where it lists administrators; validity and limits recorded.
6. Screening of the entity, its UBOs and representatives; manual review; E1/E2 decision.

### 9.2 Threshold per jurisdiction

| Jurisdiction | UBO threshold | Source |
|---|---|---|
| Brazil | Set by the institution, **at most 25%** (direct + indirect); de-facto controller included | Circular 3.978 arts. 24–25 (§2.1) |
| United States | **25% or more**, plus one control person | CDD rule (§2.2) |
| European Union | **25%** (AMLR) | AMLR recital 22 (§2.3); operative article NOT CONFIRMED |
| United Kingdom | **NOT CONFIRMED** (the PSC threshold was not confirmed in any source read). Check Companies House's published guidance on people with significant control on GOV.UK. | — |
| Argentina | **10%** of capital or votes, or final control | UIF 112/2021 (§2.4) |

**Decision (F8, D5).** The policy threshold is **25% by default**, and **10% for high-risk jurisdictions
or structures** (jurisdictions in the F12 table or on Argentina's 10% rule, nominee or bearer-style
structures, trusts, long chains of holding companies). In every case Niara **also identifies the person
who controls the entity in fact** (Circular 3.978 art. 24 §2), whatever the percentage. Where a
jurisdiction's own law sets a lower threshold than the policy (Argentina 10%), the legal threshold
applies if Niara serves the entity under that law (L1). **The UBO threshold applies to public tokens
only (D5). For closed tokens there is no threshold:** every holder, however small, goes through KYC
at P2 (restricted holders, for example a tokenised farm; L23). The KYB graph (§9.1) is also used for
the holder list of a closed token.

### 9.3 Registry sources

| Jurisdiction | Source | What it gives | Access and cost |
|---|---|---|---|
| Brazil | [Receita Federal, dados públicos CNPJ](https://receita.economia.gov.br/orientacao/tributaria/cadastros/cadastro-nacional-de-pessoas-juridicas-cnpj/dados-publicos-cnpj) | Bulk CNPJ data including the **QSA** (partners and administrators) | **Free** bulk download; update cadence NOT CONFIRMED (sources say quarterly or six-monthly) |
| Brazil | [Conecta gov.br, CNPJ API](https://www.gov.br/conecta/catalogo/apis/consulta-cnpj) | Per-company lookup with QSA | Government-to-government catalogue; access for private companies **NOT CONFIRMED** |
| Brazil | Juntas Comerciais (state commercial registries) | Articles of association, amendments, minutes: **proof of signing powers** | Per-document fees per state: **NOT CONFIRMED** amounts. Users can upload their own copies (free), which are then checked against the registry's authenticity code where offered |
| United States | State Secretary of State business registries (50 states + DC) | Existence, status, registered agent, sometimes officers | Varies by state; some charge for certificates of good standing: **NOT CONFIRMED** per state |
| United States | SEC EDGAR | Public companies' filings, ownership reports | Free ([sec.gov/edgar](https://www.sec.gov/edgar), not read for this document) |
| United States | FinCEN BOI | Not available as a UBO source: US companies exempt since March 2025 (§2.2) | — |
| EU / EEA | [e-Justice "Find a company" (BRIS)](https://e-justice.europa.eu/topics/registers-business-insolvency-land/business-registers-search-company-eu/general-information-find-company_en) | Name, registered office, number, status (typically free); documents (articles, accounts) | Many Member States charge per document; BRIS serves only what each country makes free |
| EU / EEA | National beneficial-ownership registers | UBO data | **Not public** after CJEU C-37/20; obliged-entity access under AMLR from 2027: NOT CONFIRMED terms |
| United Kingdom | [Companies House Public Data API](https://developer-specs.company-information.service.gov.uk/companies-house-public-data-api/reference/persons-with-significant-control/list) | Company profile, officers, **persons with significant control** | **Free** with an API key ([API catalogue](https://www.api.gov.uk/ch/companies-house/)) |
| Argentina | IGJ (Buenos Aires City) and provincial registries; ARCA (former AFIP) CUIT records | Company existence, authorities, BO declarations (IGJ) | **NOT CONFIRMED** access and cost; check [argentina.gob.ar/justicia/igj](https://www.argentina.gob.ar/justicia/igj) |
| Global | [GLEIF](https://www.gleif.org/en/lei-data/access-and-use-lei-data) | LEI records; **Level 2**: direct and ultimate **accounting consolidating parents**, with reporting exceptions ([Level 2](https://www.gleif.org/en/lei-data/access-and-use-lei-data/level-2-data-who-owns-whom)) | **Free**, no registration; API and daily concatenated files. Licence (often described as CC0) **NOT CONFIRMED**; check GLEIF's terms of use. Level 2 shows consolidation parents, **not natural-person UBOs** |

### 9.4 Proof of signing powers

Accepted evidence, strongest first: (1) a registry record listing the person as administrator with
powers; (2) the articles plus the latest appointment minutes from the registry; (3) a power of attorney
signed by someone proven under (1) or (2); (4) in Brazil, a signature with the entity's ICP-Brasil
e-CNPJ certificate (Medida Provisória 2.200-2/2001, [Planalto](https://www.planalto.gov.br/ccivil_03/mpv/antigas_2001/2200-2.htm),
not read for this document). Joint-signature clauses ("two administrators together") are modelled in
`power.scope` and enforced in Niara's admin roles for that entity.

---

## 10. Build vs buy

Principle (K9): build, and pay per use only where no free official source or own component can do the
job. **No paid cost before the legal audit:** every paid item below is gated after it (KP12).

| Component | Build or buy | Why | Cost model |
|---|---|---|---|
| eMRTD reader (BAC, PACE, secure messaging, LDS/SOD parsing, PA, AA, CA) | **Build** | Public standard (ICAO 9303); platform NFC APIs are free | Engineering time |
| mdoc / OpenID4VP verifier (MSO, COSE, device auth, session transcript) | **Build** | Public standards (ISO 18013-5/-7, OpenID4VP 1.0) | Engineering time; ISO texts now free to read (§2.5) |
| IACA / issuer trust list | **Build** from official publications (for example Google's IACA page, state issuers) | Free official sources | — |
| CSCA master list | **Use the BSI list** (free, commercial use allowed) | ICAO list is non-commercial without permission | Free |
| ICAO PKD membership (DSCs, CRLs) | **Not needed at first** | DSCs come from the SOD; CRLs from national points | Paid annual membership if ever needed: **NOT CONFIRMED** amount |
| Liveness / PAD and face match | **Build** (own models or openly licensed models whose licence allows commercial use; training data with a lawful basis) | Founder rule; keeps biometrics in-house | Compute; **one-off paid** accredited ISO/IEC 30107-3 lab test after the legal audit (**NOT CONFIRMED** price) |
| Injection detection, device attestation | **Build** on App Attest and Play Integrity | Platform services | Free within platform quotas: **NOT CONFIRMED** quotas |
| Sanctions screening | **Build** | All lists are free official downloads (§8.1) | Free |
| Brazil PEP | **Build** on the CGU dataset | Free official source | Free |
| Non-Brazil PEP, family and associates | **Build** from declarations and official sources; **buy a commercial PEP database only if the legal audit says it is required** | No free official global PEP list exists | **Paid per check or subscription** if bought: unavoidable only if L5 says so |
| Registry data: Brazil CNPJ/QSA, UK Companies House, GLEIF, EU basic data | **Build** adapters | Free official sources | Free |
| Registry **documents** (Brazil Juntas, EU Member-State documents, US certificates) | **Pay per document** where the user cannot supply a verifiable copy | Only the registry can issue them; fees set by the registry | **Paid per use, unavoidable** for those cases; amounts NOT CONFIRMED |
| Government database checks for the K2 open path: Brazil **SERPRO Datavalid** (biographic and biometric validation against government data); Argentina **RENAPER SID** | **Buy later, after the legal audit (F1: O3)** | Only the government operator holds the reference data | **Paid per validation.** Datavalid: no monthly fee, price per validation by volume band, free trial up to 30 days or 3,000 queries ([gov.br service page](https://www.gov.br/pt-br/servicos/obter-solucao-digital-para-validacao-de-identidade-datavalid); [API docs](https://apicenter.estaleiro.serpro.gov.br/documentacao/datavalid/en/)); a 2024 state contract shows R$ 2.37 per validation in the lowest band down to R$ 1.29 at the highest ([Fomento Paraná contract](https://www.fomento.pr.gov.br/sites/default/arquivos_restritos/files/documento/2024-09/Inexigibilidade_02_24_Contrato_17_24_Consulta_Datavalid_SERPRO.pdf)); current prices **NOT CONFIRMED** (check [loja.serpro.gov.br](https://loja.serpro.gov.br)). RENAPER SID price NOT CONFIRMED. |
| Apple web verification certificate (Apple Business Connect) | Register | Required to sign mdoc requests to Apple Wallet on the web (§2.5) | **NOT CONFIRMED** (eligibility for a Brazilian entity; any fee) |
| Google Wallet relying-party onboarding | Register | Required to go live ([Go live](https://developers.google.com/wallet/identity/verify/relying-party-onboarding)) | **NOT CONFIRMED** (any fee) |
| Store accounts (Apple Developer Program, Google Play, dApp Store publishing) | Register | Distribution | Annual or one-off fees, not per use: **NOT CONFIRMED** amounts |
| KMS/HSM for the vault KEK | Buy (cloud KMS) | A KEK must not live in application memory or disk | Monthly per key + per request: NOT CONFIRMED |
| Review console, case management, audit log | **Build** | Part of the admin console (unified-account §8) | — |

**Paid per use, and why** (the list K9 asks for):
1. **Registry documents** where the user cannot provide a verifiable copy: only the registry issues
   them.
2. **Government database validation** (Datavalid, RENAPER SID): only later, after the legal audit
   (F1, option O3); only the government holds the reference data.
3. **Commercial PEP data**: only if the legal audit decides declarations plus official lists are not
   enough.
4. **KMS requests**: per-request charges of the vault's key service (small; unavoidable for proper key
   custody).
Everything else is free or a fixed (non-per-use) cost.

---

## 11. Integration

### 11.1 Niara Wallet

- **No gate on the Wallet (D1).** The relayer creates a wallet for any account with a passkey, including P0; the earlier "gate A" (wallet only after KYC, D5 A of program-v2-spec §15.2) is **removed**. The program stays open (`create_wallet` accepts any payer). The rent cost this puts on Niara (pre-mainnet D2) is **not solved by KYC any more** and stays a founder decision (§13.3 C7).
- After a verification decision, the issuer service creates the attestation for the wallet PDA (P1 and above only).
- The app shows level, band and expiry; never personal data from the vault except to the user
  themselves on a "My verification" screen, fetched on demand, not cached.
- Limits by level (K4) are enforced server-side for **Exchange, Register, SME and merchant charges**, not for the Wallet itself (D1); on-chain daily
  allowances stay the user's own security setting, separate from compliance limits.

### 11.2 Exchange, Register, SME (C of D5)

Account opening for these three apps is designed to take at most 10 minutes (D1); minors are closed out until L17 is answered.

| App | On-chain check (program) | Required level (proposal) | Off-chain (web) |
|---|---|---|---|
| Exchange settlement | SAS attestation of the acting wallet | P2 (persons), E2 (companies); `band >= [FD-exchange-band]` above the stated amount | Session claim `kyc_level`, `kyc_band`, `kyc_expiry` from the Niara login |
| Register | for regulated record types only | P1 / E1 (**closed tokens: P2 for every holder, D5**) | Session claim |
| SME (niara-PMEs) | investing: P2; issuing: E1 | as listed | Replace the mock adapter and stop storing `tax_id` (unified-account §9) |
| Card (when built) | escrow program | P2 | Session claim |

Check snippet (unified-account P5): one shared Rust function per program that takes the attestation
account and returns the level, band and expiry after the checks of §5.2.

### 11.3 Hosted connector and agents

| May see | May not see |
|---|---|
| Whether the wallet's KYC level suffices for a proposed action (a yes/no, or the public level code that is on-chain anyway) | Anything in the vault: names, identifiers, documents, images, addresses, declarations |
| That an action was refused because the level is too low ("needs P2") | Screening status, review state, risk scores, reasons for a hold |
| | KYC start, capture or upload: agents cannot start, submit or complete KYC for the user |

- MCP tools (`pay`, `create_charge`, `check_payment`, `wallet_status`) never return KYC data beyond the
  yes/no above. A tool that would need more is refused by design.
- Approval links and `/approve` pages contain no personal data (they already show only the decoded
  action, hosted-connector-design §7.2).
- The agent's own registration and limits are unrelated to KYC levels; an agent acts only within the
  owner's level and caps.

---

## 12. Phased implementation plan

KP13 to KP16 were added on 2026-12-06 for the decisions of §1.4; they have no cuts of earlier phases. The
numbering is a naming, not an order: KP13 and KP14 need the Wallet program change and so wait for the
program audit slot (§13.3 C5).

Each phase is one implementation prompt. Nothing in KP1–KP11 or KP13–KP16 spends money (K9): devnet, testnets,
sandboxes, free official data, our own devices. Paid items wait for KP12 after the legal audit. Every
phase follows the repository rules (CI green, no personal data in fixtures: test identities are
synthetic or from official test vectors).

| Phase | Content | Acceptance criteria | Test strategy |
|---|---|---|---|
| **KP1 Model and vault** | Person/entity model (§6.1), identifier schemes, country-adapter interface, vault with envelope encryption (local KMS emulator on devnet), audit log hash chain, review-console skeleton with per-record decrypt and reason codes | Round-trip encrypt/decrypt; DEK destruction makes a record unreadable including in a restored backup; every decrypt logged; adapter contract tests pass for `passport_number`, `br_cpf`; **CI check fails if the web bundle writes any personal field to `localStorage`/`sessionStorage`/IndexedDB** | Unit + property tests on the model; backup-restore test; static scan of the built bundle; log-chain verification test |
| **KP2 Screening** | Fetchers for UN, OFAC, EU, UK, Brazil PEP; versioned storage; normaliser and transliteration; matcher; delta re-screening; review queue; the hold-and-escalate part of §8.5 (the freeze path is KP14) | List change → all affected records re-screened and alert raised within the SLO in a load test with 10× expected records; recall ≥ `[target]` at false-positive rate ≤ `[target]` on the labelled set; every result records list versions | Replay of real list diffs; synthetic name variants (transliteration, order, diacritics); chaos test with a list endpoint down (alert fires, stale-list flag set) |
| **KP3 Native shell and passkeys** | iOS, Android (Play flavour), Android (dApp Store flavour) apps; AASA and `assetlinks.json` on the wallet domain; Credential Manager / AuthenticationServices passkeys; devnet config pairs per §7.3; login server origin allowlist | Same passkey works web → iOS → web and web → Android (both flavours) → web; a devnet `execute` signed in each app succeeds on-chain; recorded `clientDataJSON` origin for iOS and both Android builds resolves the NOT CONFIRMED items of §7.3; `.well-known` hash monitor alerts on change | Device matrix (an iPhone, a Pixel, a Seeker); negative tests: wrong fingerprint, missing AASA entry, origin not in config (on-chain refusal) |
| **KP4 Passport chip (B)** | BAC and PACE, secure messaging, LDS/SOD parsing, passive authentication with the BSI master list, AA and CA, CRL handling; master-list updater (§7.4) | Real passports from at least three countries pass PA (team volunteers, data deleted after the test); tampered DG, wrong CSCA, expired DSC and AA failure are each rejected with the right reason; master-list update verified and versioned | ICAO 9303 test vectors where available; fuzzing of APDU responses and ASN.1 parsing; device tests on iOS and Android including Seeker |
| **KP5 Digital credentials (A)** | Web: Digital Credentials API (`org-iso-mdoc`, `openid4vp`); native: platform APIs; mdoc verifier; IACA trust list from official publications | Sandbox credentials (Google sandbox, signed by its test issuer) verify end to end; responses with a bad MSO digest, wrong nonce, wrong origin or an untrusted issuer are rejected; production trust list excludes sandbox roots | Sandbox tests; recorded responses replayed; negative crypto tests; browser matrix (Chrome 141+, Safari 26+, Firefox shows the fallback) |
| **KP6 Liveness, face match, injection (C)** | Capture with screen-as-light colour challenge (K10); PAD; face match; injection checks; App Attest / Play Integrity; deletion of images after match | APCER and BPCER measured per ISO/IEC 30107-3 method on an internal attack set (prints, screens, masks, replays) and reported; injection set (virtual camera, emulator, hooked camera, replayed and synthetic video) all rejected in native capture; images provably absent from disk and logs after the match | Internal attack lab with consenting staff; memory and disk forensics after a session; accessibility review of the flashing screen |
| **KP7 Country adapters** | Passport (generic), Brazil CIN (**O5 native photo path at P1 first (F1)**; O2 QR signature check once the format and key are published), US mDL via A (no SSN), Argentina DNI (chip if ICAO-conformant, else the O5 photo path) | Each adapter passes its contract tests; CIN QR verification works offline against the published key **or** the NOT CONFIRMED item stays open with the photo path; DNI chip read on a real card resolves its NOT CONFIRMED item | Adapter contract tests; real documents from volunteers; validation-rule tests (check digits) |
| **KP8 Levels and SAS v2** | Level engine (§5.1) with placeholders; triggers; `niara-kyc-v2` schema on devnet; issue, close, reconcile; expiry and re-verification scheduler | Every level transition covered; attestation fields match the vault decision; reconciliation finds and alerts on a planted mismatch; expired attestation refused by the check snippet | Unit tests per trigger; devnet integration tests; time-travel tests for expiry |
| **KP9 KYB** | Registry adapters (Brazil CNPJ open data, UK Companies House, GLEIF), ownership graph and effective-ownership calculation, UBO invitations, signing-power records, entity review | Graph calculation correct on nested and circular test structures; 25% default, 10% for high-risk, control-in-fact always identified, and no threshold for closed tokens (D5); every UBO and representative linked to a verified person before E1 | Graph property tests; fixtures from public registry data of real public companies (no personal data beyond what the registry publishes, deleted after tests) |
| **KP10 Review, appeal, data rights** | Case management, four-eyes for true matches and exports, appeals (§4.6), LGPD art. 18 requests (access, correction, deletion where allowed), retention jobs with `[LEGAL]` placeholders | An access request produces the user's data from the vault; deletion crypto-shreds and closes the attestation; an appeal goes to a different reviewer; every action is in the audit log | End-to-end tests per request type; role tests (each role can only do its table row) |
| **KP11 Integration** | No Wallet gate (D1); session claims; check snippet in Register, Exchange and SME (as change specs for those repos, unified-account P6); connector restrictions (§11.3) | Wallet opens without KYC; Exchange, Register and SME refuse below their levels; each program refuses a wallet without a valid attestation or with a low level; MCP tools return no KYC data beyond yes/no | Devnet end-to-end across the four apps; connector contract tests |
| **KP12 Pre-audit pack, then paid items** | Final DPIA/RIPD (Appendix A), records of processing, retention schedule, threat-model review, external penetration test scope; **after the legal audit**: accredited PAD test, Apple Business Connect and Google go-live, store accounts, any paid PEP data, registry document fees, Datavalid/SID for O3 after the legal audit | Legal audit sign-off recorded per §2 row and per §13.2 question; each paid item has a written reason and a cap | Document review; dry run of an incident (vault key compromise) |
| **KP13 Minors and guardian role (D4)** | Guardian role in the Wallet program (a program change: joins the program audit), guardian link proof, limits and approvals, consent record, the 18th-birthday release (L18 option a), vault scheduler | A guardian at P2 sets limits and approves transactions above them; a minor cannot move funds above the limits alone; **no date of birth in any on-chain account, instruction or transaction**; release at 18 runs without the guardian and the adult then starts their own verification; minors are refused on Exchange, Register and SME (L17); minors' biometrics are not collected unless the legal opinion makes it indispensable | Program tests on a local validator (role, limits, release); on-chain scan for any age field; scheduler time-travel tests; negative tests for a forged guardian link |
| **KP14 Freeze path and provisional P1 (D3, D1)** | Order intake and authentication workflow; order hash stored in the vault and recorded on-chain; ecosystem-token freeze by the multisig **without timelock**, unfreeze and all other changes **with** timelock (C1); order forwarding to stablecoin issuers (agreement L20); access block (attestation close, sponsorship stop, connector stop); terms disclosure screens; **provisional P1** for accounts whose manual review or KYB is pending (C2, L22), with its limits, expiry and automatic downgrade | An order moves from receipt to freeze and block inside the SLO of §8.2 (devnet drill); the order hash is on-chain; a timelocked unfreeze cannot be sped up; a forged order is refused at authentication; a provisional P1 expires on schedule and every provisional account has a case in the review queue; the Wallet's and tokens' terms are shown and accepted before first use | Devnet drills with a mock authority and a mock issuer; multisig tests for both paths; red-team test of order forgery; time-travel tests of provisional expiry |
| **KP15 Tax self-certification (D2)** | Declaration screens (address, countries of income tax, tax identification number per country) in the native app and web, adapter validation of tax-number formats, vault storage, consistency checks (declared residence vs document country), change-of-circumstances prompts | Declarations stored only in the vault; no value in browser storage; a malformed number is rejected by its adapter; a country with no adapter accepts free text with a flag for review; inconsistent declarations raise a review flag | Adapter tests per scheme; bundle scan for storage writes; UX test that declarations fit inside the 10-minute target |
| **KP16 Ten-minute onboarding** | End-to-end onboarding path for Exchange, Register and SME across the four apps; measurement of time per step; hand-off by QR from desktop | At least 90% of test users with a chip passport or a digital ID finish P2 (or the provisional P1) within 10 minutes on a mid-range phone, measured in a usability test with consenting testers; failures are listed per step | Timed usability sessions; per-step telemetry that contains no personal data |

---

## 13. Open questions

### 13.1 For the founder

**Answered on 2026-12-06 (§1.4).** F1 (path O5 now; O2 and O3 later), F3 to F13 and D1 to D5. The options
table for the K2 open path is kept as the record of what was weighed:

| Option | How | Strength | Risks |
|---|---|---|---|
| O1. No path | Only A or B; others cannot get P1. | Strongest; simplest. | Excludes people without a chip passport and without a government digital credential. **Not chosen.** |
| O2. Signed national-ID barcode/QR + C | Verify a signature carried by the document, then C against the document photo (Brazil CIN QR; Argentina DNI QR; others by adapter). | Cryptographic for the data; offline. | CIN QR format and key for third parties **NOT CONFIRMED**; a valid QR can be copied onto a fake card. **Later, after the key is confirmed (F1).** |
| O3. Government database + C | Brazil SERPRO Datavalid; Argentina RENAPER SID. | Strong against forged documents. | **Paid per use**; country by country. **Later, after the legal audit (F1).** |
| O4. Platform-issued ID | Google ID pass, Apple Digital ID. | Uses A technically. | Issuer is a platform, not a state. **Accepted as path A, capped at P2 (F9).** |
| O5. Photo of document + C | Own document-forensics checks, selfie, manual review. | Universal. | Forgeries and injection; heavy review load. **Chosen now, native app only, level P1 (F1).** |
| O6. In person / video call | Partner locations or an agent. | Human check. | Cost, scale, deepfake risk. Not chosen. |

**Still open for the founder:**
- **F2 numbers:** every `[FD-...]` placeholder of §5.1 (limits, the warning percentage, validity and refresh
  periods, provisional-P1 limits and expiry), after the legal opinion.
- **Vault country (L8):** Brazil, the United States, or a neutral country such as Switzerland. Not decided.
- **Rent and Sybil cost (pre-mainnet D2)** now that the Wallet has no KYC (§13.3 C7).
- **Whether a minor may ever use Exchange, Register or SME** (L17), and the mechanism at 18 (L18).
- **Which freeze orders Niara accepts and through which channel** (L19, L20) once the legal opinion is in.

### 13.2 For the legal audit (Dr. Rafael Packer; legal opinion of Dr. Ari Bertoldo Peters and FGV)

| # | Question |
|---|---|
| L1 | Is each Niara service (self-custodial wallet, Exchange, card escrow, SME, Register) an obliged entity: SPSAV under Res. BCB 519/520 and Lei 9.613 art. 9 (after Lei 14.478/2022)? Under COAF? A US MSB? An EU CASP under MiCA? An Argentine PSAV under Ley 27.739? |
| L2 | Which CDD fields Circular 3.978 (as applied by Res. 520) requires per level; is the P1/P2/P3 split acceptable; which fields can be "declared" vs "evidenced"? |
| L3 | Legal basis for biometrics: LGPD art. 11 II "a" (legal obligation) or "g" (fraud prevention in identification), and the GDPR art. 9(2) condition for EU users; consent wording if any; Illinois BIPA and other US state laws for US users. |
| L4 | Retention: ten years (Circular 3.978 art. 67) vs five (Lei 9.613 art. 10 §2) vs K8 minimisation; whether portraits and selfie frames must be kept, or the evidence record of §6.3 is enough; when the clock starts for a self-custodial user. |
| L5 | PEP: are self-declaration plus official lists enough for foreign PEPs and for family and close associates, or is a commercial PEP database required? |
| L6 | Lei 13.810 for a self-custodial wallet: what "indisponibilidade" means when Niara cannot move the assets; which reports to which authority, and through which channel; the same for OFAC/EU/UK where they apply. |
| L7 | US users: may Niara collect a TIN as a data field under the CIP without treating the SSN as an identity document (K5)? |
| L8 | Vault location and cross-border transfer (LGPD art. 33; GDPR ch. V); processors (KMS, hosting) and their contracts. |
| L9 | Is the on-chain attestation (level, band, expiry; optional jurisdiction class) personal data, and what notice and deletion duties follow? |
| L10 | Use of the BSI master list (terms) and, if asked, the ICAO list; use of Google's and Apple's verifier programmes (terms). |
| L11 | Appointment of the encarregado (DPO); records of processing (LGPD art. 37); RIPD (art. 38) sign-off; ANPD incident-notice deadlines. |
| L12 | Automated rejection and LGPD art. 20 review; tipping-off limits on what the user is told (Lei 13.810 art. 9; COAF reporting confidentiality). |
| L13 | Argentina: PSAV registration status needed before serving Argentine residents; RENAPER SID terms; Ley 25.326 cross-border rules. |
| L14 | **VOID** (2026-12-06): EURCV was removed from Niara, so the "Permitted Transferee" question no longer applies here. |
| L15 | **Minors:** representation and assistance under the Civil Code, the ECA, LGPD art. 14 (children's and adolescents' data), and the equivalent rules in other countries; who may consent to what at 8 to 17; consent to biometrics of a minor. |
| L16 | **Proof of the guardian link worldwide:** birth certificate, custody or guardianship decision, what each country issues, how to verify it, and what to do when parents disagree. |
| L17 | **Minors on Exchange, Register and SME:** whether they may be customers at all, and suitability rules if so. |
| L18 | **Automatic independence at 18:** whether the account may become independent without a fresh act of the person, and whether the end date (and so the date of birth) may be on-chain; which law (the minor's, the guardian's, the wallet's) decides the age. |
| L19 | **Which bodies really have legal power to order a freeze;** "proven illegal activity" vs the immediate effect of UN sanctions (Lei 13.810); who decides; Niara's liability to third parties for freezing, and for not freezing. |
| L20 | **Formal agreements with stablecoin issuers** (Tether, Circle, the BRS issuer) and how Niara forwards and authenticates an order; what the issuers will do on a Niara request. |
| L21 | **No proof of address and tax self-certification** vs Circular 3.978, FATCA and CRS: is declaration enough, and what verification is expected on the declared tax identification numbers? |
| L22 | **Provisional P1 access** to meet the 10-minute target while manual review or KYB is pending: whether any access before the review ends is allowed, with what limits and for how long. |
| L23 | **Closed tokens as securities (CVM):** whether a tokenised farm or similar is a security, and who is responsible for identifying all holders (Niara, the issuer, or both). |
| L24 to L39 | **Niara Loans (Empréstimos):** lending authorization, the pool, interest limits, term-mode default and the *pacto comissório*, liquidation, identification per role, minors, agents, legal holds, tax. Listed in `docs/lending-design.md` §11. |

### 13.3 Conflicts created by the 2026-12-06 decisions

Each conflict names the decision, the other rule, and a proposal. Proposals are not yet decisions.

| # | Conflict | Proposal |
|---|---|---|
| C1 | **Multisig timelock vs immediate compliance.** The unified-account design puts every on-chain effect behind a multisig and a timelock (D1 of that document), but Lei 13.810 requires action "imediatamente ou dentro de algumas horas". | **Freeze by the multisig without timelock; unfreeze and everything else with the timelock;** the order's hash is recorded on-chain with the freeze. The program audit checks that the no-timelock path can only freeze, never move or release. |
| C2 | **10 minutes (D1) vs manual review (F1, O5) and KYB.** Manual review of a document photo and a company's documents cannot finish in 10 minutes. | A **provisional P1** with the lowest limits and a short expiry while review or KYB runs; **KYB in 10 minutes only where the registry is electronic** (for example Brazil's CNPJ data, UK Companies House, GLEIF); L22 asks whether even provisional access is allowed. |
| C3 | **"Proven illegal activity" vs immediate UN sanctions (D3).** Niara freezes only on an order, but UN designations take effect by law without a court. | A confirmed **UN-list** match counts as an order by operation of law (Lei 13.810 art. 6); every other list needs an order from a body with power (L19). Until legal answers, non-UN matches stop at hold-and-escalate (§8.5). |
| C4 | **Freezable tokens and stablecoins vs the self-custody promise.** The Wallet is self-custodial, but ecosystem tokens can be frozen by the multisig and stablecoins by their issuers (unified-account §10: all five mainnet tokens have a freeze authority). | **Disclosure in the Wallet's and each token's terms, before use**; the app shows per currency who can freeze it. The promise is worded as "Niara cannot move your funds" and not "no one can freeze them". |
| C5 | **Guardian control vs self-custody, and minors' biometrics.** A guardian role in the Wallet program and an automatic release at 18 need an authority that is not the user's passkey; biometrics of minors are sensitive data of a person with reduced capacity. | A **guardian role in the Wallet program, subject to the program audit**; the release at 18 by a Niara-held authority is the narrowest possible (only releases a role, never moves funds). **Minors' biometrics only if indispensable** (L15); prefer the guardian's verification and the document, without a minor's selfie. |
| C6 | **No proof of address (D2) vs Circular 3.978.** Circular 3.978 expects customer qualification data that the founder wants self-certified. | Self-certification with consistency checks (declared residence vs document country), refresh prompts and a review flag; L21 asks whether this meets Circular 3.978, FATCA and CRS. |
| C7 | **D1 (Wallet has no KYC) vs gate A and the rent cost.** unified-account §5.5 step 3 and program-v2-spec §15.2 let the relayer create the Wallet only after KYC (gate A); pre-mainnet D2 relied on that for the Sybil cost of rent paid by Niara. | Remove gate A from the design (done in §11.1 of this document); the earlier documents need a separate edit. The rent cost needs its own decision: user deposit, a small fee, a daily creation cap per device, or sponsorship only after P1. Still open after W7f: the Vercel BotID Basic pass (5 → 20 wallets per IP per day for browsers that pass, `docs/technical-reference.md` "Rate limits") helps real users behind one carrier address and is not a Sybil defence. |

---

## Appendix A: draft DPIA / RIPD for the legal audit

Draft structure following LGPD art. 38 (RIPD) and GDPR art. 35; to be completed in KP12.

1. **Controller and encarregado:** Niara (entity to be named); encarregado to be appointed (L11).
2. **Processing described:** identity verification of persons and entities; screening; levels;
   attestation; review and appeal (§4).
3. **Data categories:** identification data, identifiers, **declared address and tax identification numbers (D2)**, guardian link and consent for minors (D4), declarations (P2+), **sensitive:
   biometric data** (portrait, selfie frames, transient embeddings), entity and ownership data,
   screening results, audit logs (§6.2).
4. **Data subjects:** customers (persons), **minors aged 8 to 17 and their guardians (D4)**, UBOs and representatives of customer entities, persons on
   sanctions/PEP lists (list data only).
5. **Purposes and legal bases:** compliance with AML/CFT duties (LGPD art. 7 II and art. 11 II "a"),
   fraud prevention in identification (art. 11 II "g"), contract performance for the wallet service
   (art. 7 V); final bases per L3.
6. **Necessity and proportionality:** strong signed sources first; no biometric storage after the
   match; no personal data on-chain or in the browser; minimal attestation; fields per level only.
7. **Recipients and processors:** hosting, KMS, (if chosen) SERPRO, RENAPER, commercial PEP data,
   authorities on legal request; no data to agents or the hosted connector.
8. **International transfers:** per vault location (L8).
9. **Retention:** `[LEGAL]` per field (§6.2), crypto-shredding at the end.
10. **Risks to data subjects** (including those of minors and of a wrongful freeze) (likelihood × severity, before and after mitigation): vault breach;
    insider misuse; wrongful rejection (exclusion); wrongful sanctions match (freezing an innocent
    person's access); biometric misuse; public linkage of wallet and KYC status; re-identification
    through the attestation.
11. **Measures:** §3 table, §6.4 vault, §8.4 review, §4.6 appeal, audit log, access roles, incident
    plan.
12. **Data-subject rights process:** §4.6 and KP10.
13. **Residual risk and sign-off:** to be completed by the encarregado and the legal audit.

---

## Appendix B: NOT CONFIRMED register

Every item below is used in this document and must be checked before it becomes a basis for code.

| # | Item | How to check |
|---|---|---|
| N1 | Consolidated text of Res. BCB 519/520/521 and the articles applying Circular 3.978 to SPSAVs; whether Voto 108/2026 changes were published | normativos.bcb.gov.br |
| N2 | Circular 3.978 v5 is the text in force; later amendments | normativos.bcb.gov.br |
| N3 | Res. BCB 44/2020 current text and relation to Circular 3.942 | normativos.bcb.gov.br |
| N4 | Exact Planalto wording of LGPD art. 11 II "g"; ANPD incident-notice resolution and deadline | planalto.gov.br; gov.br/anpd |
| N5 | Lei 9.613 art. 9 covering virtual-asset service providers after Lei 14.478/2022 | planalto.gov.br |
| N6 | US MSB rule 31 CFR 1022.210 content; FIN-2019-G001 applicability | ecfr.gov; fincen.gov |
| N7 | Illinois BIPA terms; other US state biometric laws | ilga.gov; state legislatures |
| N8 | AMLR operative articles for the 25% rule and BO register access; 2029 exception scope; AMLD6, AMLA, TFR, MiCA, GDPR details beyond titles | eur-lex.europa.eu |
| N9 | eIDAS 2 / EUDI wallet dates and protocols | eur-lex.europa.eu; Commission EUDI pages |
| N10 | CNV RG 994/2024 modification; Ley 25.326 details; UIF PEP resolution; RePET URL | argentina.gob.ar; boletinoficial.gob.ar |
| N11 | Argentina DNI chip ICAO 9303 conformance; Argentina CSCA availability | Read a real card (KP7); BSI list subjects |
| N12 | Brazil and US CSCAs present in the BSI master list | Download and list subjects (KP4) |
| N13 | Brazil CIN QR signature format and public key for third parties; digital CIN as mdoc/OpenID4VP | gov.br CIN pages, Resolução 24/2025 full text; MJSP |
| N14 | iOS native passkey `clientDataJSON` origin | TestFlight build assertion (KP3) |
| N15 | Android `apk-key-hash` encoding (base64url vs base64) | Real assertion (KP3) |
| N16 | Seeker ships Google Play services / Credential Manager / Play Integrity; Seeker NFC with passports | Device tests (KP3, KP4) |
| N17 | Apple approval for the passport AID and PACE polling; minimum iPhone/iOS for ISO 7816 | Signed test app; Apple DTS |
| N18 | Apple Business Connect eligibility and cost for a Brazilian entity; Google Wallet RP go-live cost | Apple and Google programme pages |
| N19 | Who signs Apple's Digital ID; current Apple Wallet state list | learn.wallet.apple; Apple developer docs |
| N20 | CEN/TS 18099 publication status and content | CEN-CENELEC |
| N21 | WCAG flash threshold for the colour challenge | W3C WCAG 2.2 |
| N22 | Web NFC limited to NDEF (no ISO-DEP) in every shipping browser | W3C Web NFC spec; Chrome status |
| N23 | GLEIF licence terms | gleif.org terms of use |
| N24 | Receita CNPJ open-data update cadence; Conecta access for private companies | gov.br |
| N25 | Junta Comercial, US SoS and EU document fees; Argentine registry access | Each registry |
| N26 | UK PSC threshold | GOV.UK PSC guidance |
| N27 | ICAO PKD membership cost | icao.int |
| N28 | Datavalid current prices; RENAPER SID price and terms | loja.serpro.gov.br; argentina.gob.ar/sid |
| N29 | App Attest and Play Integrity quotas; KMS prices; store fees | Apple, Google, KMS provider pages |
| N30 | Brazil PEP dataset cadence | portaldatransparencia.gov.br |
| N31 | Official URLs for Canada, Australia, Switzerland, Japan sanctions lists; EU prominent-public-functions list | Each government's site; EUR-Lex |
| N32 | SAS support for in-place attestation updates | SAS repository and solana.com docs |
| N33 | ICAO 9303 and ISO 18013-5 details used (not re-read) | icao.int; iso.org / free 18013 portal |
| N34 | MP 2.200-2/2001 (ICP-Brasil) details used | planalto.gov.br |
| N35 | Official URLs and machine-readable form of the FATF "call for action" list and of the UN, US (OFAC) and EU comprehensive sanctions programmes (F12); the exact FATF list title | fatf-gafi.org; main.un.org; ofac.treasury.gov; eur-lex.europa.eu |
| N36 | Technical power of each stablecoin issuer to freeze on a third-party request, and each issuer's published law-enforcement process (D3, L20) | Each issuer's official terms and legal pages |
| N37 | Whether the Token-2022 or SPL freeze authority of each Niara-ecosystem token can be held by the Niara multisig (D3) | The token's mint account and the program design |
