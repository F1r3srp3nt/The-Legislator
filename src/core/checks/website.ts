import type { CheckDefinition, CheckOutcome, EvidenceDraft } from './types.ts';
import { notTested } from './types.ts';
import {
  excerptAround,
  hostOf,
  htmlPages,
  isPrivacyLink,
  policyText,
  privacyPolicyPages,
  scanIsComplete,
  scanLimitation,
  stripHash,
  thirdPartyDestinations,
  vendorDisclosure,
} from './helpers.ts';
import {
  AI_DISCLOSURE_TERMS,
  AI_SIGNAL_TERMS,
  CANCELLATION_TERMS,
  COOKIE_POLICY_TERMS,
  DATA_CATEGORIES,
  GDPR_ART13_ELEMENTS,
  RENEWAL_DISCLOSURE_TERMS,
  SUBSCRIPTION_TERMS,
  TRIAL_TERMS,
  findTerms,
} from '../catalog/lexicon.ts';
import { EEA_COUNTRIES } from '../catalog/vendors.ts';
import type { WebsiteScan } from '../inputs.ts';

const NO_WEBSITE = 'No website scan in scope (no start URL configured or the scan did not run).';

function site(scan: WebsiteScan): string {
  return scan.startUrls.map((u) => hostOf(u) ?? u).join(', ');
}

function base(scan: WebsiteScan, partial: Partial<CheckOutcome>): CheckOutcome {
  return {
    result: 'inconclusive',
    summary: '',
    observed: '',
    expected: '',
    confidence: 'medium',
    severity: 'medium',
    component: `website:${site(scan)}`,
    key: 'main',
    limitations: scanLimitation(scan),
    evidence: [],
    ...partial,
  };
}

function pageEvidence(scan: WebsiteScan, summary: string, data: Record<string, unknown>, source?: string): EvidenceDraft {
  return { kind: 'page_inventory', collectedAt: scan.finishedAt, source: source ?? scan.startUrls[0], summary, data };
}

// ---------------------------------------------------------------- F01
export const privacyDiscoverable: CheckDefinition = {
  id: 'web.privacy.discoverable',
  family: 'F01-privacy-information',
  title: 'Privacy information is discoverable and accessible from the entry page',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'suspected_violation',
  description: 'Follows privacy links from entry pages, probes well-known privacy paths, and confirms the target is reachable (2xx) and contains privacy content.',
  limitations: ['A missing link on crawled pages does not prove that privacy information is unavailable elsewhere (other domains, in-app, at sign-up).'],
  run({ inputs }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const entryUrls = new Set(scan.pages.filter((p) => p.depth === 0).flatMap((p) => [stripHash(p.url), stripHash(p.finalUrl)]));
    const policies = privacyPolicyPages(scan);
    const linkedFromEntry = scan.privacyCandidates.filter((c) => entryUrls.has(stripHash(c.foundOn)));
    const policyUrls = new Set(policies.flatMap((p) => [stripHash(p.url), stripHash(p.finalUrl)]));
    const entryLinkWorks = linkedFromEntry.some((c) => policyUrls.has(stripHash(c.url)));
    const brokenCandidates = scan.privacyCandidates.filter((c) => {
      const page = scan.pages.find((p) => stripHash(p.url) === stripHash(c.url));
      return page && (page.status >= 400 || page.status === 0);
    });
    const evidence: EvidenceDraft[] = [
      pageEvidence(scan, 'Privacy link candidates and classified policy pages', {
        candidates: scan.privacyCandidates.slice(0, 20),
        policyPages: policies.map((p) => ({ url: p.finalUrl, status: p.status, textLength: p.text.length, fetchedAt: p.fetchedAt, sha256: p.sha256 })),
        brokenCandidates: brokenCandidates.map((c) => c.url),
      }),
    ];
    if (entryLinkWorks) {
      return [base(scan, {
        result: 'passed',
        summary: 'A privacy notice is linked from the entry page and is accessible.',
        observed: `Entry page links to ${linkedFromEntry.map((c) => c.url).filter((u) => policyUrls.has(stripHash(u))).slice(0, 3).join(', ')}, which returned privacy content.`,
        expected: 'Privacy information is easily accessible, e.g. linked from the entry page.',
        confidence: 'high',
        severity: 'info',
        evidence,
      })];
    }
    if (policies.length > 0) {
      return [base(scan, {
        result: 'failed',
        summary: 'Privacy information exists but is not linked from the entry page.',
        observed: `Privacy content found at ${policies[0].finalUrl}, but no working link to it was found on the entry page(s).`,
        expected: 'Privacy information is easily accessible, e.g. linked from the entry page.',
        confidence: 'medium',
        severity: 'medium',
        evidence,
      })];
    }
    if (brokenCandidates.length > 0) {
      return [base(scan, {
        result: 'failed',
        summary: 'Privacy link(s) found but the target is inaccessible.',
        observed: `Privacy link target(s) returned errors: ${brokenCandidates.slice(0, 3).map((c) => c.url).join(', ')}.`,
        expected: 'Privacy links resolve to accessible privacy information.',
        confidence: 'high',
        severity: 'high',
        evidence,
      })];
    }
    if (!scanIsComplete(scan)) {
      return [base(scan, {
        result: 'inconclusive',
        summary: 'No privacy information located before the scan ended early.',
        observed: `Scan status "${scan.completeness}" after ${scan.pages.length} page(s); no privacy link or notice found so far.`,
        expected: 'Privacy information is easily accessible.',
        confidence: 'low',
        severity: 'medium',
        evidence,
      })];
    }
    return [base(scan, {
      result: 'failed',
      summary: 'No privacy information found on any crawled page or well-known path.',
      observed: `Crawled ${scan.pages.length} page(s) and probed well-known privacy paths; no privacy link or privacy content found.`,
      expected: 'Privacy information is easily accessible from the service.',
      confidence: 'medium',
      severity: 'high',
      evidence,
      limitations: [...scanLimitation(scan), 'Privacy information could exist outside the crawled scope (other domain, app, sign-up flow). Confirm before concluding.'],
    })];
  },
};

