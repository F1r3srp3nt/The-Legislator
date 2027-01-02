import { z } from 'zod';
import { RequirementStanding } from './rule.ts';
import {
  AssessmentCategory,
  CheckFamily,
  Confidence,
  InspectionMode,
  IsoDateTime,
  Severity,
  TechnicalResult,
} from './common.ts';

export const ASSESSMENT_SCOPE_SCHEMA_VERSION = 'legislator.scope/v1';
export const REPORT_SCHEMA_VERSION = 'legislator.report/v1';

export const StorageTarget = z.object({
  name: z.string().min(1),
  /** Anonymous S3-compatible endpoint, e.g. https://bucket.s3.eu-north-1.amazonaws.com/ */
  endpoint: z.string().url(),
  intendedVisibility: z.enum(['public', 'private', 'unknown']).default('unknown'),
  /** Content types (glob-ish, e.g. image/*) the owner says are intentionally public. */
  expectedPublicContent: z.array(z.string()).default([]),
  /** Object keys the owner states must never be anonymously readable. */
  protectedKeys: z.array(z.string()).default([]),
});
export type StorageTarget = z.infer<typeof StorageTarget>;

export const Budget = z.object({
  maxPages: z.number().int().min(1).max(500).default(25),
  maxDepth: z.number().int().min(0).max(10).default(3),
  maxBytesPerResponse: z.number().int().min(1024).max(10 * 1024 * 1024).default(2 * 1024 * 1024),
  maxTotalBytes: z.number().int().min(1024).max(200 * 1024 * 1024).default(25 * 1024 * 1024),
  requestTimeoutMs: z.number().int().min(100).max(60_000).default(10_000),
  maxDurationMs: z.number().int().min(1000).max(30 * 60_000).default(120_000),
  maxRepoFiles: z.number().int().min(1).max(100_000).default(5000),
  maxRepoFileBytes: z.number().int().min(1024).max(10 * 1024 * 1024).default(1024 * 1024),
});
export type Budget = z.infer<typeof Budget>;

export const AssessmentScope = z.object({
  schemaVersion: z.literal(ASSESSMENT_SCOPE_SCHEMA_VERSION).default(ASSESSMENT_SCOPE_SCHEMA_VERSION),
  environment: z.enum(['production', 'staging', 'test', 'development']).default('test'),
  website: z
    .object({
      startUrls: z.array(z.string().url()).min(1),
      /** Hostnames the crawler may contact. Defaults to the start URL hosts. */
      allowedHosts: z.array(z.string()).default([]),
      respectRobots: z.boolean().default(true),
      exposureProbes: z.boolean().default(true),
    })
    .optional(),
  repository: z
    .object({
      /** Local path (CLI) or a path under an allow-listed root (server). */
      path: z.string().min(1),
    })
    .optional(),
  storage: z.array(StorageTarget).default([]),
  /** Only honoured when the server/CLI is configured to permit private targets (fixtures/dev). */
  allowPrivateNetwork: z.boolean().default(false),
  budget: Budget.default(Budget.parse({})),
  build: z
    .object({ ref: z.string().default(''), commit: z.string().default(''), artifact: z.string().default('') })
    .default({ ref: '', commit: '', artifact: '' }),
});
export type AssessmentScope = z.infer<typeof AssessmentScope>;

export const Evidence = z.object({
  id: z.string(),
  kind: z.enum([
    'http_response',
    'html_excerpt',
    'page_inventory',
    'network_destination',
    'cookie_observation',
    'form_inventory',
    'source_location',
    'dependency_manifest',
    'config_observation',
    'storage_probe',
    'test_result',
    'human_attestation',
    'screenshot',
  ]),
  collectedAt: IsoDateTime,
  source: z.string(),
  summary: z.string(),
  /** Redacted, size-bounded structured data. Never tokens, credentials or raw personal data. */
  data: z.record(z.string(), z.unknown()).default({}),
  sha256: z.string().optional(),
  redactions: z.number().int().default(0),
});
export type Evidence = z.infer<typeof Evidence>;

