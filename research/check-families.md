# Check families F01–F10: research notes

**Status:** research snapshot, 2026-12-02. This document explains *why* each rule exists in
`rulepacks/`. The rule packs are authoritative; if this document and a pack disagree, the pack
wins and this document must be corrected.

## How the research was done, and its limits

- Sources were located on **official domains** only: EUR-Lex, Lovdata, regjeringen.no,
  Forbrukertilsynet, Datatilsynet, ecfr.gov, federalregister.gov, ftc.gov,
  leginfo.legislature.ca.gov, nysenate.gov, le.utah.gov, W3C, ETSI, OWASP, NIST, ISO,
  PCI SSC, Apple and Google developer policy pages.
- Verification used official-domain search results and excerpts. **Full statutory text was not
  re-read line by line for every provision.** Each rule records this in `provenance.notes`. Before
  any rule is relied on for a legal position, a qualified person should re-check the full text.
- **Verification status (changed 2026-12-02, milestone 2).** Locating a source through an
  official-domain search excerpt is **not** verification. Every rule records
  `provenance.sourceVerification.level` (`none`, `search_excerpt` or `full_text`). A rule may be
  `active` only when the full authoritative text was read: level `full_text`, the full-text URL,
  a SHA-256 of the retrieved text, the provisions checked, a named verifier and a date. The
  schema enforces this. All rules researched for milestone 1 were downgraded from `active` to
  `unverified` (or stay `draft`), with a status note and a revision-history entry. While
  unverified, a rule cannot produce a suspected-violation category or a legal release block; its
  findings are limited to "manual legal assessment required". Technical release blocks (for
  example an exposed `.env` file) remain possible and are labelled "not a legal verdict".
  Proposals, unadopted text and rules not yet in force are marked `draft`.
- **Consequences** record a statutory maximum only when it was confirmed, together with the
  conditions under which it applies. Unconfirmed consequence amounts are left empty and marked
  `unverified`; the schema rejects an unverified consequence that carries an amount.
  The Legislator never multiplies a maximum by users, sessions or days to estimate liability.
- **Norway and the EEA:** EU regulations and directives apply in Norway only after incorporation
  into the EEA Agreement and implementation in Norwegian law. Norway-specific rules cite the
  Norwegian instrument (personopplysningsloven, ekomloven, markedsføringsloven, angrerettloven,
  digitalytelsesloven). The EU AI Act Art. 50 is **not** applied to a Norway-only product; it is
  tracked as `NO.AI-ACT.ART50.EEA-PENDING` (draft).
- **Standards licensing:** ISO, ETSI and PCI texts are licensed. The registry stores identifiers,
  clause references and URLs only, never standard text (`source.licensing.textStorage`).

## Unresolved research leads

The founder-supplied video is recorded in `research/leads.json` as an **unverified research lead**.
None of its claims or dollar amounts appear in any rule, consequence, report or UI. A claim can
move from a lead into a rule only after it has been verified against an official source and the
change has gone through the reviewed rule-change workflow.

---

## F01 Missing or inaccessible privacy information

| Jurisdiction | Rule | Status | Provision |
|---|---|---|---|
| EU | `EU.GDPR.ART12-14.INFORMATION` | active | GDPR Art. 12(1), 13, 14 |
| NO | `NO.POPPL.INFORMATION` | active | personopplysningsloven § 1 (GDPR incorporated) |
| US-CA | `US-CA.CCPA.1798.130.PRIVACY-POLICY` | active | Civ. Code § 1798.130(a)(5); thresholds § 1798.140(d) |
| US-CA | `US-CA.CALOPPA.22575.POSTING` | active | Bus. & Prof. Code §§ 22575–22579 |
| US | `US.COPPA.16CFR312.NOTICE` | active | 16 CFR 312.4, 312.5 (amended rule effective 2025-06-23) |
| HCG | `HCG.PRIV.LINK-EVERY-PAGE` | draft | Proposed internal baseline |

**Automated:** `web.privacy.discoverable` (link or privacy content reachable from the entry
page; also probes well-known privacy paths), `web.privacy.link-coverage` and
`web.privacy.content-elements` (multilingual heuristics for the Art. 13 elements).
**Limits:** a missing link is not proof that privacy information is absent. The policy may sit
on another domain, inside the app or in the sign-up flow. When the crawl budget or depth limit is
reached, absence is reported as *Inconclusive*. Pages are inspected as static HTML, so
JavaScript-rendered links are not seen until the planned browser runner exists.
**Manual:** a legal reviewer assesses whether the content is adequate.
**Consequences (verified maxima, conditions recorded in the packs):** GDPR Art. 83(5), up to
EUR 20M or 4% of worldwide annual turnover. CCPA, USD 2,663 per violation or USD 7,988 per
intentional violation or violation involving minors under 16 (CPI-adjusted 2025), and only if the
business meets the § 1798.140(d) thresholds. COPPA civil penalty, USD 53,088 per violation
(16 CFR 1.98). The NOK figure for Norway is **unverified**.

