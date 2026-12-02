/**
 * Runner contracts. A runner collects inspection inputs (website, repository, storage)
 * for an assessment; the server evaluates them with the assessment's pinned rule versions.
 * The same contracts serve the embedded server runner, the standalone CLI runner and the
 * desktop app's local runner, so there is exactly one compliance engine.
 */
import { z } from 'zod';
import { AssessmentScope, RunnerInfo, RunnerKind } from './assessment.ts';

export { RunnerInfo, RunnerKind };

export const RUNNER_JOB_SCHEMA_VERSION = 'legislator.runner-job/v1';
export const RUNNER_RESULT_SCHEMA_VERSION = 'legislator.runner-result/v1';

export const RunnerCapabilities = z.object({
  website: z.boolean().default(true),
  repository: z.boolean().default(false),
  storage: z.boolean().default(true),
  /** The runner may scan private-network targets (development fixtures, internal staging). */
  privateTargets: z.boolean().default(false),
});
export type RunnerCapabilities = z.infer<typeof RunnerCapabilities>;

export const RunnerJob = z.object({
  schemaVersion: z.literal(RUNNER_JOB_SCHEMA_VERSION),
  jobId: z.string(),
  assessmentId: z.string(),
  productId: z.string(),
  environment: z.string(),
  scope: AssessmentScope,
  issuedAt: z.string(),
});
export type RunnerJob = z.infer<typeof RunnerJob>;

export const RunnerResult = z.object({
  schemaVersion: z.literal(RUNNER_RESULT_SCHEMA_VERSION),
  jobId: z.string(),
  status: z.enum(['completed', 'cancelled', 'failed']),
  error: z.string().max(2000).optional(),
  runner: RunnerInfo.omit({ id: true }),
  /** InspectionInputs (structure owned by src/core/inputs.ts); validated loosely, redacted again server-side. */
  inputs: z.record(z.string(), z.unknown()),
  scan: z.record(z.string(), z.unknown()),
});
export type RunnerResult = z.infer<typeof RunnerResult>;
