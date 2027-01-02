import { ALL_CHECKS } from './checks/index.ts';
import type { CheckDefinition, CheckOutcome } from './checks/types.ts';
import { MANUAL_SPEC_BY_ID } from './checks/manual.ts';
import { evaluateApplicability, questionsFor } from './rules/applicability.ts';
import type { LoadedRule } from './rules/registry.ts';
import { isAuthoritative, requirementStanding } from './schemas/rule.ts';
import type { ProductProfile } from './schemas/profile.ts';
import type {
  ApplicabilityResult,
  Coverage,
  CoverageCell,
  Evidence,
  Finding,
  Observation,
  Question,
  RequirementRef,
  ReviewTask,
} from './schemas/assessment.ts';
import { FAMILY_TITLES, PRIMARY_FAMILIES, type AssessmentCategory, type CheckFamily } from './schemas/common.ts';
import type { InspectionInputs } from './inputs.ts';
import { redactValue } from './redact.ts';
import { sha256, stableId, uniq } from './util.ts';
import type { Rule } from './schemas/rule.ts';

export interface EvaluateInput {
  assessmentId: string;
  productName: string;
  environment: string;
  build: { ref: string; commit: string; artifact: string };
  profile: ProductProfile;
  rules: LoadedRule[];
  inputs: InspectionInputs;
  evaluatedAt: string;
  /** Additional secret values that must never appear in evidence. */
  secrets?: string[];
}

export interface EvaluationResult {
  applicability: ApplicabilityResult[];
  questions: Question[];
  observations: Observation[];
  findings: Finding[];
  reviewTasks: ReviewTask[];
  evidence: Evidence[];
  coverage: Coverage;
}

const CATEGORY_RANK: Record<AssessmentCategory, number> = {
  recommendation: 0,
  manual_legal_assessment_required: 1,
  potential_risk: 2,
  suspected_violation: 3,
  confirmed_violation: 4,
};

/**
 * Maps a failed technical observation to an assessment category. This never
 * yields `confirmed_violation`: that requires a recorded human legal review.
 */
export function categorize(
  check: Pick<CheckDefinition, 'conclusionCeiling'>,
  obs: Pick<Observation, 'confidence' | 'method'>,
  reqs: Array<{ rule: Rule; applicability: ApplicabilityResult }>,
): { category: AssessmentCategory; rationale: string[] } {
  const rationale: string[] = [];
  let best: AssessmentCategory = 'recommendation';
  for (const { rule, applicability } of reqs) {
    let c: AssessmentCategory;
    if (rule.category === 'legislation') c = 'suspected_violation';
    else if (rule.category === 'recommended_practice') c = 'recommendation';
    else c = 'potential_risk';
    if (rule.status === 'draft') {
      c = 'recommendation';
      rationale.push(`${rule.id} v${rule.version} is "draft" (not in force / not approved) → recommendation only.`);
    } else if (rule.status === 'unverified') {
      if (c !== 'recommendation') c = 'manual_legal_assessment_required';
      const level = rule.provenance.sourceVerification?.level ?? 'none';
      rationale.push(`${rule.id} v${rule.version} is "unverified" (source verification: ${level.replace('_', ' ')}) → limited to manual legal assessment.`);
    } else if (rule.status === 'active' && !isAuthoritative(rule)) {
      // Defence in depth: the schema already refuses this, but rules loaded from storage are re-checked.
      if (c !== 'recommendation') c = 'manual_legal_assessment_required';
      rationale.push(`${rule.id} v${rule.version} lacks full-text source verification → not authoritative; limited to manual legal assessment.`);
    }
    if (applicability.status === 'unknown' && c !== 'recommendation') {
      c = 'manual_legal_assessment_required';
      rationale.push(`Applicability of ${rule.id} is unknown (${applicability.unknownFacts.join(', ') || 'see questions'}).`);
    }
    if (CATEGORY_RANK[c] > CATEGORY_RANK[best]) best = c;
  }
  if (check.conclusionCeiling === 'manual_legal_assessment_required' && best !== 'recommendation') {
    if (best !== 'manual_legal_assessment_required') rationale.push('This check cannot support a legal conclusion without human review.');
    best = 'manual_legal_assessment_required';
  }
  if (check.conclusionCeiling === 'potential_risk' && best === 'suspected_violation') {
    rationale.push('Check is heuristic; highest automated conclusion is "potential risk".');
    best = 'potential_risk';
  }
  if (best === 'suspected_violation' && obs.confidence !== 'high') {
    rationale.push(`Observation confidence is ${obs.confidence}; downgraded from suspected violation to potential risk.`);
    best = 'potential_risk';
  }
  if (obs.method === 'human_attested' && best === 'suspected_violation') {
    rationale.push('Human-attested technical result; legal confirmation still requires a recorded legal review.');
  }
  if (best === 'suspected_violation') rationale.push('Technical failure against applicable legislation whose full text was verified, with high confidence. Not a confirmed violation.');
  return { category: best, rationale };
}

