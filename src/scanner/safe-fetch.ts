/**
 * SSRF-hardened HTTP client used by every inspector and connector.
 *
 * - http/https only, no credentials in URLs, host must be in the explicit scope.
 * - DNS is resolved once and the connection is pinned to the validated address
 *   (prevents DNS-rebinding between check and connect).
 * - Private, loopback, link-local, metadata, CGNAT, multicast and reserved
 *   ranges are refused unless private targets are explicitly enabled.
 * - Redirects are followed manually; each hop is re-validated against scope.
 * - Response bodies are size-bounded and time-bounded; cancellation via AbortSignal.
 */
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import type { LookupFunction } from 'node:net';

export class ScopeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const BLOCKED = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) BLOCKED.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64], ['2001::', 23],
] as const) BLOCKED.addSubnet(addr, prefix, 'ipv6');

/** Returns true if the IP must not be contacted from a public-only scope. */
export function isPrivateAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return BLOCKED.check(ip, 'ipv4');
  if (family === 6) {
    const lower = ip.toLowerCase();
    // IPv4-mapped / NAT64 / IPv4-compatible: check the embedded IPv4 address.
    const mapped = lower.match(/^(?:::ffff:|64:ff9b::|::)(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return BLOCKED.check(mapped[1], 'ipv4');
    const hexMapped = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped) {
      const a = parseInt(hexMapped[1], 16);
      const b = parseInt(hexMapped[2], 16);
      return BLOCKED.check(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`, 'ipv4');
    }
    return BLOCKED.check(lower, 'ipv6');
  }
  return true;
}

export interface FetchScope {
  /** Exact hostnames, or "*.example.com" for subdomains. */
  allowedHosts: string[];
  allowPrivateNetwork: boolean;
}

export function hostAllowed(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  return allowed.some((a) => {
    const x = a.toLowerCase();
    if (x.startsWith('*.')) return h.endsWith(x.slice(1)) && h.length > x.length - 1;
    return h === x;
  });
}

export function validateUrl(raw: string, scope: FetchScope): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ScopeError('invalid_url', `Invalid URL: ${raw.slice(0, 200)}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ScopeError('scheme', `Scheme not allowed: ${u.protocol}`);
  if (u.username || u.password) throw new ScopeError('credentials', 'Credentials in URLs are not allowed');
  if (!hostAllowed(u.hostname, scope.allowedHosts)) throw new ScopeError('out_of_scope', `Host not in scope: ${u.hostname}`);
  return u;
}

export interface SafeResponse {
  url: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string | string[]>;
  body: Buffer;
  truncated: boolean;
  redirects: string[];
  remoteAddress: string;
}

export interface SafeFetchOptions {
  method?: 'GET' | 'HEAD' | 'POST';
  body?: string;
  maxBytes: number;
  timeoutMs: number;
  maxRedirects?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export const USER_AGENT = 'TheLegislator/0.1 (authorized compliance assessment; +https://github.com/f1r3srp3nt/the-legislator)';

async function resolveChecked(hostname: string, scope: FetchScope): Promise<{ address: string; family: number }> {
  const bare = hostname.replace(/^\[|\]$/g, '');
  const literal = net.isIP(bare);
  const addrs = literal ? [{ address: bare, family: literal }] : await dns.promises.lookup(bare, { all: true, verbatim: true });
  if (!addrs.length) throw new ScopeError('dns', `No addresses for ${hostname}`);
  if (!scope.allowPrivateNetwork) {
    const bad = addrs.find((a) => isPrivateAddress(a.address));
    if (bad) throw new ScopeError('private_address', `Refusing private/reserved address ${bad.address} for ${hostname}`);
  }
  return addrs[0];
}

function requestOnce(u: URL, pinned: { address: string; family: number }, opts: SafeFetchOptions): Promise<Omit<SafeResponse, 'url' | 'finalUrl' | 'redirects'>> {
  return new Promise((resolve, reject) => {
    const lookup: LookupFunction = (_host, options, cb) => {
      if ((options as dns.LookupOptions)?.all) (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, [{ address: pinned.address, family: pinned.family }]);
      else cb(null, pinned.address, pinned.family);
    };
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      u,
      {
        method: opts.method ?? 'GET',
        lookup,
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5', 'accept-encoding': 'identity', ...(opts.headers ?? {}) },
        timeout: opts.timeoutMs,
        signal: opts.signal,
        servername: net.isIP(u.hostname) ? undefined : u.hostname,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on('data', (c: Buffer) => {
          if (truncated) return;
          if (size + c.length > opts.maxBytes) {
            chunks.push(c.subarray(0, opts.maxBytes - size));
            size = opts.maxBytes;
            truncated = true;
            res.destroy();
            finish();
            return;
          }
          chunks.push(c);
          size += c.length;
        });
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve({ status: res.statusCode ?? 0, headers: res.headers as Record<string, string | string[]>, body: Buffer.concat(chunks), truncated, remoteAddress: res.socket?.remoteAddress ?? pinned.address });
        };
        res.on('end', finish);
        res.on('close', finish);
        res.on('error', (e) => (done ? undefined : reject(e)));
      },
    );
    req.on('timeout', () => req.destroy(new ScopeError('timeout', `Timed out after ${opts.timeoutMs} ms`)));
    req.on('error', reject);
    req.end(opts.body);
  });
}

export async function safeFetch(rawUrl: string, scope: FetchScope, opts: SafeFetchOptions): Promise<SafeResponse> {
  const redirects: string[] = [];
  let current = validateUrl(rawUrl, scope);
  const maxRedirects = opts.maxRedirects ?? 5;
  for (let i = 0; ; i++) {
    if (opts.signal?.aborted) throw new ScopeError('cancelled', 'Cancelled');
    const pinned = await resolveChecked(current.hostname, scope);
    const res = await requestOnce(current, pinned, opts);
    const loc = res.headers['location'];
    if (res.status >= 300 && res.status < 400 && typeof loc === 'string') {
      if (maxRedirects === 0) return { url: rawUrl, finalUrl: current.toString(), redirects, ...res };
      if (i >= maxRedirects) throw new ScopeError('redirects', `Too many redirects from ${rawUrl}`);
      const next = new URL(loc, current);
      redirects.push(next.toString());
      current = validateUrl(next.toString(), scope); // throws if the redirect leaves scope
      continue;
    }
    return { url: rawUrl, finalUrl: current.toString(), redirects, ...res };
  }
}
