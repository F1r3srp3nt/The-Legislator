import { z } from 'zod';
import { ProductProfile, Component, ComponentLink } from './profile.ts';
import { RulePack, Rule } from './rule.ts';
import { AssessmentScope, Report, Finding, Observation, Evidence } from './assessment.ts';
import { RunnerJob, RunnerResult } from './runner.ts';

/** Versioned JSON Schemas published for integrators (API, exports, webhooks, future clients). */
export function jsonSchemas(): Record<string, unknown> {
  const s = (name: string, schema: z.ZodType) => ({ $id: `https://schemas.legislator.hcg.invalid/${name}.json`, title: name, ...(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as object) });
  return {
    'legislator.profile.v1': s('legislator.profile.v1', ProductProfile),
    'legislator.component.v1': s('legislator.component.v1', Component),
    'legislator.component-link.v1': s('legislator.component-link.v1', ComponentLink),
    'legislator.scope.v1': s('legislator.scope.v1', AssessmentScope),
    'legislator.rulepack.v1': s('legislator.rulepack.v1', RulePack),
    'legislator.rule.v1': s('legislator.rule.v1', Rule),
    'legislator.observation.v1': s('legislator.observation.v1', Observation),
    'legislator.finding.v1': s('legislator.finding.v1', Finding),
    'legislator.evidence.v1': s('legislator.evidence.v1', Evidence),
    'legislator.report.v1': s('legislator.report.v1', Report),
    'legislator.runner-job.v1': s('legislator.runner-job.v1', RunnerJob),
    'legislator.runner-result.v1': s('legislator.runner-result.v1', RunnerResult),
  };
}
