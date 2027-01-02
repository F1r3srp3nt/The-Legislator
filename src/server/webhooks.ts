/**
 * Outbound webhooks: versioned JSON envelopes signed with HMAC-SHA256.
 * Delivery uses the same SSRF guard as scanning (private targets refused
 * unless explicitly enabled for development).
 */
import type { Service } from './service.ts';
import { hmacSign } from './security.ts';
import { safeFetch } from '../scanner/safe-fetch.ts';
import { newId, nowIso } from '../core/util.ts';
import { redactValue } from '../core/redact.ts';

export const WEBHOOK_EVENTS = ['assessment.completed', 'assessment.cancelled', 'assessment.failed', 'finding.regressed', 'rule_change.proposed', 'rule_change.decided'] as const;

export class Webhooks {
  readonly #svc: Service;
  readonly #allowPrivate: boolean;
  constructor(svc: Service, allowPrivate: boolean) {
    this.#svc = svc;
    this.#allowPrivate = allowPrivate;
  }

  async emit(orgId: string, event: string, data: unknown): Promise<void> {
    const hooks = this.#svc.webhooksFor(orgId, event);
    for (const h of hooks) {
      const envelope = { schemaVersion: 'legislator.event/v1', id: newId('evt'), type: event, occurredAt: nowIso(), organization: orgId, data: redactValue(data).value };
      const body = JSON.stringify(envelope);
      const secret = this.#svc.secretValue(orgId, String(h.secret_id));
      let status = 'failed';
      let error: string | null = null;
      let attempts = 0;
      for (; attempts < 3 && status !== 'delivered'; attempts++) {
        try {
          // Same SSRF guard as scanning: scope = webhook host, DNS pinned, no redirects followed.
          const u = new URL(String(h.url));
          const res = await safeFetch(u.toString(), { allowedHosts: [u.hostname], allowPrivateNetwork: this.#allowPrivate }, { method: 'POST', body, maxBytes: 4096, timeoutMs: 5000, maxRedirects: 0, headers: { 'content-type': 'application/json', 'x-legislator-event': event, 'x-legislator-signature': hmacSign(secret, body), 'user-agent': 'TheLegislator-Webhooks/0.1' } });
          const code = res.status;
          if (code >= 200 && code < 300) status = 'delivered';
          else error = `HTTP ${code}`;
        } catch (e) {
          error = (e as Error).message;
          if (/private|scope|scheme|credentials/i.test(error)) break;
        }
      }
      this.#svc.recordDelivery(orgId, String(h.id), event, envelope, status, attempts, error);
    }
  }
}

