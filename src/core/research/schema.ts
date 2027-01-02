/**
 * Contracts for legal research: official sources, instruments, product dossiers and proposed actions.
 *
 * Nothing here can express "compliant" or "non-compliant". A dossier records what the law says, why it
 * may apply, what evidence was located and what a person still has to decide.
 */
import { z } from 'zod';
import { Confidence, IsoDate, IsoDateTime, JurisdictionCode, Tri } from '../schemas/common.ts';
import { Predicate } from '../schemas/rule.ts';
import { ProductProfile } from '../schemas/profile.ts';

const Sha256 = z.string().regex(/^[a-f0-9]{64}$/);

// ------------------------------------------------------------------ official sources
export const SourceAuthorityKind = z.enum(['legislation', 'national_law', 'official_guidance', 'proposal']);

export const ResearchSource = z.object({
  id: z.string().regex(/^[A-Z0-9][A-Z0-9.-]+$/),
  title: z.string(),
  kind: SourceAuthorityKind,
  jurisdiction: JurisdictionCode,
  authority: z.string(),
  /** CELEX number or national identifier. */
  identifier: z.string(),
  officialUrl: z.string().url(),
  /** Machine-readable address of the same text on an official host. */
  retrievalUrl: z.string().url(),
  language: z.string(),
  publicationDate: IsoDate.optional(),
  /** Provisions kept in the snapshot, e.g. "Art. 14", "Annex I", "Recital 15". */
  provisions: z.array(z.string()).min(1),
  eea: z.object({ status: z.enum(['incorporated', 'pending', 'not_eea_relevant', 'national_law', 'unknown']), note: z.string() }),
  /** A snapshot older than this is reported as stale until it is retrieved again. */
  maxAgeDays: z.number().int().positive().default(90),
  /** What each later act means for the provisions used here, by identifier. Written by whoever read it. */
  assessedActs: z.record(z.string(), z.string().min(10)).default({}),
  reuse: z.string(),
});
export type ResearchSource = z.infer<typeof ResearchSource>;

export const RelatedAct = z.object({
  identifier: z.string(),
  relation: z.enum(['amends', 'corrects', 'consolidates', 'proposes_to_amend']),
  date: IsoDate.optional(),
  title: z.string().default(''),
  /** Languages the act was published in. A corrigendum can concern some language versions only. */
  languages: z.array(z.string()).default([]),
  /** What the act means for this research. An act nobody has assessed makes the source "superseded". */
  assessed: z.string().optional(),
});
export type RelatedAct = z.infer<typeof RelatedAct>;

export const SourceSnapshot = z.object({
  schemaVersion: z.literal('legislator.source-snapshot/v1'),
  sourceId: z.string(),
  identifier: z.string(),
  url: z.string().url(),
  retrievedAt: IsoDateTime,
  contentSha256: Sha256,
  bytes: z.number().int().nonnegative(),
  language: z.string(),
  versionLabel: z.string(),
  provisions: z.array(z.object({ ref: z.string(), heading: z.string().default(''), text: z.string(), sha256: Sha256 })),
  /** Amending, correcting and consolidating acts reported by the official register. */
  currency: z.object({ checkedAt: IsoDateTime.nullable(), method: z.string(), related: z.array(RelatedAct) }),
});
export type SourceSnapshot = z.infer<typeof SourceSnapshot>;

// ------------------------------------------------------------------ instruments
export const Citation = z.object({
  sourceId: z.string(),
  ref: z.string(),
  /** Paragraph or point, for the reader. */
  point: z.string().default(''),
  /** Must appear word for word in the snapshot; otherwise the requirement is not relied on. */
  quote: z.string().min(12),
});
export type Citation = z.infer<typeof Citation>;

/** A date as stated by one source. Several claims let disagreements surface instead of being averaged away. */
export const DateClaim = z.object({ value: IsoDate, citation: Citation });

