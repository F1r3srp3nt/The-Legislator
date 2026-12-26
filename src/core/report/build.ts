import { REPORT_SCHEMA_VERSION, type Report, type ScanSummary, type Finding, type Observation, type ReviewTask, type Evidence, type RunnerInfo } from '../schemas/assessment.ts';
import type { EvaluationResult } from '../evaluate.ts';
import type { LoadedRule } from '../rules/registry.ts';
import { APP_NAME, APP_VERSION } from '../util.ts';
import { redactValue } from '../redact.ts';

export const REPORT_DISCLAIMER =
  'The Legislator reports technical observations and evidence-linked assessments for the rule packs, checks and scope listed. ' +
  'It does not assess "all laws", does not certify conformity with any standard, and does not guarantee compliance. ' +
  'It is not legal advice and does not replace advice from a qualified lawyer. ' +
  'Assessment categories other than "confirmed violation" are not legal conclusions; a confirmed violation requires a recorded, authorized human legal review or an authoritative determination. ' +
  'Statutory maximum penalties are shown with their legal preconditions for reference only and are not liability estimates.';

export interface ReportInput {
  organization: string;
  product: { id: string; name: string };
  assessment: { id: string; status: string; environment: string; build: { ref: string; commit: string; artifact: string }; startedAt: string | null; finishedAt: string | null; scope: Record<string, unknown>; runner?: RunnerInfo | null };
  rules: LoadedRule[];
  evaluation: Pick<EvaluationResult, 'applicability' | 'questions' | 'coverage' | 'evidence'> & { observations: Observation[]; findings: Finding[]; reviewTasks: ReviewTask[] };
  scan: ScanSummary;
  generatedAt?: string;
  secrets?: string[];
}

export function buildReport(input: ReportInput): Report {
  const report: Report = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    generator: { name: APP_NAME, version: APP_VERSION },
    disclaimer: REPORT_DISCLAIMER,
    organization: input.organization,
    product: input.product,
    assessment: { ...input.assessment, runner: input.assessment.runner ?? null },
    ruleVersions: input.rules.map((r) => ({ ruleId: r.rule.id, version: r.rule.version, status: r.rule.status, contentHash: r.contentHash })),
    applicability: input.evaluation.applicability,
    questions: input.evaluation.questions,
    coverage: input.evaluation.coverage,
    scan: input.scan,
    observations: input.evaluation.observations,
    findings: input.evaluation.findings,
    reviewTasks: input.evaluation.reviewTasks,
    evidence: input.evaluation.evidence as Evidence[],
    consequencesReference: input.rules
      .filter((r) => r.rule.consequences.length && input.evaluation.findings.some((f) => f.requirements.some((q) => q.ruleId === r.rule.id)))
      .map((r) => ({ ruleId: r.rule.id, consequences: r.rule.consequences as unknown as Array<Record<string, unknown>> })),
  };
  // Final defence-in-depth redaction pass over the whole export.
  return redactValue(report, input.secrets ?? []).value;
}
