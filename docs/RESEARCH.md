# Legal research, product dossiers and proposed actions

Status (2027-01-01): **prototype, on the command line only.** It works with real law: eight official
sources are retrieved and 31 requirements are written, each with quotes that are checked word for word.
**No qualified person has checked the interpretations.** The web, desktop and mobile apps do not show dossiers.

| Area | Sources | Depth |
|---|---|---|
| Cyber Resilience Act | Regulation (EU) 2024/2847, its consolidated version, Commission guidance C/2026/6013 | Detailed: 14 requirements |
| AI Act | Regulation (EU) 2024/1689, consolidated 27 July 2026 with Regulation (EU) 2026/1744 | First screening: 6 |
| Privacy | GDPR, Regulation (EU) 2026/2835 (from 18 January 2027), Norwegian Personal Data Act and Electronic Communications Act | First screening: 11 |

Not covered: consumer, accessibility, e-commerce, product liability, machinery and radio equipment rules.
Whether the AI Act and Regulation (EU) 2026/2835 apply in Norway has not been confirmed.

## What it is, and is not

It is a fixed procedure, not a reasoning engine. It compares recorded facts with written conditions,
looks for named evidence in a source tree, and lists what is missing. It uses no AI at run time. People
prepare the legal conditions, possibly with AI help, and they stay a draft until a named person checks them.

It extends the existing core: the same yes / no / unknown logic, product profile and redaction as the
assessments. Research is kept outside the rule packs, so a draft cannot change a finding or a release gate.

## Workflow

| Step | Command | Result |
|---|---|---|
| 1. Retrieve the law | `legislator research sources fetch` | Cited provisions, retrieval time, SHA-256, and the acts that amend it |
| 2. Check the quotes | `legislator research validate` | Fails if a quote is not in the official text word for word |
| 3. Describe the product | copy `research/subject-template.json` | Facts with a source for each; keep the file private |
| 4. Evaluate | `legislator research evaluate --subject … --instrument … --repo …` | Dossier (JSON and HTML) and action package (JSON) |

Every dossier item records the nine points HCG asked for: product version and market, legal instrument,
provision, applicability reasoning, evidence, potential gap, confidence and open questions, recommended
action, and the human review that is still required. **No value means "compliant" or "non-compliant".**

### Facts and legal classifications

A business plan is a fact. Whether a supply is a "commercial activity" is a legal classification. They are
recorded separately: `business.plansRevenue` is shown in the dossier but decides nothing, and
`cra.commercial` stays unknown until a legal reviewer has decided it. While it is unknown, so is whether
the Cyber Resilience Act applies.

## When something is wrong

| Situation | What happens |
|---|---|
| Official source unavailable | The item cannot be determined. No text is filled in and no task is proposed. |
| Copy older than 90 days, or amendments not checked | Marked stale. Same result. |
| A later act exists that nobody has assessed | Marked superseded. Same result. What each assessed act means is recorded in `research/sources/register.json`. |
| A quote is not in the text, or the text does not match its hash | The requirement is not relied on. |
| Guidance disagrees with legislation | The legislation is used and the disagreement is reported. |
| Two legislative texts disagree | The date stays unresolved for a person. |
| A product fact is unknown, assumed or contradicted | It stays unknown and becomes a question. Any task waits for the answer. |

`test/research.test.ts` covers each row with an invented act. It also checks every quote in the library.
The rows for unavailable, superseded, conflicting and misquoted sources were also tried with real legal texts.

## Boundary with HCG Legal Centre

| | The Legislator | HCG Legal Centre |
|---|---|---|
| Owns | Sources, draft interpretation, evidence, dossier, proposals | The formal record, review status and regulatory decisions |
| May write | Its own files | Its own records |
| May not | Record a legal conclusion, change a Legal Centre record, or skip founder approval | Change a dossier; it can only reject it or ask for a new one |

**What exists today:** the Legal Centre is a registry of legal documents. It has no record type for
compliance findings, review status or regulatory decisions. That part has to be designed by its owner.

**Proposed integration, not connected:**

1. A person exports a dossier and hands it in. It arrives as an unreviewed attachment, identified by its
   SHA-256 and labelled as machine-assisted.
2. A legal reviewer records their own conclusion beside it, with name, date and reasoning.
3. The Legislator may later *read* that decision by dossier hash. A new dossier never replaces a
   decision; it is filed as a new version and asks for a new review.

Needed from the Legal Centre owner: a record type for decisions, an intake for dossiers, and a role for
legal reviewers. Sign-in depends on [HCG Connect](integrations/HCG-IDENTITY.md).

## Contract for HCG Actions

Schemas: `schemas/legislator.action-proposal.v1.json` and `schemas/legislator.action-package.v1.json`.

| Required content | Field |
|---|---|
| Identifier | `id`, stable for the same product and requirement |
| Regulation and citation | `source.identifier`, `source.citations[]` with quote, link and text hash |
| Product | `product` with version and commit |
| Task | `task` |
| Risk and urgency | `risk`, `urgency` with the legal date |
| Dependencies | `dependencies[]` |
| Acceptance criteria, evidence | `acceptanceCriteria[]`, `requiredEvidence[]` |
| Responsible application or session | `responsible`; `session` is always empty on export |
| Approvals | `approvals[]`: legal review, founder approval, legal verification |
| Verification and rollback | `verification`, `rollback[]` |
| Status | `status`, always `proposed` on export |

`executable` can only be `false`; the schema rejects anything else. The Legislator writes a file. It has
no code that sends, assigns or runs an action.

### Approval chain

`proposed → legal_review → legally_reviewed → founder_approved → accepted → in_progress → evidence_submitted → legally_verified`

| Step | Who | Must be a person |
|---|---|---|
| Legal review, legal verification, rejection | Legal reviewer (the founder may also reject) | Yes |
| Founder approval, withdrawal | Founder | Yes |
| Accept | HCG Actions | No |
| Start, submit evidence | Engineering | No |

`checkTransition` in `src/core/research/actions.ts` is the reference check. It refuses:

- HCG Actions, or any agent, approving or verifying anything;
- an executor verifying its own work, or a reviewer or approver executing the action;
- permissions that were not approved;
- any work after the legal interpretation changed. Approval is tied to its hash, so a change needs a new review.

Production changes, regulatory submissions, external reporting and commercial releases each need their
own authorization, listed in `permissions.separateAuthorization`. Founder approval of the action is not enough.

This is a design with a tested reference check. **Enforcement has to live in HCG Actions**, which does not exist yet.

## Security and privacy

- Retrieval uses https on a fixed list of official hosts, redirects included. Nothing about the product is sent.
- Product source is read only: nothing is executed, links are not followed, and excerpts are redacted.
- Instructions inside scanned files or legal texts are treated as text.
- **Dossiers are confidential.** They describe possible legal gaps. This repository is public, so real
  dossiers, product facts and action packages are not committed here.

Legal texts: © European Union, EUR-Lex, reused with acknowledgement. Only the Official Journal is authentic.
Norwegian acts come from Lovdata's public pages, one act at a time. Statutes have no copyright protection.
