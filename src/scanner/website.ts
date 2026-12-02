/**
 * Bounded website scanner. Fetches HTML pages within an explicit host scope,
 * extracts normalized facts (links, forms, declared resources, cookies set,
 * structured data), and never executes page scripts. All extracted content is
 * untrusted data: it is size-bounded and scanned for prompt-injection markers,
 * which are recorded as warnings only.
 */
import * as cheerio from 'cheerio';
import type { Budget } from '../core/schemas/assessment.ts';
import type { CookieRecord, FormRecord, PageRecord, ProbeRecord, ResourceRecord, WebsiteScan } from '../core/inputs.ts';
import { INJECTION_PATTERNS, REVIEW_MARKER_RE, WELL_KNOWN_PRIVACY_PATHS } from '../core/catalog/lexicon.ts';
import { vendorsForInlineScript } from '../core/catalog/vendors.ts';
import { isPrivacyLink, stripHash } from '../core/checks/helpers.ts';
import { sha256, truncate } from '../core/util.ts';
import { safeFetch, ScopeError, type FetchScope } from './safe-fetch.ts';

export interface WebsiteScanOptions {
  startUrls: string[];
  allowedHosts: string[];
  allowPrivateNetwork: boolean;
  respectRobots: boolean;
  exposureProbes: boolean;
  budget: Budget;
  signal?: AbortSignal;
  onProgress?: (p: { phase: string; pagesFetched: number; queued: number; url?: string }) => void;
}

export const SENSITIVE_PROBES: Array<{ path: string; signature: string; test: (body: Buffer, contentType: string) => boolean }> = [
  { path: '/.env', signature: 'dotenv', test: (b, ct) => !/html/i.test(ct) && (b.toString('utf8').match(/^[A-Z][A-Z0-9_]{2,}=.*$/gm)?.length ?? 0) >= 2 },
  { path: '/.git/HEAD', signature: 'git-head', test: (b) => /^ref: refs\//.test(b.toString('utf8')) },
  { path: '/.git/config', signature: 'git-config', test: (b) => /^\[core\]/m.test(b.toString('utf8')) },
  { path: '/backup.sql', signature: 'sql-dump', test: (b, ct) => !/html/i.test(ct) && /(CREATE TABLE|INSERT INTO)/i.test(b.toString('utf8')) },
  { path: '/.DS_Store', signature: 'ds-store', test: (b) => b.subarray(4, 8).toString('latin1') === 'Bud1' },
  { path: '/server-status', signature: 'apache-status', test: (b) => /Apache Server Status/i.test(b.toString('utf8')) },
  { path: '/phpinfo.php', signature: 'phpinfo', test: (b) => /phpinfo\(\)|PHP Version/i.test(b.toString('utf8')) },
];

const SKIP_EXT = /\.(png|jpe?g|gif|svg|webp|ico|css|js|mjs|map|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|zip|gz|tar|rar|7z|dmg|exe|apk|ipa|pdf|docx?|xlsx?|pptx?|json|xml|txt)$/i;
const JS_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'module', 'text/ecmascript', 'application/ecmascript']);

export function parseSetCookie(header: string): CookieRecord {
  const parts = header.split(';').map((p) => p.trim());
  const name = (parts[0] ?? '').split('=')[0].slice(0, 128);
  const attrs = parts.slice(1).map((p) => p.toLowerCase());
  return {
    name,
    secure: attrs.includes('secure'),
    httpOnly: attrs.includes('httponly'),
    sameSite: attrs.find((a) => a.startsWith('samesite='))?.split('=')[1] ?? '',
    persistent: attrs.some((a) => a.startsWith('expires=') || a.startsWith('max-age=')),
  };
}

export function detectInjection(text: string): string[] {
  const out: string[] = [];
  for (const re of INJECTION_PATTERNS) {
    const m = text.match(re);
    if (m && m.index !== undefined) out.push(truncate(text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).replace(/\s+/g, ' '), 200));
  }
  return out;
}

function collectJsonLdTypes(v: unknown, out: Set<string>, depth = 0): void {
  if (depth > 6 || out.size > 50) return;
  if (Array.isArray(v)) v.forEach((x) => collectJsonLdTypes(x, out, depth + 1));
  else if (v && typeof v === 'object') {
    const t = (v as Record<string, unknown>)['@type'];
    if (typeof t === 'string') out.add(t);
    if (Array.isArray(t)) t.forEach((x) => typeof x === 'string' && out.add(x));
    for (const x of Object.values(v as Record<string, unknown>)) collectJsonLdTypes(x, out, depth + 1);
  }
}

