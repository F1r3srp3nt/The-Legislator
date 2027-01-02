import { createHash, randomBytes } from 'node:crypto';

export const APP_NAME = 'The Legislator';
export const APP_VERSION = '0.1.0';

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Random, URL-safe identifier with a readable prefix. */
export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString('base64url')}`;
}

/** Deterministic identifier derived from content (used inside the pure core). */
export function stableId(prefix: string, ...parts: string[]): string {
  return `${prefix}_${sha256(parts.join('\u0000')).slice(0, 16)}`;
}

/** Canonical JSON (sorted keys) for hashing and diffing. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = sortKeys(v);
    }
    return out;
  }
  return value;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…[truncated ${s.length - max} chars]`;
}

export function uniq<T>(xs: Iterable<T>): T[] {
  return [...new Set(xs)];
}
