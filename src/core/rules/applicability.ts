import type { ProductProfile } from '../schemas/profile.ts';
import type { Predicate, Rule } from '../schemas/rule.ts';
import type { ApplicabilityResult, Question } from '../schemas/assessment.ts';

/** Three-valued truth. */
export type T3 = true | false | 'unknown';

/** EU member states (for market predicates). Norway/Iceland/Liechtenstein are EEA, not EU. */
export const EU_MEMBER_STATES = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
];
export const EEA_EFTA_STATES = ['NO', 'IS', 'LI'];

/** Questions asked when a fact is unknown. Keys are profile paths. */
export const FACT_QUESTIONS: Record<string, Omit<Question, 'fact' | 'raisedBy'>> = {
  'markets.served': { question: 'Which markets (countries / US states) does the product serve? Include all where users are targeted or the service is offered.', answerType: 'markets' },
  'operator.establishedIn': { question: 'Where is the operator (and any group entity processing the data) established?', answerType: 'markets' },
  'audiences.consumers': { question: 'Is the product offered to consumers (natural persons acting outside a trade or profession)?', answerType: 'tri' },
  'audiences.minors': { question: 'Is the product directed at, or knowingly used by, minors (under 18)?', answerType: 'tri' },
  'audiences.under13': { question: 'Is the product directed to children under 13, or does the operator have actual knowledge of collecting data from children under 13?', answerType: 'tri' },
  'personalData.processes': { question: 'Does the product process any personal data (including identifiers such as IP addresses, device IDs or account emails)?', answerType: 'tri' },
  'personalData.accounts': { question: 'Does the product create user accounts or otherwise store user records that a user could ask to delete?', answerType: 'tri' },
  'personalData.sellsOrShares': { question: 'Does the operator sell personal information or share it for cross-context behavioural advertising?', answerType: 'tri' },
  'transfers.outsideEEA': { question: 'Is personal data transferred to, or accessed from, countries outside the EEA (including by vendors)?', answerType: 'tri' },
  'ai.usesAI': { question: 'Does the product use AI systems (ML models, LLMs, generative AI) in user-facing functions?', answerType: 'tri' },
  'ai.chatbot': { question: 'Does the product provide an AI system that interacts directly with people (e.g. a chatbot or voice assistant)?', answerType: 'tri' },
  'ai.companionChatbot': { question: 'Does the product offer an AI companion / relationship-style chatbot capable of sustaining an ongoing relationship with a user?', answerType: 'tri' },
  'ai.generatesSyntheticContent': { question: 'Does the product generate synthetic audio, image, video or text content?', answerType: 'tri' },
  'ai.emotionRecognitionOrBiometricCategorisation': { question: 'Does the product use emotion recognition or biometric categorisation?', answerType: 'tri' },
  'commerce.subscriptions': { question: 'Does the product sell subscriptions or other recurring charges?', answerType: 'tri' },
  'commerce.autoRenewal': { question: 'Do subscriptions renew automatically (automatic renewal / continuous service)?', answerType: 'tri' },
  'commerce.freeTrials': { question: 'Are free or discounted trials offered that convert to paid plans?', answerType: 'tri' },
  'commerce.billingProviders': { question: 'Which billing providers handle payments (Stripe, App Store, Google Play, …)?', answerType: 'list', options: ['stripe', 'apple_app_store', 'google_play', 'paddle', 'adyen', 'klarna', 'vipps', 'other'] },
  'reviews.displaysReviewsOrTestimonials': { question: 'Does the product display customer reviews, ratings or testimonials?', answerType: 'tri' },
  'thresholds.ccpaBusiness': { question: 'Does the operator meet a CCPA “business” threshold (Cal. Civ. Code §1798.140(d): annual gross revenue above the adjusted threshold, OR buys/sells/shares personal information of 100,000+ California consumers or households, OR derives 50%+ of revenue from selling/sharing personal information)?', answerType: 'tri' },
  productTypes: { question: 'Which product types are in scope (website, web app, iOS app, Android app, API, …)?', answerType: 'list' },
};

function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Does `served` cover jurisdiction `code`? */
function coversMarket(served: string[], code: string): boolean {
  const s = new Set(served);
  if (s.has(code)) return true;
  if (code === 'EU') return EU_MEMBER_STATES.some((m) => s.has(m));
  if (code === 'EEA') return s.has('EU') || EU_MEMBER_STATES.some((m) => s.has(m)) || EEA_EFTA_STATES.some((m) => s.has(m));
  if (EU_MEMBER_STATES.includes(code)) return s.has('EU');
  if (code === 'US') return [...s].some((m) => m === 'US' || m.startsWith('US-'));
  if (code.startsWith('US-')) return s.has('US'); // nationwide offering covers every state
  return false;
}

/** Opt-in selections: an empty list means "none selected", not "unknown". */
const SELECTION_FACTS = new Set(['standards', 'contractual']);

export interface EvalTrace {
  unknownFacts: Set<string>;
  notes: string[];
}