/** Parses one HTML document into a PageRecord (pure; exported for tests). */
export function parsePage(html: string, meta: { url: string; finalUrl: string; status: number; contentType: string; depth: number; bytes: number; fetchedAt: string; setCookies: string[] }): PageRecord {
  const $ = cheerio.load(html);
  const base = meta.finalUrl;
  const abs = (h: string | undefined) => {
    if (!h) return null;
    try {
      const u = new URL(h, base);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
    } catch {
      return null;
    }
  };
  const resources: ResourceRecord[] = [];
  const push = (url: string | null, kind: ResourceRecord['kind']) => {
    if (url && resources.length < 500) resources.push({ url, kind });
  };
  let inline = '';
  $('script').each((_, el) => {
    const type = ($(el).attr('type') ?? '').toLowerCase().trim();
    if (!JS_TYPES.has(type)) return; // consent-gated (text/plain) or data scripts do not execute
    const src = $(el).attr('src');
    if (src) push(abs(src), 'script');
    else if (inline.length < 200_000) inline += `${$(el).text()}\n`;
  });
  $('iframe[src]').each((_, el) => push(abs($(el).attr('src')), 'iframe'));
  $('img[src]').each((_, el) => push(abs($(el).attr('src')), 'img'));
  $('link[href]').each((_, el) => {
    const rel = ($(el).attr('rel') ?? '').toLowerCase();
    if (/stylesheet/.test(rel)) push(abs($(el).attr('href')), 'stylesheet');
    else if (/preconnect|dns-prefetch/.test(rel)) push(abs($(el).attr('href')), 'preconnect');
  });
  $('video[src], audio[src], source[src]').each((_, el) => push(abs($(el).attr('src')), 'media'));
  $('form').each((_, el) => push(abs($(el).attr('action') ?? meta.finalUrl), 'form_action'));

  const forms: FormRecord[] = [];
  $('form').slice(0, 30).each((_, f) => {
    const fields = $(f)
      .find('input, select, textarea')
      .slice(0, 60)
      .map((__, el) => {
        const id = $(el).attr('id');
        const label = (id ? $(`label[for="${id.replace(/"/g, '')}"]`).text() : '') || $(el).attr('aria-label') || $(el).attr('placeholder') || $(el).closest('label').text() || '';
        return {
          name: ($(el).attr('name') ?? '').slice(0, 100),
          type: (($(el).attr('type') ?? (el.tagName === 'textarea' ? 'textarea' : el.tagName === 'select' ? 'select' : 'text')) as string).toLowerCase().slice(0, 30),
          autocomplete: ($(el).attr('autocomplete') ?? '').toLowerCase().slice(0, 50),
          label: label.replace(/\s+/g, ' ').trim().slice(0, 120),
          required: $(el).attr('required') !== undefined,
        };
      })
      .get();
    forms.push({ action: abs($(f).attr('action') ?? meta.finalUrl) ?? '', method: ($(f).attr('method') ?? 'get').toLowerCase(), fields });
  });

  const jsonLd = new Set<string>();
  $('script[type="application/ld+json"]').slice(0, 20).each((_, el) => {
    try {
      collectJsonLdTypes(JSON.parse($(el).text().slice(0, 100_000)), jsonLd);
    } catch {
      /* malformed structured data is ignored */
    }
  });
  let reviewMarkers = 0;
  $('[class], [id], [itemtype]').each((_, el) => {
    if (reviewMarkers > 200) return;
    const s = `${$(el).attr('class') ?? ''} ${$(el).attr('id') ?? ''} ${$(el).attr('itemtype') ?? ''}`;
    if (REVIEW_MARKER_RE.test(s)) reviewMarkers++;
  });

  // Hidden/comment content is also checked for injection markers.
  const comments: string[] = [];
  $('*').contents().each((_, n) => {
    if (n.type === 'comment' && comments.length < 50) comments.push((n as unknown as { data: string }).data ?? '');
  });
  const metaContent = $('meta[content]').map((_, el) => $(el).attr('content') ?? '').get().join(' ');

  const links = $('a[href]')
    .slice(0, 1000)
    .map((_, el) => {
      const href = abs($(el).attr('href'));
      if (!href) return null;
      const inFooter = $(el).closest('footer, [class*="footer"], [id*="footer"]').length > 0;
      return { href, text: $(el).text().replace(/\s+/g, ' ').trim().slice(0, 200) || ($(el).attr('aria-label') ?? '').slice(0, 200), inFooter };
    })
    .get()
    .filter(Boolean) as PageRecord['links'];

  $('script, style, noscript, template, svg').remove();
  const text = truncate($('body').text().replace(/\s+/g, ' ').trim(), 100_000);
  const injectionSignals = [...detectInjection(text), ...detectInjection(comments.join('\n')), ...detectInjection(metaContent)].slice(0, 10);

  return {
    url: meta.url,
    finalUrl: meta.finalUrl,
    status: meta.status,
    contentType: meta.contentType,
    depth: meta.depth,
    bytes: meta.bytes,
    fetchedAt: meta.fetchedAt,
    sha256: sha256(html),
    title: $('title').first().text().trim().slice(0, 200),
    lang: ($('html').attr('lang') ?? '').slice(0, 20),
    text,
    links,
    resources,
    inlineVendorIds: vendorsForInlineScript(inline).map((v) => v.id),
    forms,
    jsonLdTypes: [...jsonLd],
    reviewMarkers,
    setCookies: meta.setCookies.slice(0, 50).map(parseSetCookie),
    injectionSignals,
  };
}