export const Milestone = z.object({ id: z.string(), label: z.string(), claims: z.array(DateClaim).min(1) });
export type Milestone = z.infer<typeof Milestone>;

export const EvidenceProbe = z.object({
  id: z.string(),
  looksFor: z.string(),
  /** Regular expression on the repository-relative path. */
  path: z.string(),
  /** Regular expression on a line. Without it, the existence of the file is the evidence. */
  line: z.string().optional(),
  /** A lead shows something related; only a person can say whether it is enough. */
  strength: z.enum(['direct', 'lead']).default('lead'),
});
export type EvidenceProbe = z.infer<typeof EvidenceProbe>;

export const RiskLevel = z.enum(['low', 'medium', 'high']);

export const ActionTemplate = z.object({
  task: z.string(),
  description: z.string(),
  kind: z.enum(['engineering', 'documentation', 'administrative', 'legal_decision']),
  risk: RiskLevel,
  riskRationale: z.string(),
  responsible: z.string(),
  dependsOn: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string()).min(1),
  requiredEvidence: z.array(z.string()).min(1),
  verification: z.array(z.string()).min(1),
  rollback: z.array(z.string()).min(1),
  permissions: z.array(z.string()).default([]),
  /** Activities that need their own explicit authorization even after founder approval. */
  separateAuthorization: z.array(z.string()).default([]),
});
export type ActionTemplate = z.infer<typeof ActionTemplate>;

export const ResearchRequirement = z.object({
  id: z.string().regex(/^[A-Z0-9][A-Z0-9._-]+$/),
  title: z.string(),
  nature: z.enum(['legal_text', 'interpretation', 'proposed_legislation']),
  summary: z.string(),
  citations: z.array(Citation).min(1),
  appliesFrom: z.string().describe('Milestone id'),
  applicability: z.object({
    when: Predicate,
    reasoning: z.string(),
    exceptions: z.array(z.object({ id: z.string(), description: z.string(), when: Predicate.optional(), citation: Citation.optional() })).default([]),
  }),
  expectedEvidence: z.array(z.string()).min(1),
  probes: z.array(EvidenceProbe).default([]),
  openQuestions: z.array(z.string()).default([]),
  action: ActionTemplate.optional(),
});
export type ResearchRequirement = z.infer<typeof ResearchRequirement>;

export const Instrument = z.object({
  schemaVersion: z.literal('legislator.instrument/v1'),
  id: z.string(),
  version: z.number().int().positive(),
  sourceId: z.string(),
  title: z.string(),
  /** Research stays a draft until a named person verifies it through the rule-change workflow. */
  standing: z.literal('draft_interpretation'),
  depth: z.enum(['detailed', 'preliminary']),
  preparedOn: IsoDate,
  method: z.string(),
  factQuestions: z.record(z.string(), z.string()).default({}),
  milestones: z.array(Milestone).min(1),
  requirements: z.array(ResearchRequirement).min(1),
  /** Penalties and other consequences, quoted. Never an estimate of what this product would face. */
  consequences: z.array(z.object({ summary: z.string(), citations: z.array(Citation).min(1) })).default([]),
  limitations: z.array(z.string()).default([]),
});
export type Instrument = z.infer<typeof Instrument>;

// ------------------------------------------------------------------ subject (the product)
export const SubjectFact = z.object({
  key: z.string(),
  value: z.union([Tri, z.array(z.string())]),
  /** An assumption is shown but never used: the fact stays unknown. */
  basis: z.enum(['repository', 'owner_statement', 'public_register', 'assumption']),
  evidence: z.string().min(3),
  confidence: Confidence,
});
export type SubjectFact = z.infer<typeof SubjectFact>;

export const ResearchSubject = z.object({
  schemaVersion: z.literal('legislator.research-subject/v1'),
  key: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  version: z.string(),
  commit: z.string().default(''),
  repository: z.string().default(''),
  developmentApplication: z.string().default('not assigned'),
  intendedMarket: z.string(),
  profile: ProductProfile,
  facts: z.array(SubjectFact).default([]),
  notes: z.array(z.string()).default([]),
});
export type ResearchSubject = z.infer<typeof ResearchSubject>;

