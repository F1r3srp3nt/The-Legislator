/**
 * Redaction applied to all evidence, reports, logs and API output derived from
 * scanned content. Goal: never place tokens, credentials or unnecessary personal
 * data into evidence or exports. Redaction is conservative (over-redacts).
 */

const PATTERNS: Array<{ name: string; re: RegExp; replace?: (m: string, ...g: string[]) => string }> = [
  { name: 'private_key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { name: 'bearer', re: /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, replace: (_m, kind) => `${kind} [REDACTED]` },
  { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g },
  { name: 'aws_access_key', re: /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { name: 'github_token', re: /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { name: 'slack_token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'stripe_key', re: /\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}\b/g },
  { name: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { name: 'anthropic_openai_key', re: /\bsk-(ant-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: 'legislator_token', re: /\b(?:lgt_|lgr_|whsec_)[A-Za-z0-9_-]{16,}/g },
  {
    name: 'assignment',
    re: /\b([A-Za-z0-9_.-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth[_-]?token|authorization)[A-Za-z0-9_.-]*)(\s*[:=]\s*|"\s*:\s*")(["']?)([^\s"'&,;<>]{4,})/gi,
    replace: (_m, key, sep, q) => `${key}${sep}${q}[REDACTED]`,
  },
  {
    name: 'url_credential_param',
    re: /([?&](?:token|access_token|id_token|key|api_key|apikey|sig|signature|X-Amz-Signature|X-Amz-Credential|password|secret|code)=)[^&#\s"'<>]+/gi,
    replace: (_m, p) => `${p}[REDACTED]`,
  },
  { name: 'url_userinfo', re: /(\bhttps?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, replace: (_m, p) => `${p}[REDACTED]@` },
  {
    name: 'email',
    re: /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g,
    replace: (_m, first, domain) => `${first}***@${domain}`,
  },
  { name: 'payment_card', re: /\b(?:\d[ -]?){13,19}\b/g },
  { name: 'national_id_no', re: /\b\d{6}\s?\d{5}\b/g },
];

export interface RedactionResult {
  text: string;
  redactions: number;
}

export function redactText(input: string, extraSecrets: readonly string[] = []): RedactionResult {
  let text = input;
  let redactions = 0;
  for (const s of extraSecrets) {
    if (s && s.length >= 4 && text.includes(s)) {
      const parts = text.split(s);
      redactions += parts.length - 1;
      text = parts.join('[REDACTED]');
    }
  }
  for (const p of PATTERNS) {
    text = text.replace(p.re, (...args: unknown[]) => {
      redactions++;
      if (p.replace) {
        const groups = args.slice(1, -2).map((g) => (typeof g === 'string' ? g : ''));
        return p.replace(args[0] as string, ...groups);
      }
      return '[REDACTED]';
    });
  }
  return { text, redactions };
}

/** Deep-redacts all string leaves of a JSON-like value. Keys that look sensitive are blanked entirely. */
export function redactValue<T>(value: T, extraSecrets: readonly string[] = []): { value: T; redactions: number } {
  let count = 0;
  const SENSITIVE_KEY = /^(authorization|cookie|set-cookie|password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|credentials?)$/i;
  const VERBATIM_KEY = /^(sha256|contentHash|fingerprint|id|ruleId|checkId|observationId|evidenceIds|schemaVersion|collectedAt|recordedAt|generatedAt|startedAt|finishedAt|fetchedAt|probedAt)$/;
  const walk = (v: unknown, key?: string): unknown => {
    if (key && VERBATIM_KEY.test(key)) return v;
    if (typeof v === 'string') {
      if (key && SENSITIVE_KEY.test(key)) {
        count++;
        return '[REDACTED]';
      }
      const r = redactText(v, extraSecrets);
      count += r.redactions;
      return r.text;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = walk(x, k);
      return out;
    }
    return v;
  };
  const out = walk(value) as T;
  return { value: out, redactions: count };
}
