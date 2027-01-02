/**
 * Pure research evaluation. Reuses the applicability engine of the rule packs, so a fact that is
 * unknown stays unknown here too. Same inputs, same dossier.
 */
import { evalPredicate, FACT_QUESTIONS, type EvalTrace } from '../rules/applicability.ts';
import type { ProductProfile } from '../schemas/profile.ts';
import { canonicalJson, sha256, stableId, uniq } from '../util.ts';
import { Dossier, type Citation, type DossierItem, type Instrument, type Milestone, type ProbeResult, type ResearchSource, type ResearchSubject, type SourceSnapshot, type SourceState, type SubjectFact } from './schema.ts';

export const DOSSIER_NOTICE =
  'Machine-assisted research for human review. It is not legal advice and does not state that the product complies or does not comply. ' +
  'Every interpretation is a draft until a qualified person has checked it against the official text.';

export interface SourceBundle {
  source: ResearchSource;
  /** null when the official text could not be retrieved. */
  snapshot: SourceSnapshot | null;
}

/** Whitespace, quotation marks and dashes vary between renderings of the same official text. */
export function normalizeText(s: string): string {
  return s.replace(/[\u00a0\u2009\u202f\s]+/g, ' ').replace(/[‘’‛]/g, "'").replace(/[“”„]/g, '"').replace(/[‐‑–—]/g, '-').trim();
}

export function quoteIsVerbatim(c: Citation, snapshot: SourceSnapshot | null): boolean {
  const p = snapshot?.provisions.find((x) => x.ref === c.ref);
  return !!p && sha256(p.text) === p.sha256 && normalizeText(p.text).includes(normalizeText(c.quote));
}

const DAY = 86_400_000;

export function sourceState({ snapshot, source }: SourceBundle, asOf: string): { state: SourceState; reason: string } {
  if (!snapshot) return { state: 'unavailable', reason: 'The official text could not be retrieved, and there is no earlier copy.' };
  // A newer consolidated version only matters to a source that is itself a consolidated version: the
  // amendment behind it is listed separately. A corrigendum only matters to the languages it covers.
  const version = source.identifier.match(/^0\S+-(\d{8})$/)?.[1];
  const open = snapshot.currency.related.filter((r) => {
    if (r.relation === 'proposes_to_amend' || r.assessed || (r.date && r.date > asOf)) return false;
    if (r.relation === 'consolidates') return !!version && r.identifier.slice(-8) > version;
    return !(r.relation === 'corrects' && r.languages.length && !r.languages.includes(source.language));
  });
  if (open.length) return { state: 'superseded', reason: `Later acts have not been assessed: ${open.map((r) => `${r.identifier} (${r.relation})`).join(', ')}.` };
  const age = Math.floor((Date.parse(asOf) - Date.parse(snapshot.retrievedAt.slice(0, 10))) / DAY);
  if (age > source.maxAgeDays) return { state: 'stale', reason: `Retrieved ${age} days ago; the limit is ${source.maxAgeDays} days.` };
  if (!snapshot.currency.checkedAt) return { state: 'stale', reason: 'The register of amendments has not been checked.' };
  return { state: 'current', reason: `Retrieved ${snapshot.retrievedAt.slice(0, 10)}; amendments checked ${snapshot.currency.checkedAt.slice(0, 10)}.` };
}

/**
 * Settles a date from what the sources say. Legislation prevails over guidance, and the disagreement
 * is still reported. Two legislative texts that disagree are left for a person.
 */
export function resolveMilestone(m: Milestone, bundles: Map<string, SourceBundle>): { date: string | null; conflicts: string[] } {
  const usable = m.claims.filter((c) => quoteIsVerbatim(c.citation, bundles.get(c.citation.sourceId)?.snapshot ?? null));
  if (!usable.length) return { date: null, conflicts: [`No retrieved source supports the date for "${m.label}".`] };
  const kind = (c: (typeof usable)[number]) => bundles.get(c.citation.sourceId)!.source.kind;
  const law = uniq(usable.filter((c) => ['legislation', 'national_law'].includes(kind(c))).map((c) => c.value));
  const all = uniq(usable.map((c) => c.value));
  const say = () => usable.map((c) => `${c.citation.sourceId} ${c.citation.ref} says ${c.value}`).join('; ');
  if (law.length === 1) return { date: law[0], conflicts: all.length > 1 ? [`Sources disagree (${say()}). The legislative text is used.`] : [] };
  if (law.length > 1) return { date: null, conflicts: [`Legislative texts disagree (${say()}). A person must decide.`] };
  return { date: null, conflicts: [`Only non-binding sources give this date (${say()}).`] };
}