/** States which text the rule was written against, or that this was not recorded. Never guesses. */
function sourceVersion(rule: Rule): string {
  if (rule.source.version) return rule.source.version;
  const read = rule.provenance.sourceVerification?.retrievedAt;
  if (read) return `full text retrieved ${read}`;
  return rule.source.publicationDate ? `original publication ${rule.source.publicationDate}; consolidated version not recorded` : 'version not recorded';
}

function emptyCell(): CoverageCell {
  return { passed: 0, failed: 0, inconclusive: 0, not_tested: 0, not_applicable: 0 };
}

export function evaluate(input: EvaluateInput): EvaluationResult {
  const { profile, rules, inputs, assessmentId } = input;
  const ruleById = new Map(rules.map((r) => [r.rule.id, r.rule]));
  const applicability = rules.map((r) => evaluateApplicability(r.rule, profile));
  const appById = new Map(applicability.map((a) => [a.ruleId, a]));
  const questions = questionsFor(applicability);

  const observations: Observation[] = [];
  const findings: Finding[] = [];
  const reviewTasks: ReviewTask[] = [];
  const evidence: Evidence[] = [];

  for (const check of ALL_CHECKS) {
    const relevant = rules.filter((r) => r.rule.evaluation.checks.includes(check.id));
    if (!relevant.length) continue;
    const relApps = relevant.map((r) => appById.get(r.rule.id)!);
    const allNA = relApps.every((a) => a.status === 'not_applicable');

    let outcomes: CheckOutcome[];
    if (allNA) {
      outcomes = [{
        result: 'not_applicable',
        summary: 'No applicable requirement references this check for this product profile.',
        observed: 'Not evaluated.',
        expected: 'n/a',
        confidence: 'high',
        severity: 'info',
        component: '',
        key: 'main',
        limitations: relApps.flatMap((a) => a.rationale.map((r) => `${a.ruleId}: ${r}`)).slice(0, 10),
        evidence: [],
      }];
    } else {
      try {
        outcomes = check.run({ profile, inputs });
      } catch (e) {
        outcomes = [{ result: 'inconclusive', summary: `Check failed to run: ${(e as Error).message}`, observed: 'Error.', expected: 'n/a', confidence: 'low', severity: 'info', component: '', key: 'main', limitations: ['Internal check error'], evidence: [] }];
      }
    }

    for (const out of outcomes) {
      const obsId = stableId('obs', assessmentId, check.id, out.key);
      const evIds: string[] = [];
      out.evidence.forEach((draft, i) => {
        const { value, redactions } = redactValue({ summary: draft.summary, source: draft.source, data: draft.data }, input.secrets ?? []);
        const id = stableId('ev', assessmentId, check.id, out.key, String(i));
        evidence.push({ id, kind: draft.kind, collectedAt: draft.collectedAt, source: value.source, summary: value.summary, data: value.data, sha256: draft.sha256 ?? sha256(JSON.stringify(value.data)), redactions });
        evIds.push(id);
      });
      const fingerprint = sha256(`${check.id}|${out.component}|${out.key}`).slice(0, 24);
      const red = redactValue({ summary: out.summary, observed: out.observed }, input.secrets ?? []).value;
      const obs: Observation = {
        id: obsId,
        checkId: check.id,
        family: check.family,
        title: check.title,
        mode: check.mode,
        method: out.method ?? (check.kind === 'connector' ? 'connector' : check.kind === 'manual' ? 'human_attested' : 'automated'),
        result: out.result,
        summary: red.summary,
        observed: red.observed,
        expected: out.expected,
        component: out.component,
        confidence: out.confidence,
        severity: out.severity,
        limitations: uniq([...out.limitations, ...check.limitations]),
        evidenceIds: evIds,
        fingerprint,
        recordedAt: input.evaluatedAt,
        recordedBy: out.method === 'human_attested' ? 'human' : 'system',
      };
      observations.push(obs);

      const reqPairs = relevant
        .map((r) => ({ rule: r.rule, applicability: appById.get(r.rule.id)! }))
        .filter((p) => p.applicability.status !== 'not_applicable');

      if (obs.result === 'failed' && reqPairs.length) {
        const { category, rationale } = categorize(check, obs, reqPairs);
        const requirements: RequirementRef[] = reqPairs.map(({ rule, applicability: a }) => ({
          ruleId: rule.id,
          ruleVersion: rule.version,
          title: rule.title,
          jurisdiction: rule.jurisdiction,
          sourceCategory: rule.category,
          ruleStatus: rule.status,
          sourceVerification: rule.provenance.sourceVerification?.level ?? 'none',
          authoritative: isAuthoritative(rule),
          provision: rule.source.provision,
          sourceUrl: rule.source.url,
          standing: requirementStanding(rule),
          sourceTitle: rule.source.title,
          sourceAuthority: rule.source.authority,
          sourceVersion: sourceVersion(rule),
          effectiveDate: rule.source.effectiveDate,
          applicationDate: rule.source.applicationDate,
          ruleReviewed: rule.lastReviewed,
          applicability: a.status,
          applicabilityRationale: [...a.rationale, ...a.caveats],
        }));
        findings.push({
          id: stableId('fnd', assessmentId, obsId),
          observationId: obsId,
          checkId: check.id,
          family: check.family,
          title: obs.summary,
          category,
          categoryRationale: rationale,
          severity: obs.severity,
          confidence: obs.confidence,
          product: input.productName,
          environment: input.environment,
          component: obs.component,
          observedBehaviour: obs.observed,
          expectedRequirement: obs.expected,
          requirements,
          evidenceIds: evIds,
          collectedAt: out.evidence[0]?.collectedAt ?? input.evaluatedAt,
          build: input.build,
          limitations: obs.limitations,
          remediation: uniq(reqPairs.map((p) => p.rule.remediation.guidance)),
          verificationSteps: uniq(reqPairs.flatMap((p) => p.rule.remediation.verificationSteps)),
          owner: '',
          reviewState: 'open',
          fingerprint,
        });
      }

      // Human review tasks: manual checks without a result, and inconclusive automated results.
      if (reqPairs.length && (obs.result === 'not_tested' || obs.result === 'inconclusive')) {
        const spec = MANUAL_SPEC_BY_ID.get(check.id);
        if (spec && obs.result === 'not_tested') {
          reviewTasks.push({ id: stableId('rvt', assessmentId, check.id), checkId: check.id, family: check.family, title: spec.title, reason: spec.description, mode: spec.mode, checklist: spec.checklist, status: 'open' });
        } else if (obs.result === 'inconclusive') {
          reviewTasks.push({
            id: stableId('rvt', assessmentId, check.id, out.key),
            checkId: check.id,
            family: check.family,
            title: `Resolve inconclusive result: ${check.title}`,
            reason: obs.summary,
            mode: 'manual',
            checklist: [
              { id: 'verify', prompt: 'Verify the observation in the running product or records and record passed / failed / not applicable with evidence.' },
              { id: 'scope', prompt: 'If the scan was incomplete, should the scope or budget be extended for a re-run?' },
            ],
            status: 'open',
          });
        }
      }
    }
  }

  // Coverage
  const byFamily: Coverage['byFamily'] = {};
  for (const fam of PRIMARY_FAMILIES) byFamily[fam] = { ...emptyCell(), rulesApplicable: 0, rulesUnknown: 0, rulesNotApplicable: 0 };
  const totals = emptyCell();
  for (const o of observations) {
    const cell = (byFamily[o.family] ??= { ...emptyCell(), rulesApplicable: 0, rulesUnknown: 0, rulesNotApplicable: 0 });
    cell[o.result]++;
    totals[o.result]++;
  }
  const ruleCounts = { applicable: 0, unknown: 0, not_applicable: 0 };
  for (const a of applicability) {
    const fam = ruleById.get(a.ruleId)!.checkFamily as CheckFamily;
    const cell = (byFamily[fam] ??= { ...emptyCell(), rulesApplicable: 0, rulesUnknown: 0, rulesNotApplicable: 0 });
    if (a.status === 'applicable') cell.rulesApplicable++;
    else if (a.status === 'unknown') cell.rulesUnknown++;
    else cell.rulesNotApplicable++;
    ruleCounts[a.status]++;
  }
  const statement =
    `Evaluated ${observations.length} check result(s) against ${rules.length} pinned rule version(s) across ${Object.keys(byFamily).length} check families: ` +
    `${totals.passed} passed, ${totals.failed} failed, ${totals.inconclusive} inconclusive, ${totals.not_tested} not tested, ${totals.not_applicable} not applicable. ` +
    `Rules: ${ruleCounts.applicable} applicable, ${ruleCounts.unknown} with unknown applicability, ${ruleCounts.not_applicable} not applicable. ` +
    'Coverage is limited to the listed rule packs, checks and scope. This is not a certification or guarantee of compliance.';

  return { applicability, questions, observations, findings, reviewTasks, evidence, coverage: { byFamily, totals, rules: ruleCounts, statement } };
}

export function familyTitle(f: string): string {
  return (FAMILY_TITLES as Record<string, string>)[f] ?? f;
}