export const Observation = z.object({
  id: z.string(),
  checkId: z.string(),
  family: CheckFamily,
  title: z.string(),
  mode: InspectionMode,
  method: z.enum(['automated', 'human_attested', 'connector']),
  result: TechnicalResult,
  summary: z.string(),
  observed: z.string(),
  expected: z.string(),
  component: z.string().default(''),
  confidence: Confidence,
  severity: Severity,
  limitations: z.array(z.string()).default([]),
  evidenceIds: z.array(z.string()).default([]),
  fingerprint: z.string(),
  recordedAt: IsoDateTime,
  recordedBy: z.string().default('system'),
});
export type Observation = z.infer<typeof Observation>;

export const ApplicabilityStatus = z.enum(['applicable', 'not_applicable', 'unknown']);
export type ApplicabilityStatus = z.infer<typeof ApplicabilityStatus>;

export const Question = z.object({
  fact: z.string(),
  question: z.string(),
  answerType: z.enum(['tri', 'list', 'markets']),
  options: z.array(z.string()).optional(),
  raisedBy: z.array(z.string()).default([]),
});
export type Question = z.infer<typeof Question>;

export const ApplicabilityResult = z.object({
  ruleId: z.string(),
  ruleVersion: z.number().int(),
  status: ApplicabilityStatus,
  rationale: z.array(z.string()),
  unknownFacts: z.array(z.string()).default([]),
  caveats: z.array(z.string()).default([]),
});
export type ApplicabilityResult = z.infer<typeof ApplicabilityResult>;

export const RunnerKind = z.enum(['embedded', 'standalone', 'desktop']);
export type RunnerKind = z.infer<typeof RunnerKind>;

/** Identity of the runner that executed an assessment, recorded on the assessment and its report. */
export const RunnerInfo = z.object({
  id: z.string(),
  name: z.string(),
  kind: RunnerKind,
  platform: z.string(),
  arch: z.string(),
  version: z.string(),
  /** Free-text deployment label chosen by the operator (e.g. "ci-eu-north", "alice-macbook"). */
  label: z.string().default(''),
});
export type RunnerInfo = z.infer<typeof RunnerInfo>;

export const RequirementRef = z.object({
  ruleId: z.string(),
  ruleVersion: z.number().int(),
  title: z.string(),
  jurisdiction: z.string(),
  sourceCategory: z.string(),
  ruleStatus: z.string(),
  /** How the rule's source was verified: none, search_excerpt or full_text. */
  sourceVerification: z.enum(['none', 'search_excerpt', 'full_text']).default('none'),
  /** True only for active rules verified against the full authoritative text. */
  authoritative: z.boolean().default(false),
  /** Derived from rule status, source category and source verification (requirementStanding). */
  standing: RequirementStanding.optional(),
  provision: z.string(),
  sourceUrl: z.string(),
  /** Source record copied from the pinned rule. Optional: absent in findings stored before these fields existed. */
  sourceTitle: z.string().optional(),
  sourceAuthority: z.string().optional(),
  sourceVersion: z.string().optional(),
  effectiveDate: z.string().optional(),
  applicationDate: z.string().optional(),
  ruleReviewed: z.string().optional(),
  applicability: ApplicabilityStatus,
  applicabilityRationale: z.array(z.string()),
});
export type RequirementRef = z.infer<typeof RequirementRef>;

export const ReviewState = z.enum([
  'open',
  'in_review',
  'accepted',
  'dismissed',
  'remediation_in_progress',
  'retest_pending',
  'verified_fixed',
  'regressed',
]);
export type ReviewState = z.infer<typeof ReviewState>;