export const privacyLinkCoverage: CheckDefinition = {
  id: 'web.privacy.link-coverage',
  family: 'F01-privacy-information',
  title: 'Privacy link present on every crawled page',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'Measures the share of crawled HTML pages that carry a privacy link (commonly in the footer).',
  limitations: ['Only crawled pages are considered.'],
  run({ inputs }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const pages = htmlPages(scan).filter((p) => !privacyPolicyPages(scan).includes(p));
    if (!pages.length) return [base(scan, { result: 'inconclusive', summary: 'No HTML pages crawled.', observed: 'No pages.', expected: 'Privacy link on pages.', confidence: 'low' })];
    const missing = pages.filter((p) => !p.links.some((l) => isPrivacyLink(l.href, l.text)));
    const evidence = [pageEvidence(scan, 'Pages without a privacy link', { pagesChecked: pages.length, missing: missing.slice(0, 25).map((p) => p.url) })];
    if (!missing.length) {
      return [base(scan, { result: 'passed', summary: `All ${pages.length} crawled page(s) link to privacy information.`, observed: `${pages.length}/${pages.length} pages carry a privacy link.`, expected: 'A privacy link on each page.', confidence: 'high', severity: 'info', evidence })];
    }
    return [base(scan, {
      result: 'failed',
      summary: `${missing.length} of ${pages.length} crawled page(s) lack a privacy link.`,
      observed: `Pages without a privacy link: ${missing.slice(0, 5).map((p) => p.url).join(', ')}${missing.length > 5 ? ', …' : ''}.`,
      expected: 'A privacy link on each page (good practice; CalOPPA requires conspicuous posting).',
      confidence: 'high',
      severity: 'low',
      evidence,
    })];
  },
};

export const privacyContentElements: CheckDefinition = {
  id: 'web.privacy.content-elements',
  family: 'F01-privacy-information',
  title: 'Privacy notice addresses the core information elements (heuristic)',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'manual_legal_assessment_required',
  description: 'Keyword heuristic for GDPR Art. 13 information elements in the located privacy notice (multilingual).',
  limitations: ['Keyword presence does not establish that information is accurate, complete, or clearly worded.', 'Absence of a keyword does not prove the topic is missing (synonyms, images, linked sub-pages).'],
  run({ inputs }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const policy = policyText(scan);
    if (!policy) {
      return [base(scan, { result: 'inconclusive', summary: 'No privacy notice located; content could not be evaluated.', observed: 'No privacy notice located.', expected: 'Privacy notice addresses required information elements.', confidence: 'low' })];
    }
    const present: string[] = [];
    const missing: string[] = [];
    for (const el of GDPR_ART13_ELEMENTS) {
      if (findTerms(policy, el.terms).length) present.push(el.id);
      else if (el.id !== 'dpo') missing.push(el.id);
    }
    const evidence = [pageEvidence(scan, 'Information-element keyword coverage', { present, missing, elements: GDPR_ART13_ELEMENTS.map((e) => ({ id: e.id, label: e.label })) }, privacyPolicyPages(scan)[0]?.finalUrl)];
    if (!missing.length) {
      return [base(scan, { result: 'passed', summary: 'All core information elements appear to be addressed (keyword heuristic).', observed: `Elements detected: ${present.join(', ')}.`, expected: 'Notice addresses the information elements of GDPR Art. 13.', confidence: 'low', severity: 'info', evidence })];
    }
    return [base(scan, {
      result: 'failed',
      summary: `Possibly missing information elements: ${missing.join(', ')}.`,
      observed: `No keywords found for: ${missing.map((m) => GDPR_ART13_ELEMENTS.find((e) => e.id === m)?.label).join('; ')}.`,
      expected: 'Notice addresses the information elements of GDPR Art. 13 (where GDPR applies).',
      confidence: 'low',
      severity: 'medium',
      evidence,
    })];
  },
};