/** Facts that may be relied on. Assumptions and contradictions are kept visible but stay unknown. */
export function settleFacts(facts: SubjectFact[]): { used: Map<string, SubjectFact['value']>; listed: Dossier['facts'] } {
  const used = new Map<string, SubjectFact['value']>();
  const values = new Map<string, Set<string>>();
  for (const f of facts) if (f.basis !== 'assumption' && f.value !== 'unknown') values.set(f.key, (values.get(f.key) ?? new Set()).add(canonicalJson(f.value)));
  const listed = facts.map((f) => {
    const conflict = (values.get(f.key)?.size ?? 0) > 1;
    const note = f.basis === 'assumption' ? 'Assumption: not used.' : conflict ? 'Contradicted by another fact: treated as unknown.' : '';
    const isUsed = !note && f.value !== 'unknown';
    if (isUsed) used.set(f.key, f.value);
    return { ...f, used: isUsed, note };
  });
  return { used, listed };
}

function withFacts(profile: ProductProfile, facts: Map<string, SubjectFact['value']>): ProductProfile {
  const merged = structuredClone(profile) as unknown as Record<string, unknown>;
  for (const [key, value] of facts) {
    const parts = key.split('.');
    let cur = merged;
    for (const p of parts.slice(0, -1)) cur = (cur[p] ??= {}) as Record<string, unknown>;
    cur[parts.at(-1)!] = value;
  }
  return merged as unknown as ProductProfile;
}

export interface ResearchInput {
  subject: ResearchSubject;
  instrument: Instrument;
  sources: SourceBundle[];
  probes: ProbeResult[];
  asOf: string;
  generatedAt: string;
}

