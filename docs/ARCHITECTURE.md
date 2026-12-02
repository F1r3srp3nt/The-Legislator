# The Legislator ★ — Architecture

*a Hakmi Capital Group production*

Status: milestone 2 (M2). This document records the practical architecture
chosen after inspecting the repository, which contained only a one-line
README on `main` (commit `0dea030`). There was no existing stack to stay
compatible with, so the stack below was chosen fresh in M1.

M2 adds installable apps for macOS, Windows, iOS and Android over the same
core and API (**ADR-002**, [PLATFORMS.md](PLATFORMS.md)), independently
deployable runners (section 7), and full-text source verification before a
rule can be active (section 3).

## 1. Stack decision (ADR-001)

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (erasable syntax only) | One language for core, server, CLI and dashboard; strict typing for legal-data models. |
| Runtime | Node.js ≥ 22.18 running `.ts` directly (type stripping) | No transpile step for server/CLI; `tsc --noEmit` is the type gate. |
| Persistence | `node:sqlite` (built in) behind a store module | Zero native dependencies, file-based local deployments, easy fixtures. The store is the only module that speaks SQL so a Postgres store can replace it. |
| Schemas | Zod v4 → exported JSON Schema (`schemas/*.json`) | Versioned, portable contracts (`legislator.profile/v1`, `legislator.report/v1`, `legislator.runner-job/v1`, `legislator.runner-result/v1`, …) for the API, CLI, exports, webhooks, runners and the native clients. |
| HTML parsing | cheerio | Mature, no browser required for the bounded static scanner. |
| HTTP API | `node:http` + a small router | Full control over auth, limits and error shapes; no framework lock-in. |
| Clients | One dependency-free TypeScript UI (`src/client`) bundled with esbuild for the web dashboard, Electron (macOS, Windows) and Capacitor (iOS, Android) — ADR-002 | Talks only to the documented JSON API; platform differences live behind a small adapter. |
| Tests | `node:test` | Built in; fixtures run locally and deterministically. |

Rejected for M1: a headless browser scanner (harder to keep inside network
boundaries; planned as a sandboxed runner in M2), Postgres (unnecessary for
local-first M1; the store interface keeps it possible), React (more build
surface than the dashboard currently needs).

## 2. Layers

```
   ┌──────────────────────────────────────────┐   ┌──────────────┐
   │ shared client UI: web · macOS · Windows  │   │ CLI          │
   │ · iOS · Android (see PLATFORMS.md)       │   │              │
   └──────────────────┬───────────────────────┘   └──────┬───────┘
                      │ JSON API /api/v1                  │ direct
                 ┌──────▼───────────────────▼───────┐
                 │ server: auth, RBAC, org isolation│
                 │ jobs, audit log, secrets, gates, │
                 │ webhooks, rule-change workflow   │
                 └──────┬───────────────────────────┘
                        │
   ┌────────────────────▼─────────────────────────────────────┐
   │ core (pure, deterministic)                                │
   │  schemas · rule registry · applicability (3-valued)       │
   │  checks (per family) · findings mapper · coverage         │
   │  review templates · report (JSON/HTML) · redaction        │
   └────────────────────▲─────────────────────────────────────┘
                        │ normalized inputs (untrusted data)
   ┌────────────────────┴─────────────────────────────────────┐
   │ inspectors & connectors                                   │
   │  safe-fetch (SSRF guard) · website scanner · repo         │
   │  inspector · S3-compatible anonymous storage probe        │
   │  planned: native runners, IdP/DB/billing, AI-safety runner│
   └───────────────────────────────────────────────────────────┘
```

* **Inspectors produce facts, not verdicts.** The website scanner, repository
  inspector and storage connector return normalized, redacted inputs.
* **Checks are deterministic.** Given the same inputs they produce the same
  observations (technical results: passed / failed / not tested /
  inconclusive / not applicable).
* **Findings are a separate step.** The findings mapper combines an
  observation with the rule versions pinned to the assessment and the
  applicability result to produce an *assessment category* (suspected
  violation, potential risk, recommendation, manual legal assessment
  required). `confirmed_violation` is only reachable through a recorded legal
  review by a user holding the `legal_reviewer` role.