// ---------------------------------------------------------------- F02
export const formDataCategories: CheckDefinition = {
  id: 'web.disclosure.form-data-categories',
  family: 'F02-collection-vs-disclosure',
  title: 'Data categories collected by forms are described in the privacy notice',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'Infers data categories from form fields (type, name, autocomplete, label) and checks the privacy notice mentions each.',
  limitations: ['Forms rendered by JavaScript or behind log-in are not observed.', 'Category inference from field names is heuristic.'],
  run({ inputs }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const collected = new Map<string, { label: string; pages: Set<string>; fields: Set<string> }>();
    for (const page of htmlPages(scan)) {
      for (const form of page.forms) {
        for (const f of form.fields) {
          if (['hidden', 'submit', 'button', 'checkbox', 'radio', 'search'].includes(f.type)) continue;
          const hay = `${f.name} ${f.label}`;
          for (const cat of DATA_CATEGORIES) {
            if (cat.inputTypes.includes(f.type) || cat.autocomplete.includes(f.autocomplete) || cat.fieldPatterns.test(hay)) {
              const cur = collected.get(cat.id) ?? { label: cat.label, pages: new Set(), fields: new Set() };
              cur.pages.add(page.url);
              cur.fields.add(f.name || f.label || f.type);
              collected.set(cat.id, cur);
              break;
            }
          }
        }
      }
    }
    const inventory = [...collected.entries()].map(([id, v]) => ({ category: id, label: v.label, fields: [...v.fields].slice(0, 10), pages: [...v.pages].slice(0, 5) }));
    const evidence: EvidenceDraft[] = [{ kind: 'form_inventory', collectedAt: scan.finishedAt, source: scan.startUrls[0], summary: 'Data categories inferred from form fields (field names only, no values)', data: { inventory } }];
    if (!collected.size) {
      return [base(scan, {
        result: scanIsComplete(scan) ? 'not_applicable' : 'inconclusive',
        summary: 'No personal-data form fields observed on crawled pages.',
        observed: 'No forms collecting personal data were observed.',
        expected: 'Collected categories are disclosed.',
        confidence: 'medium',
        severity: 'info',
        evidence,
      })];
    }
    const policy = policyText(scan);
    if (!policy) {
      return [base(scan, { result: 'inconclusive', summary: 'Forms collect personal data but no privacy notice was located to compare against.', observed: `Collected: ${inventory.map((i) => i.label).join(', ')}.`, expected: 'Collected categories are disclosed in the privacy notice.', confidence: 'low', evidence })];
    }
    const undisclosed = [...collected.keys()].filter((id) => !findTerms(policy, DATA_CATEGORIES.find((c) => c.id === id)!.policyTerms).length);
    if (!undisclosed.length) {
      return [base(scan, { result: 'passed', summary: 'All inferred categories are mentioned in the privacy notice.', observed: `Collected and mentioned: ${inventory.map((i) => i.label).join(', ')}.`, expected: 'Collected categories are disclosed.', confidence: 'medium', severity: 'info', evidence })];
    }
    return [base(scan, {
      result: 'failed',
      summary: `Collected but not described: ${undisclosed.map((id) => collected.get(id)!.label).join(', ')}.`,
      observed: undisclosed.map((id) => `${collected.get(id)!.label} via field(s) ${[...collected.get(id)!.fields].slice(0, 3).join(', ')} on ${[...collected.get(id)!.pages][0]}`).join('; '),
      expected: 'The privacy notice describes each category of personal data collected.',
      confidence: 'medium',
      severity: undisclosed.includes('health') || undisclosed.includes('national_id') ? 'high' : 'medium',
      evidence,
    })];
  },
};