export function evaluateResearch({ subject, instrument, sources, probes, asOf, generatedAt }: ResearchInput): Dossier {
  const bundles = new Map(sources.map((b) => [b.source.id, b]));
  const states = new Map(sources.map((b) => [b.source.id, sourceState(b, asOf)]));
  const { used, listed } = settleFacts(subject.facts);
  const profile = withFacts(subject.profile, used);
  const raised = new Map<string, string[]>();
  const ask = (fact: string, by: string) => raised.set(fact, uniq([...(raised.get(fact) ?? []), by]));

  const items = instrument.requirements.map((req): DossierItem => {
    const unresolved: string[] = [];
    const citations = req.citations.map((c) => {
      const b = bundles.get(c.sourceId);
      return { ...c, url: b?.source.officialUrl ?? '', provisionSha256: b?.snapshot?.provisions.find((p) => p.ref === c.ref)?.sha256 ?? '', verbatim: quoteIsVerbatim(c, b?.snapshot ?? null) };
    });
    const cited = uniq(req.citations.map((c) => c.sourceId));
    const order: SourceState[] = ['unavailable', 'superseded', 'stale', 'current'];
    let state: SourceState = order.find((s) => cited.some((id) => (states.get(id)?.state ?? 'unavailable') === s)) ?? 'unavailable';
    for (const id of cited) {
      const s = states.get(id);
      if (s?.state !== 'current') unresolved.push(`${id}: ${s?.reason ?? 'The source is not registered.'}`);
    }
    const broken = citations.filter((c) => !c.verbatim);
    if (state !== 'unavailable' && broken.length) {
      state = 'citation_not_found';
      unresolved.push(`The quoted words were not found in the official text: ${broken.map((c) => c.ref).join(', ')}.`);
    }

    // When
    const milestone = instrument.milestones.find((m) => m.id === req.appliesFrom);
    const when = milestone ? resolveMilestone(milestone, bundles) : { date: null, conflicts: [`Unknown milestone "${req.appliesFrom}".`] };
    unresolved.push(...when.conflicts);
    const timing: DossierItem['timing'] = { state: when.date === null ? 'unresolved' : when.date <= asOf ? 'in_application' : 'future', date: when.date, label: milestone?.label ?? req.appliesFrom, conflicts: when.conflicts };

    // Whether
    const trace: EvalTrace = { unknownFacts: new Set(), notes: [] };
    const r = evalPredicate(req.applicability.when, profile, trace);
    let status: DossierItem['applicability']['status'] = r === true ? 'applicable' : r === false ? 'not_applicable' : 'unknown';
    const exceptions: string[] = [];
    if (status !== 'not_applicable') {
      for (const ex of req.applicability.exceptions) {
        const ref = ex.citation ? ` (${ex.citation.ref}${ex.citation.point})` : '';
        if (ex.citation && !quoteIsVerbatim(ex.citation, bundles.get(ex.citation.sourceId)?.snapshot ?? null)) unresolved.push(`The text of exception "${ex.id}"${ref} was not confirmed.`);
        if (!ex.when) {
          exceptions.push(`For a person to consider: ${ex.description}${ref}`);
          continue;
        }
        const t: EvalTrace = { unknownFacts: new Set(), notes: [] };
        const er = evalPredicate(ex.when, profile, t);
        if (er === false) continue;
        exceptions.push(`${er === true ? 'Appears to apply' : 'Could apply'}: ${ex.description}${ref}`);
        if (er === true) status = 'not_applicable';
        else t.unknownFacts.forEach((f) => trace.unknownFacts.add(f));
      }
    }
    if (status !== 'not_applicable') trace.unknownFacts.forEach((f) => ask(f, req.id));
    if (status === 'unknown') unresolved.push(`Applicability depends on unanswered facts: ${[...trace.unknownFacts].join(', ')}.`);

    // Evidence
    const mine = probes.filter((p) => p.requirementId === req.id);
    const direct = mine.filter((p) => p.strength === 'direct' && p.outcome === 'located');
    const notRun = req.probes.length > 0 && !mine.some((p) => p.outcome !== 'not_run');
    const missingEvidence = direct.length ? [] : req.expectedEvidence;
    unresolved.push(...(status === 'not_applicable' ? [] : req.openQuestions));

    const reliable = state === 'current';
    let position: DossierItem['position'];
    let gap: string;
    if (!reliable || timing.state === 'unresolved') [position, gap] = ['cannot_determine', 'Not assessed: the legal source or its date could not be relied on.'];
    else if (status === 'not_applicable') [position, gap] = ['does_not_appear_to_apply', 'None identified on the recorded facts.'];
    else if (notRun) [position, gap] = ['cannot_determine', 'The product was not inspected.'];
    else if (!req.probes.length) [position, gap] = ['no_gap_assessed', 'Cannot be looked for in a repository. A person must provide the evidence.'];
    else if (direct.length) [position, gap] = ['evidence_located', 'Evidence was located. Whether it is sufficient has not been decided.'];
    else {
      const leads = mine.filter((p) => p.outcome === 'located').length;
      [position, gap] = ['evidence_gap', `The expected evidence was not located in the inspected source${leads ? ', though related material was' : ''}. It may exist elsewhere.`];
    }

    const confidence = !reliable || timing.state === 'unresolved' || status === 'unknown' ? 'low' : req.nature === 'legal_text' && !unresolved.length ? 'high' : 'medium';
    return {
      requirementId: req.id,
      title: req.title,
      nature: req.nature,
      summary: req.summary,
      citations,
      sourceState: state,
      timing,
      applicability: { status, reasoning: req.applicability.reasoning, trace: uniq(trace.notes), exceptions },
      evidence: mine,
      missingEvidence: status === 'not_applicable' ? [] : missingEvidence,
      position,
      potentialGap: gap,
      confidence,
      unresolved: uniq(unresolved),
      recommendedAction: !reliable
        ? 'Retrieve and check the official text before anything else is decided.'
        : timing.state === 'unresolved'
          ? 'Have a legal reviewer settle the date before anything else is decided.'
        : position === 'does_not_appear_to_apply'
          ? 'Have a person confirm that it does not apply, and record why.'
          : (req.action?.task ?? 'Answer the open questions and record the decision.'),
      humanReview: { required: true, by: 'legal_reviewer', status: 'pending' },
    };
  });

  // A consequence whose wording cannot be confirmed is left out rather than shown with a warning.
  const consequences = instrument.consequences.flatMap((c) => {
    const ok = c.citations.every((x) => states.get(x.sourceId)?.state === 'current' && quoteIsVerbatim(x, bundles.get(x.sourceId)!.snapshot));
    return ok ? [{ summary: c.summary, citations: c.citations.map((x) => ({ ...x, url: bundles.get(x.sourceId)!.source.officialUrl, verbatim: true as const })) }] : [];
  });

  const instrumentHash = sha256(canonicalJson(instrument));
  return Dossier.parse({
    schemaVersion: 'legislator.dossier/v1',
    id: stableId('dos', subject.key, subject.version, subject.commit, instrumentHash, asOf, sha256(canonicalJson({ facts: subject.facts, notes: subject.notes, profile: subject.profile, probes, sources: sources.map((s) => s.snapshot?.contentSha256 ?? null) }))),
    generatedAt,
    asOf,
    notice: DOSSIER_NOTICE,
    product: { key: subject.key, name: subject.name, version: subject.version, commit: subject.commit, repository: subject.repository, intendedMarket: subject.intendedMarket, markets: subject.profile.markets.served, marketsCompleteness: subject.profile.markets.completeness },
    instrument: { id: instrument.id, version: instrument.version, title: instrument.title, standing: instrument.standing, depth: instrument.depth, sha256: instrumentHash },
    sources: sources.map(({ source, snapshot }) => ({
      id: source.id,
      title: source.title,
      identifier: source.identifier,
      jurisdiction: source.jurisdiction,
      officialUrl: source.officialUrl,
      versionLabel: snapshot?.versionLabel ?? 'not retrieved',
      retrievedAt: snapshot?.retrievedAt ?? null,
      contentSha256: snapshot?.contentSha256 ?? null,
      state: states.get(source.id)!.state,
      stateReason: states.get(source.id)!.reason,
      eea: source.eea,
      related: snapshot?.currency.related ?? [],
    })),
    facts: listed,
    observations: subject.notes,
    items,
    questions: [...raised].map(([fact, raisedBy]) => ({ fact, question: instrument.factQuestions[fact] ?? FACT_QUESTIONS[fact]?.question ?? `Please provide: ${fact}`, raisedBy })),
    consequences,
    limitations: [...instrument.limitations, 'Only the supplied source tree was searched. Documents held elsewhere are not visible to this assessment.'],
  });
}
