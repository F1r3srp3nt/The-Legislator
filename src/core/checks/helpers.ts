import type { PageRecord, WebsiteScan } from '../inputs.ts';
import { PRIVACY_CONTENT_TERMS, PRIVACY_PATH_RE, PRIVACY_LINK_TERMS, findTerms, normalizeText } from '../catalog/lexicon.ts';
import { vendorForHost, VENDORS, type Vendor } from '../catalog/vendors.ts';
import { truncate } from '../util.ts';

export function htmlPages(scan: WebsiteScan): PageRecord[] {
  return scan.pages.filter((p) => p.status >= 200 && p.status < 300 && /html/i.test(p.contentType));
}

export function isPrivacyLink(href: string, text: string): boolean {
  const t = normalizeText(text);
  if (PRIVACY_LINK_TERMS.some((term) => t === term || t.includes(term))) return true;
  try {
    return PRIVACY_PATH_RE.test(new URL(href).pathname);
  } catch {
    return false;
  }
}

/** Pages that were fetched successfully and actually contain privacy information. */
export function privacyPolicyPages(scan: WebsiteScan): PageRecord[] {
  const candidateUrls = new Set(scan.privacyCandidates.map((c) => stripHash(c.url)));
  return htmlPages(scan).filter((p) => {
    const looksLikePolicy = candidateUrls.has(stripHash(p.url)) || candidateUrls.has(stripHash(p.finalUrl)) || PRIVACY_PATH_RE.test(safePath(p.finalUrl));
    return looksLikePolicy && p.text.length >= 300 && findTerms(p.text, PRIVACY_CONTENT_TERMS).length >= 2;
  });
}

export function policyText(scan: WebsiteScan | undefined): string | null {
  if (!scan) return null;
  const pages = privacyPolicyPages(scan);
  if (!pages.length) return null;
  return normalizeText(pages.map((p) => p.text).join('\n'));
}

export function stripHash(u: string): string {
  return u.split('#')[0];
}

export function safePath(u: string): string {
  try {
    return new URL(u).pathname;
  } catch {
    return '';
  }
}

export function hostOf(u: string): string | null {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Registrable-domain approximation: last two labels (three for common 2nd-level ccTLDs). */
export function siteOf(host: string): string {
  const parts = host.split('.');
  const twoLevel = /^(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(parts.slice(-2).join('.'));
  return parts.slice(twoLevel ? -3 : -2).join('.');
}

export interface DestinationObservation {
  host: string;
  vendor?: Vendor;
  kinds: string[];
  pages: string[];
}

/** Third-party destinations referenced by crawled pages (declared in markup or inline script signatures). */
export function thirdPartyDestinations(scan: WebsiteScan): DestinationObservation[] {
  const firstParty = new Set(scan.allowedHosts.map((h) => siteOf(h.toLowerCase())));
  const byHost = new Map<string, DestinationObservation>();
  for (const page of htmlPages(scan)) {
    for (const r of page.resources) {
      const host = hostOf(r.url);
      if (!host || firstParty.has(siteOf(host))) continue;
      const cur = byHost.get(host) ?? { host, vendor: vendorForHost(host), kinds: [], pages: [] };
      if (!cur.kinds.includes(r.kind)) cur.kinds.push(r.kind);
      if (!cur.pages.includes(page.url) && cur.pages.length < 10) cur.pages.push(page.url);
      byHost.set(host, cur);
    }
    for (const vid of page.inlineVendorIds) {
      const v = VENDORS.find((x) => x.id === vid);
      if (!v) continue;
      const host = `inline:${v.id}`;
      const cur = byHost.get(host) ?? { host, vendor: v, kinds: [], pages: [] };
      if (!cur.kinds.includes('inline_script_signature')) cur.kinds.push('inline_script_signature');
      if (!cur.pages.includes(page.url) && cur.pages.length < 10) cur.pages.push(page.url);
      byHost.set(host, cur);
    }
  }
  return [...byHost.values()].sort((a, b) => a.host.localeCompare(b.host));
}

export const CATEGORY_DISCLOSURE_TERMS: Record<string, string[]> = {
  analytics: ['analytics', 'statistics', 'statistikk', 'analyse', 'web analytics'],
  advertising: ['advertising', 'advertisers', 'marketing partners', 'annonsering', 'reklame', 'markedsføring', 'werbung', 'publicité'],
  tag_manager: ['tag manager', 'analytics'],
  session_replay: ['session recording', 'session replay', 'heatmap', 'opptak av økter'],
  chat_support: ['customer support', 'support chat', 'live chat', 'kundeservice', 'kundestøtte'],
  ai_service: ['ai provider', 'artificial intelligence', 'language model', 'kunstig intelligens'],
  payments: ['payment provider', 'payment processor', 'betalingsleverandør', 'betalingsløsning'],
  error_monitoring: ['error monitoring', 'crash report', 'feilrapport', 'error reporting'],
  crm_marketing: ['newsletter', 'email marketing', 'nyhetsbrev', 'crm'],
  social_embed: ['social media', 'sosiale medier'],
  video: ['video', 'embedded content', 'innebygd innhold'],
  fonts_cdn: ['content delivery', 'cdn', 'fonts'],
  consent_management: ['consent management', 'cookie banner', 'samtykke'],
  reviews: ['review platform', 'reviews', 'anmeldelser'],
  subscriptions: ['subscription management', 'abonnement'],
  attribution: ['attribution', 'mobile measurement', 'advertising'],
};

export type DisclosureLevel = 'named' | 'category' | 'none';

export function vendorDisclosure(policy: string, vendor: Vendor): { level: DisclosureLevel; matched: string[] } {
  const named = vendor.aliases.filter((a) => a.length > 3 && policy.includes(a));
  if (named.length) return { level: 'named', matched: named };
  const cat = (CATEGORY_DISCLOSURE_TERMS[vendor.category] ?? []).filter((t) => policy.includes(t));
  if (cat.length) return { level: 'category', matched: cat };
  return { level: 'none', matched: [] };
}

export function excerptAround(text: string, term: string, radius = 120): string {
  const i = text.toLowerCase().indexOf(term.toLowerCase());
  if (i < 0) return '';
  return truncate(text.slice(Math.max(0, i - radius), i + term.length + radius), radius * 2 + term.length + 40);
}

export function scanIsComplete(scan: WebsiteScan): boolean {
  return scan.completeness === 'complete';
}

export function scanLimitation(scan: WebsiteScan): string[] {
  const out = [`Static HTML inspection of ${scan.pages.length} page(s); scripts were not executed, so dynamically injected content and runtime network requests are not observed.`];
  if (scan.completeness !== 'complete') out.push(`Website scan ended with status "${scan.completeness}"; unvisited pages may change the result.`);
  if (scan.robotsDisallowed.length) out.push(`${scan.robotsDisallowed.length} URL(s) skipped due to robots.txt.`);
  if (scan.blocked.length) out.push(`${scan.blocked.length} request(s) blocked by scope/network policy.`);
  return out;
}