export const cookiesDisclosed: CheckDefinition = {
  id: 'web.disclosure.cookies',
  family: 'F02-collection-vs-disclosure',
  title: 'Cookies set by the site are disclosed',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'Records Set-Cookie headers observed on crawled responses (names and attributes only) and checks the privacy/cookie notice mentions cookies.',
  limitations: ['Cookies set by JavaScript or third-party responses are not observed by the static scanner.'],
  run({ inputs }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const cookies = new Map<string, { persistent: boolean; secure: boolean; httpOnly: boolean; sameSite: string; page: string }>();
    for (const p of scan.pages) for (const c of p.setCookies) if (!cookies.has(c.name)) cookies.set(c.name, { ...c, page: p.url });
    const evidence: EvidenceDraft[] = [{ kind: 'cookie_observation', collectedAt: scan.finishedAt, source: scan.startUrls[0], summary: 'Cookies set in HTTP responses without any consent interaction (names and attributes only; values never stored)', data: { cookies: [...cookies.entries()].map(([name, c]) => ({ name, ...c })) } }];
    if (!cookies.size) {
      return [base(scan, { result: 'not_applicable', summary: 'No cookies set in HTTP responses of crawled pages.', observed: 'No Set-Cookie headers observed.', expected: 'Cookies are disclosed.', confidence: 'medium', severity: 'info', evidence })];
    }
    const policy = policyText(scan) ?? normalizeAll(scan);
    const mentioned = findTerms(policy, COOKIE_POLICY_TERMS);
    if (mentioned.length) {
      return [base(scan, { result: 'passed', summary: `${cookies.size} cookie(s) observed; cookies are described.`, observed: `Cookies: ${[...cookies.keys()].join(', ')}; notice mentions: ${mentioned.join(', ')}.`, expected: 'Cookies and similar technologies are disclosed.', confidence: 'medium', severity: 'info', evidence })];
    }
    return [base(scan, {
      result: 'failed',
      summary: `${cookies.size} cookie(s) set but no cookie information found.`,
      observed: `Cookies set without consent interaction: ${[...cookies.keys()].join(', ')}; no mention of cookies found.`,
      expected: 'Users receive clear information about cookies; non-essential cookies require prior consent (ePrivacy Art. 5(3) / ekomloven § 3-15).',
      confidence: 'medium',
      severity: 'medium',
      evidence,
    })];
  },
};

function normalizeAll(scan: WebsiteScan): string {
  return htmlPages(scan).map((p) => p.text.toLowerCase()).join('\n');
}

export const trackersBeforeConsent: CheckDefinition = {
  id: 'web.consent.trackers-before-consent',
  family: 'F02-collection-vs-disclosure',
  title: 'Advertising/analytics/session-replay scripts load before consent',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'Flags executable tracker scripts present in initial HTML (consent-gated scripts with non-JavaScript types are excluded).',
  limitations: ['Consent managers that block scripts at runtime are not executed, so a tracker may still be gated in practice — verify in a browser.'],
  run({ inputs }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const trackers = thirdPartyDestinations(scan).filter((d) => d.vendor && ['advertising', 'analytics', 'session_replay', 'attribution', 'tag_manager'].includes(d.vendor.category));
    const cmp = thirdPartyDestinations(scan).some((d) => d.vendor?.category === 'consent_management');
    const evidence: EvidenceDraft[] = [{ kind: 'network_destination', collectedAt: scan.finishedAt, source: scan.startUrls[0], summary: 'Tracker scripts declared in initial HTML', data: { trackers: trackers.map((t) => ({ host: t.host, vendor: t.vendor?.name, kinds: t.kinds, pages: t.pages.slice(0, 3) })), consentManagerDetected: cmp } }];
    if (!trackers.length) {
      return [base(scan, { result: 'passed', summary: 'No executable tracker scripts found in initial HTML.', observed: 'No known trackers declared before consent.', expected: 'No non-essential trackers before consent.', confidence: 'medium', severity: 'info', evidence })];
    }
    return [base(scan, {
      result: cmp ? 'inconclusive' : 'failed',
      summary: cmp
        ? `Trackers declared alongside a consent manager (${trackers.map((t) => t.vendor!.name).join(', ')}); runtime gating must be verified.`
        : `Trackers load without a detected consent mechanism: ${trackers.map((t) => t.vendor!.name).join(', ')}.`,
      observed: `Executable scripts for ${trackers.map((t) => `${t.vendor!.name} (${t.host})`).join(', ')} in initial HTML.`,
      expected: 'Non-essential storage/access on the user device only after valid consent.',
      confidence: cmp ? 'low' : 'medium',
      severity: 'medium',
      evidence,
    })];
  },
};

