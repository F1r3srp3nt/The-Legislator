# The Legislator ★

*a Hakmi Capital Group production*

Regulatory intelligence, standards assessment and continuous auditing for HCG products. The
Legislator keeps a versioned registry of legal requirements and standards, works out which of
them apply to a product, inspects websites, repositories and storage, and produces findings
backed by evidence. Technical results are kept separate from legal assessments. Human review is
required wherever automation cannot reach a conclusion.

> **Not a certification.** Reports show what was assessed, what was not tested, what was
> inconclusive and what was not applicable. The Legislator never claims a product is
> "100% compliant", and it never records a *confirmed violation* without a recorded review by an
> authorized legal reviewer.

## Apps and platforms (milestone 2)

The Legislator runs as a **web dashboard** and as installable **macOS, Windows, iOS and Android**
apps. All five share one client UI and one compliance engine on the server. Architecture
decision, capability matrix, security model and build instructions per target are in
[docs/PLATFORMS.md](docs/PLATFORMS.md).

- **Desktop (Electron):** sign in, select permitted local repository folders, register the
  computer as a runner, and run the supported local repository checks; plus everything the web
  dashboard does.
- **Mobile (Capacitor):** product setup, requesting scans on server or desktop runners, monitoring
  jobs, reviewing findings and evidence, triage and legal review by role, and sharing reports.
  Phones never scan; heavy and continuous work runs on runners.
- **Runners:** the server's embedded runner, a standalone CLI runner
  (`legislator runner --server https://… --allow-root …`, token from `LEGISLATOR_RUNNER_TOKEN`)
  and the desktop app. They share the versioned contracts `legislator.runner-job/v1` and
  `legislator.runner-result/v1`. Each assessment shows the runner and environment that performed
  it.
- **Legal-source verification:** rules researched only from official-domain search excerpts are
  `unverified` or `draft`. They cannot produce suspected-violation categories or legal release
  blocks until a named person verifies the full authoritative text (see
  [research/check-families.md](research/check-families.md)).

| Target | Build | CI |
|---|---|---|
| Web | `npm run build:web` | `core.yml` |
| macOS, Windows (and Linux for development) | `npm run desktop:package` | `desktop.yml` (packaged-app E2E) |
| Android | `npm run mobile:sync && (cd android && ./gradlew assembleDebug)` | `android.yml` (emulator E2E) |
| iOS | `npm run mobile:sync`, then `xcodebuild` (see PLATFORMS.md) | `ios.yml` (simulator E2E) |

No release has been published. Packages have no developer signature and are development artifacts.
To qualify a real Mac, iPhone or Windows PC, see [docs/QUALIFICATION.md](docs/QUALIFICATION.md).

## What milestone 1 does

- **One evaluation core** (`src/core`), shared by the CLI and the web dashboard and API.
- **Requirements registry.** `rulepacks/` holds 62 rules across EU/EEA, Norway, US federal,
  California, New York, Utah, platform policies, standards and internal HCG policy.
  - Each rule has a stable ID and version, source fields and dates, a status (draft, active,
    superseded, suspended, repealed, unverified), applicability predicates and exceptions,
    evidence and limitations, remediation, provenance and revision history.
  - Every assessment is pinned to the exact rule versions it used.
- **Applicability before verdicts.** A product profile drives three-valued applicability
  (applicable, not applicable, unknown).
  - Unknown facts stay unknown and become questions; they are never treated as "not applicable".
  - EEA incorporation is modelled explicitly: EU law is not assumed to apply in Norway.
- **Inspection** with explicit scope and budgets:
  - a bounded website crawler (static HTML, SSRF-guarded, robots-aware) with sensitive-path probes
  - static repository inspection (dependency manifests, Android and iOS permissions, privacy
    manifests, deletion and retention signals)
  - a **genuine storage connector**: an anonymous S3-compatible access probe that lists and
    HEADs objects but never downloads them.
  
  Every other connector is listed as **planned**.
- **Checks for all ten families (F01–F10):** 18 automated checks and 8 human-review workflows
  with checklists, including a synthetic AI self-harm scenario set.
- **Findings** carry product, environment, component, observed vs expected behaviour, the
  rationale for their category, rule versions and sources, redacted evidence, build, severity,
  confidence, limitations, remediation, owner, review state and history.
  - Technical results: Passed, Failed, Not tested, Inconclusive, Not applicable.
  - Assessment categories: Suspected violation, Potential risk, Recommendation, Manual legal
    assessment required, Confirmed violation. Confirmed violation is reachable only through a
    recorded legal review.
- **Workflows:** a human review queue, triage, legal review, remediation, retesting (verified
  fixed and regression detection), a release gate tied to an exact build (configurable policy;
  exceptions need owner, reason, scope and expiry), regulatory change proposals (diff plus impact
  before activation), a hash-chained audit log and evidence retention and purge.
