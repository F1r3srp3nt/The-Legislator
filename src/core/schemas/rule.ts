import { z } from 'zod';
import { CheckFamily, IsoDate, JurisdictionCode, Tri } from './common.ts';

export const RULEPACK_SCHEMA_VERSION = 'legislator.rulepack/v1';

export const SourceCategory = z.enum([
  'legislation',
  'regulator_guidance',
  'technical_standard',
  'contractual_platform',
  'internal_policy',
  'recommended_practice',
]);
export type SourceCategory = z.infer<typeof SourceCategory>;

export const RuleStatus = z.enum(['draft', 'active', 'superseded', 'suspended', 'repealed', 'unverified']);
export type RuleStatus = z.infer<typeof RuleStatus>;

/** Applicability predicate (evaluated with three-valued logic). */
export type Predicate =
  | { all: Predicate[] }
  | { any: Predicate[] }
  | { not: Predicate }
  | { market: string }
  | { establishedIn: string }
  | { fact: string; is: Tri }
  | { fact: string; includesAny: string[] }
  | { always: boolean };

export const Predicate: z.ZodType<Predicate> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(Predicate).min(1) }).strict(),
    z.object({ any: z.array(Predicate).min(1) }).strict(),
    z.object({ not: Predicate }).strict(),
    z.object({ market: JurisdictionCode }).strict(),
    z.object({ establishedIn: JurisdictionCode }).strict(),
    z.object({ fact: z.string(), is: Tri }).strict(),
    z.object({ fact: z.string(), includesAny: z.array(z.string()).min(1) }).strict(),
    z.object({ always: z.boolean() }).strict(),
  ]),
);

export const SourceVerificationLevel = z.enum(['none', 'search_excerpt', 'full_text']);
export const SourceVerification = z.object({
  level: SourceVerificationLevel,
  /** URL of the full authoritative text that was read (consolidated version where available). */
  fullTextUrl: z.string().url().optional(),
  retrievedAt: IsoDate.optional(),
  /** SHA-256 of the retrieved document, so later changes to the source can be detected. */
  contentSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  /** Provisions actually checked against the full text. */
  provisionsChecked: z.array(z.string()).default([]),
  /** Named human verifier (role and identifier). AI-assisted retrieval does not count as verification. */
  verifiedBy: z.string().optional(),
  verifiedAt: IsoDate.optional(),
  notes: z.string().optional(),
});
export type SourceVerification = z.infer<typeof SourceVerification>;

/** True only when a rule may support authoritative automated legal conclusions. */
export function isAuthoritative(rule: { status: string; provenance: { sourceVerification?: SourceVerification } }): boolean {
  const v = rule.provenance.sourceVerification;
  return rule.status === 'active' && v?.level === 'full_text' && !!v.verifiedBy && !!v.verifiedAt && !!v.contentSha256 && !!v.fullTextUrl;
}

/**
 * How far a requirement may be relied on, for display and for the release gate. Derived, never
 * stored on the rule, so it cannot drift from the status and source verification it summarizes.
 */
export const RequirementStanding = z.enum(['verified_requirement', 'informational_guidance', 'draft_interpretation', 'unverified_source', 'not_in_force']);
export type RequirementStanding = z.infer<typeof RequirementStanding>;
export function requirementStanding(rule: { status: string; category: string; provenance: { sourceVerification?: SourceVerification } }): RequirementStanding {
  if (['superseded', 'suspended', 'repealed'].includes(rule.status)) return 'not_in_force';
  if (rule.status === 'draft') return 'draft_interpretation';
  if (!isAuthoritative(rule)) return 'unverified_source';
  return rule.category === 'recommended_practice' || rule.category === 'regulator_guidance' ? 'informational_guidance' : 'verified_requirement';
}

export const Consequence = z.object({
  type: z.enum([
    'administrative_fine',
    'civil_penalty',
    'statutory_damages',
    'refund_restitution',
    'injunctive_or_corrective_order',
    'contractual',
    'criminal',
    'other',
  ]),
  description: z.string(),
  /** A statutory maximum exactly as written in the source. Never a computed liability. */
  maximum: z
    .object({
      amount: z.number().nullable(),
      currency: z.string().nullable(),
      unit: z.string(),
      alternative: z.string().optional(),
    })
    .optional(),
  conditions: z.string(),
  sourceUrl: z.string().url(),
  provision: z.string().optional(),
  sourceDate: IsoDate.optional(),
  /**
   * `full_text`: confirmed by reading the full authoritative text.
   * `search_excerpt`: seen in an official-domain search excerpt only; reference, not authoritative.
   * `unverified`: not confirmed; must not carry an amount.
   */
  verification: z.enum(['full_text', 'search_excerpt', 'unverified']),
});
export type Consequence = z.infer<typeof Consequence>;