// ---------------------------------------------------------------- F03
export const aiDisclosure: CheckDefinition = {
  id: 'web.ai.disclosure',
  family: 'F03-ai-disclosure',
  title: 'AI interaction / AI-generated content is disclosed where AI is offered',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'Detects AI chat/generation signals (AI vendor endpoints, page text) and looks for disclosure statements on the same pages.',
  limitations: ['Disclosures inside dynamically loaded chat widgets are not visible to static inspection.', 'Whether a disclosure is "clear and distinguishable" at first interaction requires human review.'],
  run({ inputs, profile }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const aiVendors = thirdPartyDestinations(scan).filter((d) => d.vendor?.category === 'ai_service');
    const signalPages = htmlPages(scan).filter((p) => findTerms(p.text, AI_SIGNAL_TERMS).length > 0);
    const declared = profile.ai.chatbot === 'yes' || profile.ai.generatesSyntheticContent === 'yes';
    const evidence: EvidenceDraft[] = [{ kind: 'page_inventory', collectedAt: scan.finishedAt, source: scan.startUrls[0], summary: 'AI signals and disclosure statements', data: { aiVendorDestinations: aiVendors.map((v) => v.host), signalPages: signalPages.map((p) => ({ url: p.url, signals: findTerms(p.text, AI_SIGNAL_TERMS), disclosures: findTerms(p.text, AI_DISCLOSURE_TERMS), excerpt: excerptAround(p.text, findTerms(p.text, AI_SIGNAL_TERMS)[0] ?? '') })).slice(0, 10) } }];
    if (!aiVendors.length && !signalPages.length) {
      if (declared) {
        return [base(scan, { result: 'inconclusive', summary: 'Profile declares AI interaction but no AI surface was observed on crawled pages.', observed: 'No AI signals on crawled pages.', expected: 'AI interaction disclosed at first interaction.', confidence: 'low', severity: 'medium', evidence })];
      }
      return [base(scan, { result: scanIsComplete(scan) ? 'not_applicable' : 'inconclusive', summary: 'No AI interaction surface observed.', observed: 'No AI signals on crawled pages.', expected: 'n/a', confidence: 'medium', severity: 'info', evidence })];
    }
    const undisclosed = signalPages.filter((p) => !findTerms(p.text, AI_DISCLOSURE_TERMS).length);
    if (signalPages.length && !undisclosed.length) {
      return [base(scan, { result: 'passed', summary: 'Pages with AI features carry an AI disclosure statement.', observed: `${signalPages.length} page(s) with AI signals all include disclosure wording.`, expected: 'People are informed that they interact with an AI system.', confidence: 'medium', severity: 'info', evidence })];
    }
    if (!signalPages.length) {
      return [base(scan, { result: 'inconclusive', summary: 'AI vendor endpoints referenced but the AI surface is dynamic; disclosure must be verified in the running product.', observed: `AI destinations: ${aiVendors.map((v) => v.host).join(', ')}.`, expected: 'People are informed that they interact with an AI system.', confidence: 'low', severity: 'medium', evidence })];
    }
    return [base(scan, {
      result: 'failed',
      summary: `AI features without a visible AI disclosure on ${undisclosed.length} page(s).`,
      observed: `AI signals without disclosure wording on: ${undisclosed.slice(0, 5).map((p) => p.url).join(', ')}.`,
      expected: 'People are informed that they interact with an AI system, unless obvious from context.',
      confidence: 'medium',
      severity: 'medium',
      evidence,
    })];
  },
};

// ---------------------------------------------------------------- F04
export const thirdPartyDisclosed: CheckDefinition = {
  id: 'web.thirdparty.destinations-disclosed',
  family: 'F04-third-party-recipients',
  title: 'Third-party destinations are disclosed as recipients',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'Maps third-party hosts referenced by pages to known vendors and checks the privacy notice names them or their category.',
  limitations: ['A referenced destination shows the browser would contact it; it does not prove which personal data is transmitted.', 'Unrecognised hosts are listed for manual review.'],
  run({ inputs }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const dests = thirdPartyDestinations(scan);
    const known = dests.filter((d) => d.vendor?.personalDataLikely);
    const unknown = dests.filter((d) => !d.vendor);
    const policy = policyText(scan);
    const rows = known.map((d) => ({ host: d.host, vendor: d.vendor!.name, category: d.vendor!.category, kinds: d.kinds, disclosure: policy ? vendorDisclosure(policy, d.vendor!) : null }));
    const evidence: EvidenceDraft[] = [{ kind: 'network_destination', collectedAt: scan.finishedAt, source: scan.startUrls[0], summary: 'Third-party destinations declared by crawled pages', data: { recognised: rows, unrecognised: unknown.map((d) => ({ host: d.host, kinds: d.kinds })).slice(0, 50) } }];
    const lim = [...scanLimitation(scan)];
    if (unknown.length) lim.push(`Unrecognised third-party hosts need manual classification: ${unknown.slice(0, 8).map((d) => d.host).join(', ')}${unknown.length > 8 ? ', …' : ''}.`);
    if (!known.length) {
      return [base(scan, { result: unknown.length ? 'inconclusive' : 'passed', summary: unknown.length ? 'Only unrecognised third-party destinations found.' : 'No third-party destinations likely to receive personal data were found.', observed: `${dests.length} third-party destination(s).`, expected: 'Recipients of personal data are disclosed.', confidence: 'medium', severity: 'info', evidence, limitations: lim })];
    }
    if (!policy) {
      return [base(scan, { result: 'inconclusive', summary: 'Third-party recipients detected but no privacy notice located to compare against.', observed: `Vendors: ${rows.map((r) => r.vendor).join(', ')}.`, expected: 'Recipients disclosed.', confidence: 'low', evidence, limitations: lim })];
    }
    const undisclosed = rows.filter((r) => r.disclosure?.level === 'none');
    const categoryOnly = rows.filter((r) => r.disclosure?.level === 'category');
    if (categoryOnly.length) lim.push(`Disclosed only by category (acceptable under GDPR Art. 13(1)(e) "categories of recipients", but verify): ${categoryOnly.map((r) => r.vendor).join(', ')}.`);
    if (!undisclosed.length) {
      return [base(scan, { result: 'passed', summary: 'All recognised third-party recipients are named or covered by a category in the notice.', observed: rows.map((r) => `${r.vendor}: ${r.disclosure?.level}`).join('; '), expected: 'Recipients disclosed.', confidence: 'medium', severity: 'info', evidence, limitations: lim })];
    }
    return [base(scan, {
      result: 'failed',
      summary: `Third-party recipients not disclosed: ${undisclosed.map((r) => r.vendor).join(', ')}.`,
      observed: undisclosed.map((r) => `${r.vendor} (${r.host}, ${r.kinds.join('/')}) not named and its category is not described`).join('; '),
      expected: 'The privacy notice identifies recipients or categories of recipients of personal data.',
      confidence: 'medium',
      severity: undisclosed.some((r) => ['advertising', 'session_replay'].includes(r.category)) ? 'high' : 'medium',
      evidence,
      limitations: lim,
    })];
  },
};