- **Reports:** `legislator.report/v1` JSON (schema in `schemas/`) and a self-contained HTML report.
- **Security:** org isolation, RBAC, AES-256-GCM secrets, hashed tokens, redaction, SSRF and
  redirect protection, scan budgets and cancellation, handling of untrusted content and prompt
  injection. See [docs/SECURITY.md](docs/SECURITY.md).

Legal research, product dossiers and proposed actions (prototype) are in [docs/RESEARCH.md](docs/RESEARCH.md).
Architecture and the stack decision are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The
research behind each family is in [research/check-families.md](research/check-families.md). HCG
integration status is in [docs/integrations/HCG.md](docs/integrations/HCG.md).

## Requirements

Node.js **22.18 or later**. TypeScript runs directly through Node's type stripping, and the
database is the built-in `node:sqlite`. There is no native build step for the server. The
Capacitor CLI (mobile builds only) needs Node.js 24.

```bash
npm install
```

## Quick start

Run the deterministic demo (local fixtures only, no external network):

```bash
npm run demo
```

This writes `out/demo/*.report.json` and `*.report.html` for four scenarios: a well-configured
site, a deliberately failing site with leaky storage, an incomplete scan caused by budget
exhaustion, and a site that embeds instructions aimed at AI auditors.

Run the dashboard against the local fixtures. Start the fixture sites (ports 4100–4104) in one
terminal:

```bash
npm run fixture
```

Build the dashboard bundle (`npm run build` builds every client):

```bash
npm run build:web
```

Start the server:

```bash
LEGISLATOR_ALLOW_PRIVATE_TARGETS=1 LEGISLATOR_REPO_ROOTS=$PWD/fixtures npm start
```

Open http://127.0.0.1:8787 and sign in as one of the seeded **local development** users:

- `admin@hcg.local` (admin and registry maintainer)
- `auditor@hcg.local`
- `legal@hcg.local` (legal reviewer)
- `viewer@hcg.local`
- `owner@other.local` (a separate tenant, for isolation checks)

Screenshots from CI with synthetic data are in `docs/screenshots/`, for example
[assessment](docs/screenshots/web/assessment-1320.png), [finding](docs/screenshots/web/finding-1320.png),
[findings on a phone width](docs/screenshots/web/findings-375.png) and
[standards and jurisdiction coverage](docs/screenshots/web/coverage-1320.png). Each folder's `SOURCE.txt`
names the tested commit.

## CLI

Assess a website against a product profile and write a JSON and an HTML report:

```bash
./bin/legislator.mjs assess --profile profile.json --url https://example.com/ --out out/example
```

Add a repository and storage targets, with an explicit build reference:

```bash
./bin/legislator.mjs assess --profile profile.json --repo ../my-app --storage storage.json --build-ref v1.2.0 --out out/rel
```

Validate the rule packs:

```bash
./bin/legislator.mjs rules validate
```

List the rules for one jurisdiction:

```bash
./bin/legislator.mjs rules list --jurisdiction NO
```

`assess` exits with code 2 when any check failed. Only scan systems you are authorized to test.

## Tests

```bash
npm run typecheck
```

```bash
npm test
```

The tests cover:

- incorrect jurisdiction and applicability
- missing access and incomplete scans
- public vs protected storage
- unsupported legal conclusions
- rule source and version changes
- organization isolation and secret redaction
- malicious embedded instructions
- SSRF and redirects
- webhook signatures
- the audit chain
- the release gate
- retest and regression

## Configuration

See [.env.example](.env.example). Production requires `LEGISLATOR_MASTER_KEY`, refuses
`local-dev` authentication and refuses private-network targets. HCG Identity (OIDC) is
**planned**: the configuration keys exist, but no issuer is assumed.

## Repository layout

```
src/core        schemas, rule registry & applicability, checks, evaluation, reports (shared core)
src/scanner     SSRF-guarded fetch, website crawler, repository inspector
src/connectors  connector registry; S3-compatible anonymous storage probe
src/runner      input collection, assessment orchestration, remote runner client
src/server      HTTP API, persistence (node:sqlite), RBAC, secrets, jobs, webhooks
src/client      shared client UI and platform adapter contract (web, desktop, mobile)
src/web         web dashboard shell (strict CSP)
src/desktop     Electron main process, preload bridge and renderer (macOS, Windows)
src/mobile      Capacitor shell (iOS, Android); native projects in ios/ and android/
e2e             end-to-end workflows: desktop (Playwright/Electron), Android (CDP), iOS (Appium)
src/cli         command-line interface
rulepacks       versioned rule packs per jurisdiction or source category
schemas         generated JSON Schemas (npm run schemas)
fixtures        synthetic sites, S3 emulator, sample repository, profiles
research        research notes and unverified leads
test            node:test suites
```