export function evalPredicate(p: Predicate, profile: ProductProfile, trace: EvalTrace): T3 {
  if ('always' in p) return p.always;
  if ('all' in p) {
    const rs = p.all.map((x) => evalPredicate(x, profile, trace));
    if (rs.includes(false)) return false;
    if (rs.includes('unknown')) return 'unknown';
    return true;
  }
  if ('any' in p) {
    const rs = p.any.map((x) => evalPredicate(x, profile, trace));
    if (rs.includes(true)) return true;
    if (rs.includes('unknown')) return 'unknown';
    return false;
  }
  if ('not' in p) {
    const r = evalPredicate(p.not, profile, trace);
    return r === 'unknown' ? 'unknown' : !r;
  }
  if ('market' in p) {
    const served = profile.markets.served;
    if (coversMarket(served, p.market)) {
      trace.notes.push(`Market ${p.market} is served.`);
      return true;
    }
    if (profile.markets.completeness === 'complete') {
      trace.notes.push(`Market ${p.market} is not in the complete market list.`);
      return false;
    }
    trace.unknownFacts.add('markets.served');
    trace.notes.push(`Market ${p.market} not listed and the market list is ${profile.markets.completeness}.`);
    return 'unknown';
  }
  if ('establishedIn' in p) {
    if (coversMarket(profile.operator.establishedIn, p.establishedIn)) {
      trace.notes.push(`Operator established in ${p.establishedIn}.`);
      return true;
    }
    if (profile.operator.establishmentKnown) return false;
    trace.unknownFacts.add('operator.establishedIn');
    return 'unknown';
  }
  if ('is' in p) {
    const v = getPath(profile, p.fact);
    if (v === undefined || v === 'unknown') {
      trace.unknownFacts.add(p.fact);
      trace.notes.push(`${p.fact} is unknown.`);
      return 'unknown';
    }
    const ok = v === p.is;
    trace.notes.push(`${p.fact} = ${String(v)}${ok ? '' : ` (needs ${p.is})`}.`);
    return ok;
  }
  if ('includesAny' in p) {
    const v = getPath(profile, p.fact);
    if (SELECTION_FACTS.has(p.fact) && Array.isArray(v) && v.length === 0) {
      trace.notes.push(`${p.fact}: none selected.`);
      return false;
    }
    if (!Array.isArray(v) || v.length === 0) {
      trace.unknownFacts.add(p.fact);
      trace.notes.push(`${p.fact} not declared.`);
      return 'unknown';
    }
    const ok = p.includesAny.some((x) => (v as string[]).includes(x));
    trace.notes.push(`${p.fact} ${ok ? 'includes' : 'does not include'} one of [${p.includesAny.join(', ')}].`);
    return ok;
  }
  return 'unknown';
}

const INACTIVE_STATUSES = new Set(['superseded', 'suspended', 'repealed']);

export function evaluateApplicability(rule: Rule, profile: ProductProfile): ApplicabilityResult {
  const base = { ruleId: rule.id, ruleVersion: rule.version };
  if (INACTIVE_STATUSES.has(rule.status)) {
    return {
      ...base,
      status: 'not_applicable',
      rationale: [`Rule status is "${rule.status}"${rule.statusNote ? `: ${rule.statusNote}` : ''}. Retained for history; not evaluated.`],
      unknownFacts: [],
      caveats: [],
    };
  }
  const trace: EvalTrace = { unknownFacts: new Set(), notes: [] };
  const r = evalPredicate(rule.applicability.when, profile, trace);
  const caveats: string[] = [];
  if (rule.status === 'unverified') {
    caveats.push(`Rule is "unverified" (source verification: ${(rule.provenance.sourceVerification?.level ?? 'none').replace('_', ' ')}): not authoritative until the full source text is verified; findings are limited to manual legal assessment.`);
  } else if (rule.status === 'draft') {
    caveats.push(`Rule is "draft"${rule.statusNote ? ` (${rule.statusNote})` : ''}: informational only; findings are recommendations.`);
  }
  if (r === false) {
    return { ...base, status: 'not_applicable', rationale: trace.notes, unknownFacts: [], caveats };
  }
  // Exceptions: a true exception makes the rule inapplicable; an unknown one is a caveat + question.
  for (const ex of rule.applicability.exceptions) {
    if (!ex.when) {
      caveats.push(`Possible exception (manual review): ${ex.description}`);
      continue;
    }
    const exTrace: EvalTrace = { unknownFacts: new Set(), notes: [] };
    const er = evalPredicate(ex.when, profile, exTrace);
    if (er === true) {
      return { ...base, status: 'not_applicable', rationale: [...trace.notes, `Exception ${ex.id} applies: ${ex.description}`], unknownFacts: [], caveats };
    }
    if (er === 'unknown') {
      exTrace.unknownFacts.forEach((f) => trace.unknownFacts.add(f));
      caveats.push(`Exception ${ex.id} could apply (unknown facts): ${ex.description}`);
    }
  }
  if (r === 'unknown') {
    return {
      ...base,
      status: 'unknown',
      rationale: [...trace.notes, 'Applicability cannot be determined from the product profile; it remains unknown until the questions are answered.'],
      unknownFacts: [...trace.unknownFacts],
      caveats,
    };
  }
  return { ...base, status: 'applicable', rationale: trace.notes, unknownFacts: [...trace.unknownFacts], caveats };
}

export function questionsFor(results: ApplicabilityResult[]): Question[] {
  const byFact = new Map<string, Question>();
  for (const r of results) {
    for (const fact of r.unknownFacts) {
      const q = byFact.get(fact);
      if (q) {
        if (!q.raisedBy.includes(r.ruleId)) q.raisedBy.push(r.ruleId);
        continue;
      }
      const tmpl = FACT_QUESTIONS[fact] ?? { question: `Please provide: ${fact}`, answerType: 'tri' as const };
      byFact.set(fact, { fact, ...tmpl, raisedBy: [r.ruleId] });
    }
  }
  return [...byFact.values()].sort((a, b) => b.raisedBy.length - a.raisedBy.length || a.fact.localeCompare(b.fact));
}
