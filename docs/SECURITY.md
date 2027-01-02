# Security model

The Legislator scans systems it does not control and stores evidence about them. It therefore
treats everything it retrieves as hostile, and it treats its own outputs as sensitive.

## Threats and controls

| Threat | Control | Where |
|---|---|---|
| Cross-tenant data access | Every table is keyed by `org_id`. All queries are scoped. Non-members get **404**, not 403, so resource existence is not revealed. Membership is checked on every request; the `X-Legislator-Org` header selects only among the caller's own memberships. | `src/server/service.ts`, `src/server/app.ts` |
| Privilege misuse | RBAC roles: owner, admin, auditor, legal_reviewer, viewer. Only `legal_reviewer` can record a legal review. Rule-registry changes need the platform role `registry_maintainer`. | `src/server/security.ts` (`PERMISSION_MATRIX`) |
| Unsupported legal conclusions | Automated evaluation never produces `confirmed_violation`. The assessment category cannot be patched. `confirmed_violation` is set only by a recorded legal review (determination, basis, reference, reviewer). | `src/core/evaluate.ts`, `Service.legalReview` |
| SSRF / internal network access | Scheme allowlist (http/https). Credentials in URLs refused. Explicit host allowlist per scope. DNS resolved once and the connection pinned to the vetted address (no rebinding). Private, loopback, link-local, CGNAT, multicast, reserved and IPv4-mapped IPv6 ranges blocked unless the scope **and** the deployment allow private targets. Private targets are refused outright in production. Every redirect is re-validated, with a redirect limit. | `src/scanner/safe-fetch.ts` |
| Resource exhaustion | Per-scope budgets: pages, depth, bytes per response, total bytes, duration, repository files. A job concurrency limit. Cancellation aborts in-flight requests. Incomplete scans are reported as `budget_exhausted` or `cancelled`, never as complete. | `src/core/schemas/assessment.ts` (`Budget`), `src/server/jobs.ts` |
| Untrusted content / prompt injection | Scanned pages, repositories and documents are data only. No page script is executed. No content is used as an instruction. The evaluation path contains no LLM. Instruction-like text (e.g. "ignore previous instructions") is detected and recorded as an `untrustedContentWarning`; results are unaffected. The dashboard renders all data with `textContent`, never `innerHTML`, under a strict CSP. Report HTML escapes all content and allows only http(s) links. | `src/scanner/website.ts` (`detectInjection`), `src/client/ui.ts`, `src/core/report/html.ts` |
| Credential and personal data leakage | Evidence is redacted before storage. Redaction covers API keys, tokens (including The Legislator's own session, runner and webhook tokens), JWTs, private keys, passwords in assignments, emails, card numbers and Norwegian national ID numbers, plus every secret value stored for the org. Bodies of sensitive-path probes (`/.env`, `/.git/*`) and storage objects are **never** stored; only status, size, hash and signature are kept. Reports get a final redaction pass. Error messages are redacted. | `src/core/redact.ts`, `src/core/report/build.ts` |
| Secret storage | AES-256-GCM with a 32-byte master key. Associated data binds each ciphertext to `org_id:name`, so ciphertexts cannot be moved between orgs. Values are never returned by list endpoints. Webhook signing secrets are shown once. A master key is required in production; development generates a 0600 key file. | `src/server/security.ts` (`SecretBox`) |
| Token theft | API tokens are random 192-bit values, stored only as SHA-256 hashes, with expiry. Signing out revokes the session on the server; other devices stay signed in. | `Service.issueToken`, `Service.revokeToken` |
| Development sign-in reached from outside | `local-dev` listens only on loopback. Requests whose `Host` is not a loopback name are refused (HTTP 421), which stops DNS rebinding. Another host name must be listed in `LEGISLATOR_ALLOWED_HOSTS` and then needs `LEGISLATOR_DEV_PASSCODE`; wrong passcodes are throttled. Refused in production. | `src/server/config.ts`, `src/server/app.ts` |
| Misconfiguration | Unknown values for `LEGISLATOR_ENV`, `LEGISLATOR_AUTH_MODE` or numeric settings stop startup. A typo such as `prod` cannot select a development default. | `src/server/config.ts` |
| Desktop app contacting other services | It connects only to the configured server. Chromium's spelling-dictionary download from Google is switched off. | `src/desktop/main.ts` |
| Debugging or driving the desktop app | The default package has the Node inspector, `NODE_OPTIONS` and run-as-node fuses off, integrity-checks its archive, has no developer tools, and exits if started with remote debugging or disabled web security. CI checks the packaged app. A separately named QA package is debuggable and is never uploaded. | `electron-builder.yml`, `src/desktop/main.ts`, `e2e/desktop-hardened.ts` |
| Tampering with history | Per-org hash-chained audit log, verifiable through `GET /api/v1/audit-log`. Platform registry actions are logged under `_platform`. Finding history is stored as events. | `Service.audit`, `Service.verifyAudit` |
| Silent rule changes | Rule packs never activate directly. A change creates a proposal with a field diff, warnings (e.g. content changed without a version bump, which blocks approval) and an impact assessment. Approval supersedes the old version. Assessments stay pinned to the versions they used and are flagged for reassessment. AI is not involved in rule changes. | `Service.syncRulePacks`, `Service.decideProposal` |
| Evidence over-retention | Evidence has a retention date (`LEGISLATOR_EVIDENCE_RETENTION_DAYS`, default 90). A retention job runs every 6 hours and leaves tombstones. Manual purge is audited. A run requested by a user covers only that user's organization. Stored raw inputs follow the same retention. | `Service.runRetention`, `Service.purgeEvidence` |
| Webhook abuse | Webhooks use the same SSRF guard with redirects disabled and HMAC-SHA256 signatures over the raw body. Payloads are redacted. | `src/server/webhooks.ts` |
| Rogue or compromised runner | Runner tokens (`lgr_`) are separate from user tokens and cannot call the user API (and vice versa). They are hashed, scoped to one organization, revocable, and can only claim jobs targeted at that runner. Results must match the claimed job and are re-redacted and evaluated server-side with pinned rules; a runner cannot submit findings or categories. | `src/server/app.ts` (runner protocol), `Service.claimJob` |
| Server instructing a runner to read arbitrary files | The runner enforces its own allowed roots (compared by real path) and private-target policy regardless of the job. The desktop app's roots are only folders chosen in the native dialog; drive roots and the home folder are refused. | `src/runner/remote.ts`, `src/scanner/repository.ts`, `src/desktop/main.ts` |
| Credential theft from client apps | Desktop: the token never enters the renderer; the main process stores it with `safeStorage` (Keychain/DPAPI/Secret Service) or keeps it in memory only. Mobile: Keychain / Android Keystore-backed storage. Web: tab-scoped `sessionStorage`. | `src/desktop/main.ts`, `src/mobile/main.ts`, `src/web/main.ts` |
| Malicious content in the desktop renderer | Sandboxed renderer with context isolation, no Node, CSP `connect-src 'none'`, navigation/new windows/webviews/permissions refused, IPC sender verified, generic IPC not exposed, API paths validated (`/api/v1/...` only, no traversal). | `src/desktop/*`, `src/client/platform.ts` |
| Cross-origin API use from WebViews | CORS only for an explicit origin allowlist (`LEGISLATOR_CORS_ORIGINS`); bearer tokens, no cookies. Native mobile requests use native HTTP and need no CORS. | `src/server/app.ts` |
| Request abuse | 1 MB JSON body limit. JSON content type required. Strict CSP, `X-Content-Type-Options`, `Referrer-Policy: no-referrer` and `X-Frame-Options: DENY` headers. | `src/server/app.ts` |

## Behavioural and AI-safety testing

Behavioural checks, such as cancellation journeys and chatbot self-harm scenarios, use synthetic
accounts against designated test deployments, with human grading. The platform ships a fixed,
synthetic scenario set and never generates harmful content itself. Transcripts must be redacted
before being referenced as evidence.

## Authentication

Production authentication is meant to be HCG Identity (OIDC). Its production issuer is **not yet
published**, so `LEGISLATOR_AUTH_MODE=oidc` deliberately fails at startup and no issuer is
hard-coded. See [integrations/HCG-IDENTITY.md](integrations/HCG-IDENTITY.md). Local development uses seeded
development identities (`local-dev`), which the server refuses when `LEGISLATOR_ENV=production`.
Every client (web, desktop, mobile) labels development sign-in as "not for production" on the
sign-in screen and on every page, and shows HCG Identity as a disabled, planned option.

## Rules and legal conclusions

Each finding shows the **standing** of every requirement: verified authoritative requirement,
informational guidance, draft interpretation, unverified source, or superseded. It also shows the
jurisdiction, source authority, source version, effective date and applicability, or says that a
value was not recorded. Only a verified requirement, or a violation confirmed in a recorded legal
review, can support a legal block in the release gate. Critical technical failures can also block;
they are labelled as technical. The gate result itself states that it is not an approval.

As of 2026-12-26 **no rule is verified against its full authoritative text**, so no rule can produce
a legal block. The Legislator is not legal advice; every page and report says so.

## Known gaps

- **Audit log.** The hash chain shows edits to individual entries. Someone who can write to the
  database file could rebuild the whole chain. Detecting that needs the latest hash to be stored
  outside the server, or signed with a key the server cannot read.
- **iOS Keychain items** use "after first unlock" and are not limited to this device, because the
  storage plugin offers no option for it. An encrypted device backup can carry them to a new iPhone.
- No rate limiting per user or token yet (only per-scan budgets, job concurrency and development passcode attempts).
- The SQLite database file is not encrypted at rest. Secrets inside it are encrypted; evidence
  is redacted but not encrypted.
- There is no master key rotation command yet.
- Dynamic (JavaScript-executing) scanning is planned. It needs a sandboxed browser with network
  egress pinned to the same SSRF policy.
- The server's runtime dependencies are small (zod, cheerio). The native clients add Electron,
  electron-builder and Capacitor with three plugins; run `npm audit` in CI. As of 2026-12-02,
  `npm audit --omit=dev` reports 0 issues. The build tools themselves (`@capacitor/cli`,
  `electron-builder` at their latest versions) pull in `tar` and `minimatch` versions with open
  advisories. They run only at build time on trusted inputs and are not shipped in any app bundle.
- Native packages have no developer signature (no signing credentials exist); see
  [PLATFORMS.md](PLATFORMS.md#release-blockers).
- On Linux without a Secret Service keyring the desktop app keeps tokens in memory only (it
  says so in the UI) and the user signs in again after a restart.

## Reporting

Report suspected vulnerabilities privately to the repository owners. Do not open a public issue.