export const transfersDisclosed: CheckDefinition = {
  id: 'web.thirdparty.transfers-disclosed',
  family: 'F04-third-party-recipients',
  title: 'Transfers outside the EEA are addressed in the notice',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'manual_legal_assessment_required',
  description: 'If recognised vendors headquartered outside the EEA are referenced, checks the notice mentions third-country transfers and safeguards.',
  limitations: ['Vendor headquarters do not establish where data is processed (EU regions, adequacy decisions such as the EU-US Data Privacy Framework).'],
  run({ inputs }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const nonEea = thirdPartyDestinations(scan).filter((d) => d.vendor?.personalDataLikely && !EEA_COUNTRIES.has(d.vendor.hq));
    const evidence: EvidenceDraft[] = [{ kind: 'network_destination', collectedAt: scan.finishedAt, source: scan.startUrls[0], summary: 'Vendors headquartered outside the EEA', data: { vendors: nonEea.map((d) => ({ vendor: d.vendor!.name, hq: d.vendor!.hq, host: d.host })) } }];
    if (!nonEea.length) return [base(scan, { result: 'not_applicable', summary: 'No recognised non-EEA vendors referenced.', observed: 'None.', expected: 'n/a', confidence: 'medium', severity: 'info', evidence })];
    const policy = policyText(scan);
    if (!policy) return [base(scan, { result: 'inconclusive', summary: 'Non-EEA vendors referenced; no privacy notice located.', observed: nonEea.map((d) => d.vendor!.name).join(', '), expected: 'Transfers and safeguards described.', confidence: 'low', evidence })];
    const terms = findTerms(policy, GDPR_ART13_ELEMENTS.find((e) => e.id === 'transfers')!.terms);
    if (terms.length) return [base(scan, { result: 'passed', summary: 'The notice addresses third-country transfers.', observed: `Transfer wording found (${terms.join(', ')}).`, expected: 'Transfers and safeguards described.', confidence: 'low', severity: 'info', evidence })];
    return [base(scan, {
      result: 'failed',
      summary: `Non-EEA vendors referenced (${nonEea.map((d) => d.vendor!.name).join(', ')}) but transfers are not mentioned.`,
      observed: 'No wording about third countries, safeguards, adequacy or SCCs found in the notice.',
      expected: 'Where personal data is transferred to third countries, the notice describes the transfer and safeguards (GDPR Art. 13(1)(f)).',
      confidence: 'low',
      severity: 'medium',
      evidence,
    })];
  },
};