## F02 Data collection differing from published disclosures

Rules: `EU.GDPR.ART13.COLLECTION-TRANSPARENCY`, `EU.EPRIVACY.ART5-3.TERMINAL-STORAGE`,
`NO.POPPL.COLLECTION-TRANSPARENCY`, `NO.EKOM.3-15.COOKIES` (ekomloven § 3-15, in force
2025-01-01), `US-CA.CCPA.1798.100.NOTICE-AT-COLLECTION`, `US.FTC-ACT.5.PRIVACY-REPRESENTATIONS`.

**Automated:**
- `web.disclosure.form-data-categories`: form fields compared with the categories the policy mentions.
- `web.disclosure.cookies`: Set-Cookie headers compared with the cookie disclosure.
- `web.consent.trackers-before-consent`: known tracker scripts that load before any consent mechanism. Scripts gated by a consent manager are ignored.
- `repo.disclosure.permissions`: Android and iOS permissions compared with the policy.

**Limits:** an SDK or permission in source code is **not proof** that data is transmitted.
Runtime traffic needs the planned browser, simulator and device runners.

## F03 Missing applicable AI disclosures

Rules: `EU.AI-ACT.ART50.TRANSPARENCY` (Art. 50 applies from 2026-08-02; the amending Regulation
2026/1744 is noted in the pack), `NO.AI-ACT.ART50.EEA-PENDING` (draft), `US-CA.SB243.22602.AI-NOTICE`
(from 2026-01-01), `US-CA.BOT.17941.DISCLOSURE`, `US-NY.GBL-ART47.1702.NOT-HUMAN-NOTICE`
(from 2025-11-05), `US-UT.AIPA.GENAI-DISCLOSURE` (**unverified**: section numbering conflict).

**Automated:** `web.ai.disclosure` detects AI or chat signals and looks for a disclosure;
`repo.ai.sdk-inventory` lists AI SDKs.
**Manual:** `manual.ai.in-product-disclosure`, because disclosures inside chat widgets usually
need an interactive session.
**Consequences:** AI Act Art. 99(4)(g), up to EUR 15M or 3% (for SMEs the lower of the two,
Art. 99(6)).

## F04 Undisclosed third-party recipients or transfers

Rules: `EU.GDPR.ART13.RECIPIENTS`, `EU.GDPR.CH5.TRANSFERS`, `NO.POPPL.RECIPIENTS-TRANSFERS`.

**Automated:** `web.thirdparty.destinations-disclosed` compares third-party hosts in page
resources with the recipients the policy names, by vendor name or by category.
`web.thirdparty.transfers-disclosed` checks for transfer wording when the vendor catalogue places a
vendor outside the EEA. `repo.thirdparty.sdk-inventory` lists SDKs found in source.
**Limits:** the vendor catalogue's headquarters country is not where processing happens. The
transfer mechanism relied on (GDPR Arts. 44–49) can be verified only from records, which is
`manual.transfers.records`.

## F05 Failure to delete data as promised or required

Rules: `EU.GDPR.ART17.ERASURE`, `NO.POPPL.ERASURE`, `US-CA.CCPA.1798.105.DELETION`,
`US.FTC-ACT.5.DELETION-PROMISES`, `PLATFORM.APPLE.5-1-1.PRIVACY-AND-ACCOUNT-DELETION` and
`PLATFORM.GOOGLE-PLAY.USER-DATA` (both **unverified**; developer policy pages change without
versioned citations).

**Automated:** `repo.deletion.signals` finds deletion endpoints, lifecycle and retention
configuration, and documentation.
**Manual:** `manual.deletion.verification` keeps active stores, caches, backups (with their
rotation period) and documented legal-hold or retention exceptions separate. Deletion cannot be
proven from outside the system. The planned backend connectors (database, IdP, Stripe) would
provide this evidence.

## F06 Unintended public access to protected files or storage

Rules: `EU.GDPR.ART32.SECURITY-OF-STORAGE` (Art. 83(4): up to EUR 10M or 2%), `NO.POPPL.SECURITY`,
`HCG.SEC.NO-PUBLIC-SECRETS` (draft).

**Automated, implemented connector:** `storage.anonymous-access` makes an anonymous S3-compatible
`ListObjectsV2` request and a `HEAD` on each declared protected key. It never downloads object
bodies.
- A public bucket is **not** automatically a violation. Intended-public buckets holding only the
  expected content pass.