// ------------------------------------------------------------------ evidence
export const ProbeResult = z.object({
  requirementId: z.string(),
  probeId: z.string(),
  looksFor: z.string(),
  strength: z.enum(['direct', 'lead']),
  outcome: z.enum(['located', 'not_located', 'not_run']),
  filesSearched: z.number().int().nonnegative(),
  matches: z.array(z.object({ path: z.string(), line: z.number().int().nullable(), excerpt: z.string(), fileSha256: Sha256 })),
});
export type ProbeResult = z.infer<typeof ProbeResult>;

// ------------------------------------------------------------------ dossier
export const SourceState = z.enum(['current', 'stale', 'superseded', 'unavailable', 'citation_not_found']);
export type SourceState = z.infer<typeof SourceState>;

/** Deliberately has no "compliant" and no "non_compliant" value. */
export const DossierPosition = z.enum(['evidence_gap', 'evidence_located', 'no_gap_assessed', 'does_not_appear_to_apply', 'cannot_determine']);
export type DossierPosition = z.infer<typeof DossierPosition>;

export const DossierItem = z.object({
  requirementId: z.string(),
  title: z.string(),
  nature: ResearchRequirement.shape.nature,
  summary: z.string(),
  citations: z.array(Citation.extend({ url: z.string(), provisionSha256: z.string(), verbatim: z.boolean() })),
  sourceState: SourceState,
  timing: z.object({ state: z.enum(['in_application', 'future', 'unresolved']), date: IsoDate.nullable(), label: z.string(), conflicts: z.array(z.string()) }),
  applicability: z.object({ status: z.enum(['applicable', 'not_applicable', 'unknown']), reasoning: z.string(), trace: z.array(z.string()), exceptions: z.array(z.string()) }),
  evidence: z.array(ProbeResult),
  missingEvidence: z.array(z.string()),
  position: DossierPosition,
  potentialGap: z.string(),
  confidence: Confidence,
  unresolved: z.array(z.string()),
  recommendedAction: z.string(),
  humanReview: z.object({ required: z.literal(true), by: z.string(), status: z.literal('pending') }),
});
export type DossierItem = z.infer<typeof DossierItem>;

export const Dossier = z.object({
  schemaVersion: z.literal('legislator.dossier/v1'),
  id: z.string(),
  generatedAt: IsoDateTime,
  asOf: IsoDate,
  notice: z.string(),
  product: z.object({ key: z.string(), name: z.string(), version: z.string(), commit: z.string(), repository: z.string(), intendedMarket: z.string(), markets: z.array(z.string()), marketsCompleteness: z.string() }),
  instrument: z.object({ id: z.string(), version: z.number(), title: z.string(), standing: z.literal('draft_interpretation'), depth: z.string(), sha256: Sha256 }),
  sources: z.array(z.object({ id: z.string(), title: z.string(), identifier: z.string(), jurisdiction: z.string(), officialUrl: z.string(), versionLabel: z.string(), retrievedAt: z.string().nullable(), contentSha256: z.string().nullable(), state: SourceState, stateReason: z.string(), eea: ResearchSource.shape.eea, related: z.array(RelatedAct) })),
  facts: z.array(SubjectFact.extend({ used: z.boolean(), note: z.string() })),
  /** What was noticed about the product's own documents, such as statements that contradict each other. */
  observations: z.array(z.string()),
  items: z.array(DossierItem),
  questions: z.array(z.object({ fact: z.string(), question: z.string(), raisedBy: z.array(z.string()) })),
  consequences: z.array(z.object({ summary: z.string(), citations: z.array(Citation.extend({ url: z.string(), verbatim: z.literal(true) })) })),
  limitations: z.array(z.string()),
});
export type Dossier = z.infer<typeof Dossier>;
