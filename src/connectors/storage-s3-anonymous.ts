/**
 * Connector: S3-compatible anonymous storage probe (implemented).
 *
 * Performs only unauthenticated, read-only requests:
 *   GET  <endpoint>?list-type=2&max-keys=N   (ListObjectsV2)
 *   HEAD <endpoint>/<protected key>          (for owner-designated protected keys)
 * Object bodies are never downloaded. Works with AWS S3 virtual-hosted endpoints,
 * GCS XML API, MinIO and other S3-compatible services.
 */
import type { StorageTarget } from '../core/schemas/assessment.ts';
import type { StorageObjectRecord, StorageProbe } from '../core/inputs.ts';
import { safeFetch, type FetchScope } from '../scanner/safe-fetch.ts';

const SENSITIVE_KEY_PATTERNS: Array<[RegExp, string]> = [
  [/\.(sql|sql\.gz|dump|bak|backup)$/i, 'database dump / backup'],
  [/(^|\/)\.env(\.|$)|\.pem$|\.key$|id_rsa|credentials|secrets?\.(json|ya?ml)$/i, 'credentials or keys'],
  [/\.(csv|xlsx?|jsonl|parquet)$/i, 'tabular data export'],
  [/(user|customer|member|patient|employee|payroll|invoice|passport|export|personal)[^/]*\.(csv|json|xlsx?|pdf|zip)$/i, 'likely personal data'],
  [/\.(zip|tar|tar\.gz|tgz|7z)$/i, 'archive'],
  [/(^|\/)(backups?|dumps?|exports?|private|internal)\//i, 'non-public folder name'],
];

export function classifyKey(key: string): string | null {
  for (const [re, reason] of SENSITIVE_KEY_PATTERNS) if (re.test(key)) return reason;
  return null;
}

function guessType(key: string): string {
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', css: 'text/css', js: 'application/javascript', html: 'text/html', pdf: 'application/pdf', csv: 'text/csv', json: 'application/json', sql: 'application/sql', zip: 'application/zip', mp4: 'video/mp4', woff2: 'font/woff2' };
  return map[ext] ?? 'application/octet-stream';
}

/** Minimal ListBucketResult parser (keys and sizes only). */
export function parseListing(xml: string): { objects: Array<{ key: string; size: number }>; truncated: boolean } {
  const objects: Array<{ key: string; size: number }> = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const key = m[1].match(/<Key>([\s\S]*?)<\/Key>/)?.[1] ?? '';
    const size = Number(m[1].match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0);
    if (key) objects.push({ key: key.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').slice(0, 500), size });
    if (objects.length >= 1000) break;
  }
  return { objects, truncated: /<IsTruncated>true<\/IsTruncated>/.test(xml) };
}

export interface StorageProbeOptions {
  allowPrivateNetwork: boolean;
  timeoutMs: number;
  maxKeys?: number;
  signal?: AbortSignal;
}

export async function probeStorage(target: StorageTarget, opts: StorageProbeOptions): Promise<StorageProbe> {
  const endpoint = new URL(target.endpoint);
  const scope: FetchScope = { allowedHosts: [endpoint.hostname], allowPrivateNetwork: opts.allowPrivateNetwork };
  const base: StorageProbe = { name: target.name, endpoint: `${endpoint.origin}${endpoint.pathname}`, intendedVisibility: target.intendedVisibility, expectedPublicContent: target.expectedPublicContent, status: 'ok', listing: 'error', listingHttpStatus: 0, objectsSampled: [], truncated: false, protectedKeyResults: [], probedAt: new Date().toISOString() };
  const listUrl = new URL(endpoint.toString());
  listUrl.search = `list-type=2&max-keys=${opts.maxKeys ?? 200}`;
  try {
    const res = await safeFetch(listUrl.toString(), scope, { maxBytes: 2 * 1024 * 1024, timeoutMs: opts.timeoutMs, signal: opts.signal, maxRedirects: 0, headers: { accept: 'application/xml' } });
    base.listingHttpStatus = res.status;
    const body = res.body.toString('utf8');
    if (res.status === 200 && /<ListBucketResult/.test(body)) {
      base.listing = 'public';
      const { objects, truncated } = parseListing(body);
      base.truncated = truncated;
      base.objectsSampled = objects.slice(0, 200).map<StorageObjectRecord>((o) => ({ key: o.key, size: o.size, contentType: guessType(o.key), sensitiveReason: classifyKey(o.key) }));
    } else if (res.status === 403 || /AccessDenied|AllAccessDisabled/.test(body)) base.listing = 'denied';
    else if (res.status === 404 || /NoSuchBucket/.test(body)) base.listing = 'not_found';
    else {
      base.listing = 'error';
      base.error = `Unexpected listing response HTTP ${res.status}`;
    }
  } catch (e) {
    base.status = 'error';
    base.error = (e as Error).message;
    return base;
  }
  const prefix = endpoint.pathname.endsWith('/') ? endpoint.pathname : `${endpoint.pathname}/`;
  for (const key of target.protectedKeys.slice(0, 50)) {
    if (opts.signal?.aborted) break;
    const u = `${endpoint.origin}${prefix}${key.split('/').map(encodeURIComponent).join('/')}`;
    try {
      const res = await safeFetch(u, scope, { method: 'HEAD', maxBytes: 1024, timeoutMs: opts.timeoutMs, signal: opts.signal, maxRedirects: 0 });
      base.protectedKeyResults.push({ key, httpStatus: res.status, accessible: res.status >= 200 && res.status < 300 });
    } catch (e) {
      base.protectedKeyResults.push({ key, httpStatus: 0, accessible: false });
      base.error = `HEAD ${key}: ${(e as Error).message}`;
    }
  }
  return base;
}