function parseRobots(txt: string): string[] {
  const disallow: string[] = [];
  let applies = false;
  for (const raw of txt.split(/\r?\n/).slice(0, 2000)) {
    const line = raw.split('#')[0].trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [, k, v] = m;
    if (k.toLowerCase() === 'user-agent') applies = v.trim() === '*' || /legislator/i.test(v);
    else if (applies && k.toLowerCase() === 'disallow' && v.trim()) disallow.push(v.trim());
  }
  return disallow;
}

export async function scanWebsite(opts: WebsiteScanOptions): Promise<WebsiteScan> {
  const startedAt = new Date().toISOString();
  const deadline = Date.now() + opts.budget.maxDurationMs;
  const allowedHosts = opts.allowedHosts.length ? opts.allowedHosts : opts.startUrls.map((u) => new URL(u).hostname);
  const scope: FetchScope = { allowedHosts, allowPrivateNetwork: opts.allowPrivateNetwork };
  const result: WebsiteScan = { startUrls: opts.startUrls, allowedHosts, pages: [], privacyCandidates: [], probes: [], completeness: 'complete', errors: [], blocked: [], robotsDisallowed: [], bytesFetched: 0, startedAt, finishedAt: startedAt };

  const robots = new Map<string, string[]>();
  const seen = new Set<string>();
  const depthSkipped = new Set<string>();
  const queue: Array<{ url: string; depth: number; priority: number }> = [];
  const enqueue = (url: string, depth: number, priority = 0) => {
    const key = stripHash(url);
    if (seen.has(key)) return;
    seen.add(key);
    queue.push({ url: key, depth, priority });
    queue.sort((a, b) => b.priority - a.priority || a.depth - b.depth);
  };
  opts.startUrls.forEach((u) => enqueue(u, 0, 10));

  const budgetLeft = () => {
    if (opts.signal?.aborted) {
      result.completeness = 'cancelled';
      return false;
    }
    if (Date.now() > deadline || result.bytesFetched >= opts.budget.maxTotalBytes) {
      result.completeness = 'budget_exhausted';
      return false;
    }
    return true;
  };

  const fetchOne = async (url: string) => {
    const res = await safeFetch(url, scope, { maxBytes: opts.budget.maxBytesPerResponse, timeoutMs: opts.budget.requestTimeoutMs, signal: opts.signal });
    result.bytesFetched += res.body.length;
    return res;
  };

  const robotsFor = async (u: URL) => {
    if (!opts.respectRobots) return [];
    if (robots.has(u.host)) return robots.get(u.host)!;
    let rules: string[] = [];
    try {
      const r = await fetchOne(`${u.protocol}//${u.host}/robots.txt`);
      if (r.status === 200) rules = parseRobots(r.body.toString('utf8'));
    } catch {
      /* no robots.txt */
    }
    robots.set(u.host, rules);
    return rules;
  };

  let pagesFetched = 0;
  let privacyProbed = false;
  while (budgetLeft()) {
    let item = queue.shift();
    if (!item && !privacyProbed) {
      // Before finishing, probe well-known privacy paths if no privacy information has been found.
      privacyProbed = true;
      if (!result.privacyCandidates.length) {
        for (const start of opts.startUrls) for (const p of WELL_KNOWN_PRIVACY_PATHS) enqueue(new URL(p, start).toString(), 1, 5);
      }
      item = queue.shift();
    }
    if (!item) break;
    if (pagesFetched >= opts.budget.maxPages) {
      result.completeness = 'budget_exhausted';
      break;
    }
    const u = new URL(item.url);
    const disallow = await robotsFor(u);
    if (disallow.some((d) => u.pathname.startsWith(d))) {
      result.robotsDisallowed.push(item.url);
      continue;
    }
    opts.onProgress?.({ phase: 'crawl', pagesFetched, queued: queue.length, url: item.url });
    try {
      const res = await fetchOne(item.url);
      pagesFetched++;
      const contentType = String(res.headers['content-type'] ?? '');
      const setCookie = res.headers['set-cookie'];
      const cookies = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
      const fetchedAt = new Date().toISOString();
      if (!/html/i.test(contentType)) {
        result.pages.push({ url: item.url, finalUrl: res.finalUrl, status: res.status, contentType, depth: item.depth, bytes: res.body.length, fetchedAt, sha256: sha256(res.body), title: '', lang: '', text: '', links: [], resources: [], inlineVendorIds: [], forms: [], jsonLdTypes: [], reviewMarkers: 0, setCookies: cookies.map(parseSetCookie), injectionSignals: [] });
        continue;
      }
      const page = parsePage(res.body.toString('utf8'), { url: item.url, finalUrl: res.finalUrl, status: res.status, contentType, depth: item.depth, bytes: res.body.length, fetchedAt, setCookies: cookies });
      if (res.truncated) result.errors.push(`Response truncated at ${opts.budget.maxBytesPerResponse} bytes: ${item.url}`);
      result.pages.push(page);
      // Well-known privacy path that returned a page counts as a candidate (found by probing, not by a link).
      if (item.priority === 5 && res.status === 200) result.privacyCandidates.push({ url: item.url, foundOn: '(well-known path probe)', text: '' });
      if (res.status >= 400) continue;
      for (const l of page.links) {
        let lu: URL;
        try {
          lu = new URL(l.href);
        } catch {
          continue;
        }
        const privacy = isPrivacyLink(l.href, l.text);
        if (privacy && !result.privacyCandidates.some((c) => stripHash(c.url) === stripHash(l.href) && c.foundOn === page.url)) {
          result.privacyCandidates.push({ url: l.href, foundOn: page.url, text: l.text });
        }
        const inScope = allowedHosts.some((h) => h.toLowerCase() === lu.hostname.toLowerCase());
        if (!inScope) continue;
        if (SKIP_EXT.test(lu.pathname)) continue;
        if (item.depth + 1 > opts.budget.maxDepth && !privacy) {
          depthSkipped.add(stripHash(l.href));
          continue;
        }
        enqueue(l.href, item.depth + 1, privacy ? 8 : 0);
      }
    } catch (e) {
      const err = e as ScopeError;
      if (err.code === 'cancelled' || opts.signal?.aborted) {
        result.completeness = 'cancelled';
        break;
      }
      if (err instanceof ScopeError && ['out_of_scope', 'private_address', 'scheme', 'credentials'].includes(err.code)) result.blocked.push(`${item.url}: ${err.message}`);
      else result.errors.push(`${item.url}: ${(e as Error).message}`);
      result.pages.push({ url: item.url, finalUrl: item.url, status: 0, contentType: '', depth: item.depth, bytes: 0, fetchedAt: new Date().toISOString(), sha256: '', title: '', lang: '', text: '', links: [], resources: [], inlineVendorIds: [], forms: [], jsonLdTypes: [], reviewMarkers: 0, setCookies: [], injectionSignals: [] });
    }
  }
  if (result.completeness === 'complete' && queue.length) result.completeness = 'budget_exhausted';
  // Links beyond maxDepth that were never visited mean the crawl did not cover the site:
  // absence-based checks must treat this as incomplete rather than conclusive.
  const unvisitedDeep = [...depthSkipped].filter((u) => !seen.has(stripHash(u)));
  if (unvisitedDeep.length && result.completeness === 'complete') {
    result.completeness = 'budget_exhausted';
    result.errors.push(`depth limit ${opts.budget.maxDepth} reached; ${unvisitedDeep.length} in-scope link(s) not visited`);
  }

  if (opts.exposureProbes && result.completeness !== 'cancelled') {
    const origins = [...new Set(opts.startUrls.map((s) => new URL(s).origin))];
    for (const origin of origins) {
      for (const probe of SENSITIVE_PROBES) {
        if (opts.signal?.aborted) break;
        const url = `${origin}${probe.path}`;
        opts.onProgress?.({ phase: 'exposure-probes', pagesFetched, queued: 0, url });
        try {
          const res = await safeFetch(url, scope, { maxBytes: 64 * 1024, timeoutMs: opts.budget.requestTimeoutMs, signal: opts.signal, maxRedirects: 0 });
          result.bytesFetched += res.body.length;
          const ct = String(res.headers['content-type'] ?? '');
          const sig = res.status === 200 && probe.test(res.body, ct) ? probe.signature : null;
          const rec: ProbeRecord = { path: probe.path, url, status: res.status, contentType: ct.slice(0, 100), bytes: res.body.length, signature: sig, sha256: sha256(res.body), fetchedAt: new Date().toISOString() };
          result.probes.push(rec); // body itself is never retained
        } catch (e) {
          result.errors.push(`probe ${url}: ${(e as Error).message}`);
        }
      }
    }
  }
  if (opts.signal?.aborted) result.completeness = 'cancelled';
  result.finishedAt = new Date().toISOString();
  opts.onProgress?.({ phase: 'done', pagesFetched, queued: queue.length });
  return result;
}
