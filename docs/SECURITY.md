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
| Untrusted content / prompt injection | Scanned pages, repositories and documents are data only. No page script is executed. No content is used as an instruction. The evaluation path contains no LLM. Instruction-like text (e.g. "ignore previous instructions") is detected and recorded as an `untrustedContentWarning`; results are unaffected. The dashboard renders all data with `textContent`, never `innerHTML`, under a strict CSP. Report HTML escapes all content and allows only http(s) links. | `src/scanner/website.ts` (`detectInjection`), `src/web/app.ts`, `src/core/report/html.ts` |
| Credential and personal data leakage | Evidence is redacted before storage. Redaction covers API keys, tokens, JWTs, private keys, passwords in assignments, emails, card numbers and Norwegian national ID numbers, plus every secret value stored for the org. Bodies of sensitive-path probes (`/.env`, `/.git/*`) and storage objects are **never** stored; only status, size, hash and signature are kept. Reports get a final redaction pass. Error messages are redacted. | `src/core/redact.ts`, `src/core/report/build.ts` |
| Secret storage | AES-256-GCM with a 32-byte master key. Associated data binds each ciphertext to `org_id:name`, so ciphertexts cannot be moved between orgs. Values are never returned by list endpoints. Webhook signing secrets are shown once. A master key is required in production; development generates a 0600 key file. | `src/server/security.ts` (`SecretBox`) |
| Token theft | API tokens are random 192-bit values, stored only as SHA-256 hashes, with expiry. | `Service.issueToken` |
| Tampering with history | Per-org hash-chained audit log, verifiable through `GET /api/v1/audit-log`. Platform registry actions are logged under `_platform`. Finding history is stored as events. | `Service.audit`, `Service.verifyAudit` |
| Silent rule changes | Rule packs never activate directly. A change creates a proposal with a field diff, warnings (e.g. content changed without a version bump, which blocks approval) and an impact assessment. Approval supersedes the old version. Assessments stay pinned to the versions they used and are flagged for reassessment. AI is not involved in rule changes. | `Service.syncRulePacks`, `Service.decideProposal` |
| Evidence over-retention | Evidence has a retention date (`LEGISLATOR_EVIDENCE_RETENTION_DAYS`, default 90). A retention job runs every 6 hours and leaves tombstones. Manual purge is audited. Stored raw inputs follow the same retention. | `Service.runRetention`, `Service.purgeEvidence` |
| Webhook abuse | Webhooks use the same SSRF guard with redirects disabled and HMAC-SHA256 signatures over the raw body. Payloads are redacted. | `src/server/webhooks.ts` |
| Request abuse | 1 MB JSON body limit. JSON content type required. Strict CSP, `X-Content-Type-Options`, `Referrer-Policy: no-referrer` and `X-Frame-Options: DENY` headers. | `src/server/app.ts` |

## Behavioural and AI-safety testing

Behavioural checks, such as cancellation journeys and chatbot self-harm scenarios, use synthetic
accounts against designated test deployments, with human grading. The platform ships a fixed,
synthetic scenario set and never generates harmful content itself. Transcripts must be redacted
before being referenced as evidence.

## Authentication

Production authentication is meant to be HCG Identity (OIDC). That contract is **not yet
verified**, so `LEGISLATOR_AUTH_MODE=oidc` deliberately fails at startup and no issuer is
hard-coded. See [integrations/HCG.md](integrations/HCG.md). Local development uses seeded
development identities (`local-dev`), which the server refuses when `LEGISLATOR_ENV=production`.

## Known gaps (milestone 1)

- No rate limiting per user or token yet (only per-scan budgets and job concurrency).
- The SQLite database file is not encrypted at rest. Secrets inside it are encrypted; evidence
  is redacted but not encrypted.
- There is no master key rotation command yet.
- Dynamic (JavaScript-executing) scanning is planned. It needs a sandboxed browser with network
  egress pinned to the same SSRF policy.
- The dependency surface is small (zod, cheerio, esbuild at build time). Run `npm audit` in CI.

## Reporting

Report suspected vulnerabilities privately to the repository owners. Do not open a public issue.