export const Finding = z.object({
  id: z.string(),
  observationId: z.string(),
  checkId: z.string(),
  family: CheckFamily,
  title: z.string(),
  category: AssessmentCategory,
  categoryRationale: z.array(z.string()),
  severity: Severity,
  confidence: Confidence,
  product: z.string(),
  environment: z.string(),
  component: z.string(),
  observedBehaviour: z.string(),
  expectedRequirement: z.string(),
  requirements: z.array(RequirementRef),
  evidenceIds: z.array(z.string()),
  collectedAt: IsoDateTime,
  build: z.object({ ref: z.string(), commit: z.string(), artifact: z.string() }),
  limitations: z.array(z.string()),
  remediation: z.array(z.string()),
  verificationSteps: z.array(z.string()),
  owner: z.string().default(''),
  reviewState: ReviewState.default('open'),
  fingerprint: z.string(),
});
export type Finding = z.infer<typeof Finding>;

export const ReviewTask = z.object({
  id: z.string(),
  checkId: z.string(),
  family: CheckFamily,
  title: z.string(),
  reason: z.string(),
  mode: InspectionMode,
  checklist: z.array(z.object({ id: z.string(), prompt: z.string(), evidenceHint: z.string().optional() })),
  status: z.enum(['open', 'completed', 'not_applicable']).default('open'),
});
export type ReviewTask = z.infer<typeof ReviewTask>;

export const CoverageCell = z.object({
  passed: z.number().int(),
  failed: z.number().int(),
  inconclusive: z.number().int(),
  not_tested: z.number().int(),
  not_applicable: z.number().int(),
});
export type CoverageCell = z.infer<typeof CoverageCell>;

export const Coverage = z.object({
  byFamily: z.record(z.string(), CoverageCell.extend({ rulesApplicable: z.number().int(), rulesUnknown: z.number().int(), rulesNotApplicable: z.number().int() })),
  totals: CoverageCell,
  rules: z.object({ applicable: z.number().int(), unknown: z.number().int(), not_applicable: z.number().int() }),
  statement: z.string(),
});
export type Coverage = z.infer<typeof Coverage>;

export const ScanSummary = z.object({
  website: z
    .object({
      completeness: z.enum(['complete', 'budget_exhausted', 'cancelled', 'failed', 'not_run']),
      pagesFetched: z.number().int(),
      bytesFetched: z.number().int(),
      errors: z.array(z.string()),
      blocked: z.array(z.string()),
    })
    .optional(),
  repository: z
    .object({
      completeness: z.enum(['complete', 'budget_exhausted', 'cancelled', 'failed', 'not_run']),
      filesInspected: z.number().int(),
      commit: z.string(),
      errors: z.array(z.string()),
    })
    .optional(),
  storage: z.array(z.object({ name: z.string(), status: z.string() })).optional(),
  untrustedContentWarnings: z.array(z.string()).default([]),
});
export type ScanSummary = z.infer<typeof ScanSummary>;

export const Report = z.object({
  schemaVersion: z.literal(REPORT_SCHEMA_VERSION),
  generatedAt: IsoDateTime,
  generator: z.object({ name: z.string(), version: z.string() }),
  disclaimer: z.string(),
  organization: z.string(),
  product: z.object({ id: z.string(), name: z.string() }),
  assessment: z.object({
    id: z.string(),
    status: z.string(),
    environment: z.string(),
    build: z.object({ ref: z.string(), commit: z.string(), artifact: z.string() }),
    startedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    scope: z.record(z.string(), z.unknown()),
    /** Which runner collected the inputs, in which environment. Null for assessments not yet executed. */
    runner: RunnerInfo.nullable().default(null),
  }),
  ruleVersions: z.array(z.object({ ruleId: z.string(), version: z.number().int(), status: z.string(), contentHash: z.string() })),
  applicability: z.array(ApplicabilityResult),
  questions: z.array(Question),
  coverage: Coverage,
  scan: ScanSummary,
  observations: z.array(Observation),
  findings: z.array(Finding),
  reviewTasks: z.array(ReviewTask),
  evidence: z.array(Evidence),
  consequencesReference: z.array(
    z.object({ ruleId: z.string(), consequences: z.array(z.record(z.string(), z.unknown())) }),
  ),
});
export type Report = z.infer<typeof Report>;