// ---------------------------------------------------------------- F06
export const sensitivePaths: CheckDefinition = {
  id: 'web.exposure.sensitive-paths',
  family: 'F06-storage-exposure',
  title: 'Well-known sensitive files are not publicly served',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'suspected_violation',
  description: 'Requests a short, fixed list of well-known sensitive paths (e.g. /.env, /.git/HEAD) on in-scope hosts and recognises content signatures. Bodies are never stored.',
  limitations: ['Only a fixed list of paths is probed; this is not a full exposure assessment.'],
  run({ inputs }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    if (!scan.probes.length) return [notTested('Exposure probes were disabled or not run for this scope.', `website:${site(scan)}`)];
    const exposed = scan.probes.filter((p) => p.signature);
    const evidence: EvidenceDraft[] = scan.probes.map((p) => ({ kind: 'http_response', collectedAt: p.fetchedAt, source: p.url, summary: `${p.path} → HTTP ${p.status}${p.signature ? ` (signature: ${p.signature})` : ''}`, data: { status: p.status, contentType: p.contentType, bytes: p.bytes, signature: p.signature }, sha256: p.sha256 }));
    if (!exposed.length) return [base(scan, { result: 'passed', summary: `None of ${scan.probes.length} probed sensitive paths is served.`, observed: scan.probes.map((p) => `${p.path}:${p.status}`).join(', '), expected: 'Sensitive files not publicly accessible.', confidence: 'high', severity: 'info', evidence })];
    return [base(scan, {
      result: 'failed',
      summary: `Sensitive file(s) publicly served: ${exposed.map((p) => p.path).join(', ')}.`,
      observed: exposed.map((p) => `${p.url} returned HTTP ${p.status} with ${p.signature} content (${p.bytes} bytes; body not stored)`).join('; '),
      expected: 'Configuration, source-control and backup files are never publicly accessible.',
      confidence: 'high',
      severity: exposed.some((p) => ['dotenv', 'sql-dump', 'private-key'].includes(p.signature!)) ? 'critical' : 'high',
      evidence,
    })];
  },
};

// ---------------------------------------------------------------- F07
export const reviewsInventory: CheckDefinition = {
  id: 'web.reviews.inventory',
  family: 'F07-reviews-testimonials',
  title: 'Reviews and testimonials inventory (provenance review required)',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'manual_legal_assessment_required',
  description: 'Locates reviews, ratings and testimonials (markup, structured data, review widgets) so their provenance can be reviewed by a human.',
  limitations: ['Automated inspection cannot establish that a review is fake; writing style is not evidence of fabrication. Provenance records are required.'],
  run({ inputs, profile }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const pages = htmlPages(scan).filter((p) => p.reviewMarkers > 0 || p.jsonLdTypes.some((t) => /Review|AggregateRating/.test(t)));
    const widgets = thirdPartyDestinations(scan).filter((d) => d.vendor?.category === 'reviews');
    const evidence: EvidenceDraft[] = [{ kind: 'page_inventory', collectedAt: scan.finishedAt, source: scan.startUrls[0], summary: 'Pages displaying reviews/testimonials', data: { pages: pages.map((p) => ({ url: p.url, markers: p.reviewMarkers, structuredData: p.jsonLdTypes.filter((t) => /Review|Rating/.test(t)) })), widgets: widgets.map((w) => w.vendor!.name) } }];
    if (!pages.length && !widgets.length) {
      const declared = profile.reviews.displaysReviewsOrTestimonials === 'yes';
      return [base(scan, { result: declared || !scanIsComplete(scan) ? 'inconclusive' : 'not_applicable', summary: declared ? 'Profile declares reviews but none were observed on crawled pages.' : 'No reviews or testimonials observed.', observed: 'None observed.', expected: 'n/a', confidence: 'medium', severity: 'info', evidence })];
    }
    return [base(scan, {
      result: 'inconclusive',
      summary: `Reviews/testimonials found on ${pages.length} page(s)${widgets.length ? ` and via ${widgets.map((w) => w.vendor!.name).join(', ')}` : ''}; provenance must be verified by a reviewer.`,
      observed: `Review content on: ${pages.slice(0, 5).map((p) => p.url).join(', ')}.`,
      expected: 'Reviews and testimonials originate from genuine customers; incentives and material connections are disclosed; the review verification process is described (EU UCPD Art. 7(6)).',
      confidence: 'high',
      severity: 'medium',
      evidence,
    })];
  },
};

// ---------------------------------------------------------------- F08 / F09
function subscriptionPages(scan: WebsiteScan) {
  return htmlPages(scan).filter((p) => findTerms(p.text, SUBSCRIPTION_TERMS).length || findTerms(p.text, TRIAL_TERMS).length);
}