* **Absent input ⇒ “Not tested”.** No connector, no scan, or a missing scope
  never yields “Passed”.

## 3. Rule registry

* Rule packs live in `rulepacks/<pack>/pack.json`, validated by
  `legislator.rulepack/v1`. Packs are split by jurisdiction (`eu-eea`, `no`,
  `us-federal`, `us-ca`, `us-ny`, `us-ut`, …) plus non-legal packs
  (`standards`, `hcg-internal`, `platform`).
* Every rule has a stable ID and integer version, a source *category*
  (legislation, regulator guidance, technical standard, contractual/platform,
  internal HCG policy, recommended practice), a *status* (draft, active,
  superseded, suspended, repealed, unverified), applicability predicates and
  exceptions, required evidence, automation limits, remediation, consequences
  and revision history.
* The database keeps every version (`rule_versions`). The first import into an
  empty registry is recorded as a bootstrap. Any later change to a pack creates
  a **rule-change proposal** containing a field-level diff and an impact
  assessment (affected assessments and products). Only an admin approval
  activates it. On activation, affected assessments become *eligible for
  reassessment*; their stored reports are never rewritten.
* Each assessment pins the exact rule versions it used.
* **Source verification (M2).** `provenance.sourceVerification` records how
  the source was checked: `none`, `search_excerpt` or `full_text`. Only a
  rule with full-text verification (URL, content SHA-256, provisions checked,
  named verifier, date) may be `active`; `isAuthoritative()` is the single
  test. Non-authoritative rules can only yield "manual legal assessment
  required" and never a legal release block. All M1 rules were researched
  from official-domain search excerpts and are therefore `unverified` or
  `draft` until a person verifies the full text.
* Standards text is not stored. Packs hold references and mappings
  (`licensing.textStorage = reference_only`); customer-supplied licensed
  documents are a planned upload type.

## 4. Applicability

The product profile (`legislator.profile/v1`) uses `yes / no / unknown` for
uncertain facts and explicit market lists with a completeness flag.
Predicates use three-valued logic. An `unknown` result is stored as
*unknown*, generates a focused question for the product owner, and is shown
as such in coverage — it is never collapsed into “not applicable”.

## 5. Security of the auditor itself

See `docs/SECURITY.md`. In short: organization-scoped queries everywhere,
role-based permissions, hashed API tokens, AES-256-GCM secret storage,
hash-chained audit log, evidence retention, scan budgets with cancellation,
explicit target scope, SSRF-pinned DNS resolution and redirect validation,
size-bounded parsing, and treating every scanned byte as untrusted data.

## 6. Integration (“EVERYTHING IS INTERCHANGEABLE”)

Connectors register through `src/connectors/registry.ts` with an explicit
status (`implemented`, `planned`). Integrations with HCG systems are documented
in `docs/integrations/HCG.md` and are **planned** adapters — no endpoints or
issuers are assumed. Local development authentication is isolated
(`LEGISLATOR_AUTH_MODE=local-dev`) and refuses to start in production mode.

## 7. Runners (M2)

Scanning is separated from evaluation so that it can run where the data is:

* **Embedded runner** — inside the server (default; disable with
  `LEGISLATOR_EMBEDDED_RUNNER=0`).
* **Standalone runner** — `legislator runner --server … --allow-root …` on a
  server or CI machine, authenticated by an `lgr_` runner token from the
  environment.
* **Desktop runner** — the macOS/Windows app registers the computer and scans
  only folders the user picked.

Runners claim jobs (`legislator.runner-job/v1`), collect inputs with the shared
inspectors under their **own** policy (allowed roots, private targets), redact
them, and submit `legislator.runner-result/v1`. The server evaluates with the
assessment's pinned rules, so every runner produces the same findings for the
same inputs. Runner tokens are hashed, separate from user tokens, scoped to
one organization and revocable; revocation cancels queued jobs. Each
assessment records the requested runner and the runner that performed it.