export const Rule = z
  .object({
    id: z.string().regex(/^[A-Z0-9][A-Z0-9._-]+$/),
    version: z.number().int().positive(),
    title: z.string().min(3),
    summary: z.string().min(3),
    category: SourceCategory,
    jurisdiction: JurisdictionCode,
    checkFamily: CheckFamily,
    status: RuleStatus,
    statusNote: z.string().optional(),
    source: z.object({
      title: z.string(),
      authority: z.string(),
      url: z.string().url(),
      provision: z.string(),
      /** Edition or consolidated version the rule was written against, e.g. "consolidated 2025-01-01". */
      version: z.string().optional(),
      publicationDate: IsoDate.optional(),
      effectiveDate: IsoDate.optional(),
      applicationDate: IsoDate.optional(),
      amendments: z
        .array(z.object({ title: z.string(), date: IsoDate.optional(), url: z.string().url().optional(), note: z.string().optional() }))
        .default([]),
      eea: z
        .object({
          status: z.enum(['incorporated', 'pending', 'not_eea_relevant', 'national_law', 'unknown']),
          reference: z.string().optional(),
          nationalImplementation: z.string().optional(),
          effectiveDateNO: IsoDate.optional(),
          note: z.string().optional(),
        })
        .optional(),
      licensing: z
        .object({
          textStorage: z.enum(['public_domain_or_official', 'reference_only', 'customer_supplied']),
          note: z.string().optional(),
        })
        .default({ textStorage: 'public_domain_or_official' }),
    }),
    lastReviewed: IsoDate,
    applicability: z.object({
      when: Predicate,
      exceptions: z
        .array(z.object({ id: z.string(), description: z.string(), when: Predicate.optional() }))
        .default([]),
      notes: z.string().optional(),
    }),
    evaluation: z.object({
      method: z.enum(['automated', 'hybrid', 'manual']),
      checks: z.array(z.string()).default([]),
      requiredEvidence: z.array(z.string()).default([]),
      manualOnly: z.array(z.string()).default([]),
    }),
    automationLimitations: z.array(z.string()).default([]),
    remediation: z.object({ guidance: z.string(), verificationSteps: z.array(z.string()).default([]) }),
    consequences: z.array(Consequence).default([]),
    provenance: z.object({
      authoredBy: z.string(),
      method: z.enum(['manual_research', 'imported', 'ai_proposed_human_approved']),
      researchedAt: IsoDate,
      /** The source was located on an official domain (says nothing about how thoroughly it was read). */
      sourcesVerified: z.boolean(),
      notes: z.string().optional(),
      /**
       * How the source text was verified. Only `full_text` verification with a named human
       * verifier and a hash of the retrieved authoritative text can support status "active".
       */
      sourceVerification: SourceVerification.default({ level: 'none', provisionsChecked: [] }),
    }),
    revisionHistory: z.array(z.object({ version: z.number().int(), date: IsoDate, change: z.string(), author: z.string() })).min(1),
  })
  .superRefine((rule, ctx) => {
    if (rule.status === 'active' && !rule.provenance.sourcesVerified) {
      ctx.addIssue({ code: 'custom', message: `${rule.id}: status "active" requires provenance.sourcesVerified=true; use "unverified"` });
    }
    if (rule.status === 'active' && !isAuthoritative(rule)) {
      ctx.addIssue({
        code: 'custom',
        message: `${rule.id}: status "active" requires full-text source verification (level "full_text", fullTextUrl, retrievedAt, contentSha256, verifiedBy, verifiedAt). Rules researched from search excerpts must stay "unverified" or "draft".`,
      });
    }
    const latest = Math.max(...rule.revisionHistory.map((r) => r.version));
    if (latest !== rule.version) {
      ctx.addIssue({ code: 'custom', message: `${rule.id}: revisionHistory must contain an entry for version ${rule.version}` });
    }
    for (const c of rule.consequences) {
      if (c.maximum?.amount != null && c.verification === 'unverified') {
        ctx.addIssue({ code: 'custom', message: `${rule.id}: unverified consequences must not carry an amount` });
      }
    }
  });
export type Rule = z.infer<typeof Rule>;

export const RulePack = z.object({
  schemaVersion: z.literal(RULEPACK_SCHEMA_VERSION),
  id: z.string().regex(/^[a-z0-9-]+$/),
  version: z.string(),
  title: z.string(),
  jurisdiction: JurisdictionCode,
  description: z.string(),
  rules: z.array(Rule),
});
export type RulePack = z.infer<typeof RulePack>;
