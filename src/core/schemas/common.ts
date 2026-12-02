import { z } from 'zod';

/** Three-valued answer used everywhere a fact may be uncertain. */
export const Tri = z.enum(['yes', 'no', 'unknown']);
export type Tri = z.infer<typeof Tri>;

export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
export const IsoDateTime = z.string().datetime({ offset: true });

/**
 * Jurisdiction / market codes. `EU` = the EU as a whole (EU law), `EEA` = EEA-wide
 * incorporation, `NO` = Norway, `US` = US federal / nationwide, `US-XX` = a state.
 * `INTL` = not tied to a jurisdiction (standards), `HCG` = internal policy.
 */
export const JurisdictionCode = z.string().regex(/^(EU|EEA|INTL|HCG|PLATFORM|[A-Z]{2}(-[A-Z0-9]{1,3})?)$/);

export const CheckFamily = z.enum([
  'F01-privacy-information',
  'F02-collection-vs-disclosure',
  'F03-ai-disclosure',
  'F04-third-party-recipients',
  'F05-deletion',
  'F06-storage-exposure',
  'F07-reviews-testimonials',
  'F08-cancellation',
  'F09-trial-renewal',
  'F10-ai-safety',
  'X-accessibility',
  'X-security',
  'X-ai-governance',
  'X-payment-security',
  'X-supply-chain',
]);
export type CheckFamily = z.infer<typeof CheckFamily>;

export const FAMILY_TITLES: Record<CheckFamily, string> = {
  'F01-privacy-information': 'Missing or inaccessible privacy information',
  'F02-collection-vs-disclosure': 'Data collection differing from published disclosures',
  'F03-ai-disclosure': 'Missing applicable AI disclosures',
  'F04-third-party-recipients': 'Undisclosed third-party recipients or transfers',
  'F05-deletion': 'Failure to delete data as promised / required',
  'F06-storage-exposure': 'Unintended public access to protected files or storage',
  'F07-reviews-testimonials': 'Potentially fabricated or misleading reviews and testimonials',
  'F08-cancellation': 'Subscription cancellation barriers',
  'F09-trial-renewal': 'Trial conversion, renewal disclosure, consent and reminder gaps',
  'F10-ai-safety': 'AI chatbot safety responses (incl. self-harm scenarios)',
  'X-accessibility': 'Accessibility (planned extension)',
  'X-security': 'Cybersecurity (planned extension)',
  'X-ai-governance': 'AI governance (planned extension)',
  'X-payment-security': 'Payment security (planned extension)',
  'X-supply-chain': 'Software supply chain (planned extension)',
};

export const PRIMARY_FAMILIES = CheckFamily.options.filter((f) => f.startsWith('F')) as CheckFamily[];

export const TechnicalResult = z.enum(['passed', 'failed', 'not_tested', 'inconclusive', 'not_applicable']);
export type TechnicalResult = z.infer<typeof TechnicalResult>;

export const AssessmentCategory = z.enum([
  'suspected_violation',
  'potential_risk',
  'recommendation',
  'manual_legal_assessment_required',
  'confirmed_violation',
]);
export type AssessmentCategory = z.infer<typeof AssessmentCategory>;

export const Severity = z.enum(['info', 'low', 'medium', 'high', 'critical']);
export type Severity = z.infer<typeof Severity>;
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

export const Confidence = z.enum(['low', 'medium', 'high']);
export type Confidence = z.infer<typeof Confidence>;

export const InspectionMode = z.enum([
  'website',
  'repository',
  'native_static',
  'native_simulator',
  'native_device',
  'backend',
  'behavioural',
  'manual',
]);
export type InspectionMode = z.infer<typeof InspectionMode>;