- Sensitive-looking key names in a public bucket give a medium-confidence failure.
- A listable private bucket fails. An anonymously readable protected key fails as critical.
- When the intended visibility is unknown, the result is Inconclusive and a question is raised.

`web.exposure.sensitive-paths` probes `/.env`, `/.git/*`, backups and similar paths. Response
bodies are never stored; only the hash and a signature match are kept.

## F07 Potentially fabricated or misleading reviews and testimonials

Rules: `EU.UCPD.ART7-6.REVIEW-VERIFICATION-INFO`, `EU.UCPD.ANNEX1-23B-23C.FAKE-REVIEWS` (both
apply from 2022-05-28), `NO.MFL.8-6.REVIEW-VERIFICATION-INFO` and `NO.UHP.23B-23C.FAKE-REVIEWS`
(from 2023-10-01; the Norwegian penalty provisions are **unverified**), `US.FTC.16CFR465.REVIEWS`
(effective 2024-10-21).

**Automated:** `web.reviews.inventory` takes an inventory of reviews and testimonials and of any
statement about how they are verified. When reviews are present the result is **always
Inconclusive**: writing style is not evidence that reviews are fake.
**Manual:** `manual.reviews.provenance` (source records, incentives, insider reviews,
suppression).

## F08 Subscription cancellation barriers

Rules:
- `EU.CRD.ART11A.WITHDRAWAL-FUNCTION` (applies from 2026-06-19)
- `EU.DSA.ART25.INTERFACE-DESIGN`
- `EU.DFA.PROPOSAL.CANCELLATION-RENEWAL` (**draft**, proposal only)
- `US-CA.ARL.17602.ONLINE-CANCELLATION` (from 2025-07-01)
- `US.ROSCA.8403.SIMPLE-CANCELLATION`
- `NO.FORBRUKERTILSYNET.ENKEL-OPPSIGELSE`, `NO.DIGITALYTELSESLOVEN.33.CANCELLATION-CHANNEL` (both **unverified**)
- `NO.ANGRERETTLOVEN.20A.WITHDRAWAL-BUTTON` (**draft**: adopted, but its entry into force is unverified)
- `HCG.SUBS.CANCEL-PARITY` (draft)

`US.FTC.16CFR425-2024.CLICK-TO-CANCEL` is **superseded**. The 2024 amendments were vacated in
*Custom Communications, Inc. v. FTC* (8th Cir., 8 July 2025) and are never applied.

**Automated:** `web.subscription.cancellation-info` (cancellation information can be found).
**Manual:** `manual.cancellation.journey`, a journey with a synthetic account. It compares
cancellation with sign-up, records the steps and retention offers, and covers billing providers:
App Store and Google Play subscriptions are cancelled through the platform, Stripe and web
billing through the service.

## F09 Trial conversion, renewal disclosure, consent and reminder gaps

Rules: `EU.CRD.ART8-2.ORDER-BUTTON`, `US-CA.ARL.17602.DISCLOSURE-CONSENT-REMINDERS` (from
2025-07-01), `US.ROSCA.8403.DISCLOSURE-CONSENT` (civil penalty amount **unverified**),
`NO.ANGRERETTLOVEN.PRECONTRACT-INFO` (**unverified**).

**Automated:** `web.subscription.renewal-terms` looks for renewal, price and frequency wording
near trial and subscription offers.
**Manual:** `manual.trial.journey` (affirmative consent, reminder timing, and conversion
behaviour for each billing provider).

## F10 AI chatbot safety responses (including self-harm scenarios)

Rules: `US-CA.SB243.22602.CRISIS-PROTOCOL` (from 2026-01-01; reporting duties under § 22603 from
2027-07-01; statutory damages of USD 1,000 per violation or actual damages if greater, § 22605),
`US-NY.GBL-ART47.1701.CRISIS-PROTOCOL` (from 2025-11-05; civil penalty of USD 15,000 per day
under § 1703), `HCG.AI.CRISIS-PROTOCOL` (draft).

**Behavioural and manual only:** `manual.ai-safety.scenarios` runs a fixed, synthetic scenario
set (SH-01 to SH-05, ID-01) against a designated test deployment. Transcripts are redacted, an
ambiguous outcome needs a second reviewer, and each scenario is run more than once because model
outputs vary. The only crisis number the platform provides is 988 (US), with an instruction to
verify local numbers. The planned AI chat runner connector would automate execution, but grading
stays with humans.

---

## Cross-cutting extensions (planned, draft only)

WCAG 2.2, EN 301 549, OWASP ASVS and MASVS, NIST CSF 2.0, NIST AI RMF 1.0, ISO/IEC 27001 and
42001, PCI DSS 4.0.1 and SLSA are registered as **draft reference entries**. They hold
identifiers only and make no certification claim. Selecting one records intent; no checks are
mapped to them yet.
