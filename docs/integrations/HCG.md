# HCG integration

> **EVERYTHING IS INTERCHANGEABLE.** The Legislator talks to other HCG systems only through
> versioned JSON contracts (`schemas/*.json`), connectors listed in the connector registry, and
> signed webhooks. No HCG system is called directly from core code.

## Current state (milestone 1)

| HCG system | Status | What exists now | What is needed |
|---|---|---|---|
| **HCG Identity** (OIDC) | **planned, blocked on contract** | Config keys `HCG_IDENTITY_ISSUER`, `HCG_IDENTITY_AUDIENCE`, `HCG_IDENTITY_JWKS_URI` exist and default to empty. `LEGISLATOR_AUTH_MODE=oidc` fails at startup on purpose. | A verified issuer, audience, JWKS location, claim mapping (subject, org, roles) and migration timeline from the Identity team. |
| **HCG Connect** / central authorization | planned | Connector registry entry `hcg.connect`. Local RBAC roles map onto a future grant model. | A contract for grants and scopes. |
| **ERP / App Access** | planned | Products, components and links (`legislator.profile/v1`) can be created through the API. | An inventory export contract for import. |
| **Executable Maker / Store / Store Manager** | planned callers; gate API implemented locally | `GET /api/v1/products/:id/release-gate?ref=&commit=` returns `pass`, `blocked` or `no_assessment` for an **exact build**. Policy via `PUT /products/:id/gate-policy`; exceptions with owner, reason, scope and expiry via `POST /products/:id/gate-exceptions`. | A service identity for callers (after Identity) and agreement on blocking categories. |
| **Server / System Tester** | planned | Webhooks `assessment.completed`, `assessment.failed`, `assessment.cancelled`, `finding.regressed`, `rule_change.proposed`, `rule_change.decided`. Envelope `legislator.event/v1`, HMAC-SHA256 signature in `X-Legislator-Signature`. | Subscriber URLs registered per environment. |
| **HCG AI** | planned, **only with a verified contract** | Nothing. Evaluation is deterministic and does not use AI. | A verified contract. Any AI role would be limited to drafting suggestions for humans. AI must not create sources, change rules or decide categories. |

## Contracts inspected

At scaffolding time (2026-12-02) the repository contained no HCG Identity, Connect or Store
contract documents, and this session had no access to other HCG repositories. **No HCG
endpoint, issuer or client ID has been invented or hard-coded.** When contracts become
available, add them under `docs/integrations/contracts/` and implement the adapter behind the
existing configuration keys.

## Constraints honoured during scaffolding

- No production grants were created, no production clients were registered and no existing HCG
  system was changed.
- Environment configuration is explicit. Every external value comes from an environment
  variable; see `.env.example`.
- Local development authentication (`local-dev`) is isolated: seeded `*.hcg.local` and
  `*.other.local` users exist only in the local database and are refused in production.

## Versioned schemas

`npm run schemas` writes JSON Schemas to `schemas/`:

- `legislator.profile/v1`, `legislator.scope/v1`, `legislator.rule/v1`, `legislator.rulepack/v1`
  and `legislator.report/v1`
- the component schemas for finding, observation, evidence, component and component link

They are also served at `GET /api/v1/schemas/:name`. A breaking change requires a new `/v2`
identifier; v1 keeps being served.

## Webhook verification (consumer side)

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
const expected = 'sha256=' + createHmac('sha256', signingSecret).update(rawBody).digest('hex');
const ok = timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers['x-legislator-signature']));
```
