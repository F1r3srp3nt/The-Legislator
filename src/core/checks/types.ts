import type { CheckFamily, Confidence, InspectionMode, Severity, TechnicalResult } from '../schemas/common.ts';
import type { Evidence } from '../schemas/assessment.ts';
import type { ProductProfile } from '../schemas/profile.ts';
import type { InspectionInputs } from '../inputs.ts';

export type EvidenceDraft = Omit<Evidence, 'id' | 'redactions'>;

export interface CheckOutcome {
  result: TechnicalResult;
  summary: string;
  observed: string;
  expected: string;
  confidence: Confidence;
  severity: Severity;
  component: string;
  /** Distinguishes several outcomes of one check (e.g. one per bucket). */
  key: string;
  limitations: string[];
  evidence: EvidenceDraft[];
  method?: 'automated' | 'human_attested' | 'connector';
}

export interface CheckContext {
  profile: ProductProfile;
  inputs: InspectionInputs;
}

export interface CheckDefinition {
  id: string;
  family: CheckFamily;
  title: string;
  mode: InspectionMode;
  kind: 'automated' | 'connector' | 'manual';
  /** Highest legal conclusion this check can support without human review. */
  conclusionCeiling: 'suspected_violation' | 'potential_risk' | 'manual_legal_assessment_required';
  description: string;
  limitations: string[];
  run(ctx: CheckContext): CheckOutcome[];
}

export function notTested(reason: string, component = ''): CheckOutcome {
  return {
    result: 'not_tested',
    summary: reason,
    observed: 'Not inspected.',
    expected: 'n/a',
    confidence: 'high',
    severity: 'info',
    component,
    key: 'main',
    limitations: [reason],
    evidence: [],
  };
}