export const renewalTerms: CheckDefinition = {
  id: 'web.subscription.renewal-terms',
  family: 'F09-trial-renewal',
  title: 'Trial/subscription offers state renewal and charging terms near the offer',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'On pages advertising trials or subscriptions, looks for automatic renewal / charge-after-trial wording.',
  limitations: ['Checkout pages behind log-in or payment are not inspected.', 'Presence of wording does not establish that it is clear and conspicuous or that consent is captured.'],
  run({ inputs, profile }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const pages = subscriptionPages(scan);
    const trialPages = pages.filter((p) => findTerms(p.text, TRIAL_TERMS).length);
    const relevant = trialPages.length ? trialPages : pages;
    const evidence: EvidenceDraft[] = [{ kind: 'page_inventory', collectedAt: scan.finishedAt, source: scan.startUrls[0], summary: 'Subscription/trial offer pages and renewal wording', data: { pages: relevant.slice(0, 10).map((p) => ({ url: p.url, offers: [...findTerms(p.text, TRIAL_TERMS), ...findTerms(p.text, SUBSCRIPTION_TERMS)], renewalWording: findTerms(p.text, RENEWAL_DISCLOSURE_TERMS) })) } }];
    if (!relevant.length) {
      const declared = profile.commerce.subscriptions === 'yes' || profile.commerce.freeTrials === 'yes';
      return [base(scan, { result: declared || !scanIsComplete(scan) ? 'inconclusive' : 'not_applicable', summary: declared ? 'Profile declares subscriptions/trials but no offer page was observed (may be behind log-in or in-app).' : 'No subscription or trial offers observed.', observed: 'None observed.', expected: 'n/a', confidence: 'low', severity: 'info', evidence })];
    }
    const missing = relevant.filter((p) => !findTerms(p.text, RENEWAL_DISCLOSURE_TERMS).length);
    if (!missing.length) return [base(scan, { result: 'passed', summary: 'Offer pages include renewal/charging wording.', observed: `${relevant.length} offer page(s) with renewal wording.`, expected: 'Material terms disclosed before billing information is obtained.', confidence: 'low', severity: 'info', evidence })];
    return [base(scan, {
      result: 'failed',
      summary: `Offer page(s) without renewal or post-trial charging wording: ${missing.slice(0, 3).map((p) => p.url).join(', ')}.`,
      observed: `${trialPages.length ? 'Trial' : 'Subscription'} offer without automatic-renewal / charge wording on ${missing.length} page(s).`,
      expected: 'Clear and conspicuous disclosure of renewal, price, charging frequency and cancellation before billing information is obtained.',
      confidence: 'medium',
      severity: 'high',
      evidence,
    })];
  },
};

export const cancellationInfo: CheckDefinition = {
  id: 'web.subscription.cancellation-info',
  family: 'F08-cancellation',
  title: 'Cancellation information is published where subscriptions are offered',
  mode: 'website',
  kind: 'automated',
  conclusionCeiling: 'potential_risk',
  description: 'If subscription offers are observed, looks for cancellation instructions on crawled pages.',
  limitations: ['Published instructions do not prove that the cancellation mechanism works; behavioural testing with a synthetic account is required.'],
  run({ inputs, profile }) {
    const scan = inputs.website;
    if (!scan || scan.completeness === 'not_run') return [notTested(NO_WEBSITE)];
    const offers = subscriptionPages(scan);
    if (!offers.length) {
      const declared = profile.commerce.subscriptions === 'yes';
      return [base(scan, { result: declared || !scanIsComplete(scan) ? 'inconclusive' : 'not_applicable', summary: declared ? 'Profile declares subscriptions but no offer was observed.' : 'No subscription offers observed.', observed: 'None observed.', expected: 'n/a', confidence: 'low', severity: 'info' })];
    }
    const withCancel = htmlPages(scan).filter((p) => findTerms(p.text, CANCELLATION_TERMS).length);
    const evidence: EvidenceDraft[] = [{ kind: 'page_inventory', collectedAt: scan.finishedAt, source: scan.startUrls[0], summary: 'Cancellation information', data: { offerPages: offers.slice(0, 5).map((p) => p.url), cancellationPages: withCancel.slice(0, 10).map((p) => ({ url: p.url, excerpt: excerptAround(p.text, findTerms(p.text, CANCELLATION_TERMS)[0]) })) } }];
    if (withCancel.length) return [base(scan, { result: 'passed', summary: 'Cancellation information is published.', observed: `Cancellation wording on ${withCancel.length} page(s).`, expected: 'Simple cancellation mechanism, described to users.', confidence: 'low', severity: 'info', evidence })];
    return [base(scan, {
      result: 'failed',
      summary: 'Subscriptions are offered but no cancellation information was found on crawled pages.',
      observed: `Subscription offers on ${offers.length} page(s); no cancellation wording anywhere in the crawl.`,
      expected: 'Consumers can find how to cancel; cancellation is as easy as sign-up.',
      confidence: 'low',
      severity: 'medium',
      evidence,
    })];
  },
};

export const WEBSITE_CHECKS: CheckDefinition[] = [
  privacyDiscoverable,
  privacyLinkCoverage,
  privacyContentElements,
  formDataCategories,
  cookiesDisclosed,
  trackersBeforeConsent,
  aiDisclosure,
  thirdPartyDisclosed,
  transfersDisclosed,
  sensitivePaths,
  reviewsInventory,
  renewalTerms,
  cancellationInfo,
];
